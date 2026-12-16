import { z } from 'zod';
import { asUser, type Db } from './db';
import { requireAdmin } from './auth';
import { HttpError } from './security';
import { requireEditableIdentity } from './special-access';
import {
  ACCOUNT_STATUSES,
  AREA_LABEL,
  profileAreas,
  type Profile,
} from '../domain';
import {
  identitySchema,
  adminTransaction,
  auditAccess,
  selectedAreas,
} from './invitations';

export const PROFILE_COLUMNS = `p.id,p.name,p.phone,p.email,p.role,p.commercial_area,p.status,p.active,p.created_at,p.last_login_at,p.archived_at,p.archived_by,
  (SELECT photo.updated_at FROM profile_photos photo WHERE photo.profile_id=p.id) AS avatar_updated_at,
  ARRAY(SELECT pa.area FROM profile_commercial_areas pa WHERE pa.profile_id=p.id ORDER BY pa.area) AS commercial_areas`;

export async function listTeam(user: Profile) {
  requireAdmin(user);
  return asUser(
    user,
    async (tx) =>
      (
        await tx.query<Profile>(
          `SELECT ${PROFILE_COLUMNS} FROM profiles p ORDER BY p.name`,
        )
      ).rows,
  );
}

export async function saveMember(user: Profile, input: unknown, id?: string) {
  requireAdmin(user);
  if (!id)
    throw new HttpError(400, 'Novos acessos devem ser criados por convite.');
  z.uuid().parse(id);
  const data = identitySchema
    .extend({
      status: z.enum(ACCOUNT_STATUSES),
      confirmed: z.literal(true, { error: 'Confirme a alteração de acesso.' }),
    })
    .strict()
    .parse(input);
  const areas = selectedAreas(data);
  if (data.role === 'VENDEDOR' && data.status !== 'ARQUIVADO' && !areas.length)
    throw new HttpError(
      400,
      'Escolha ao menos uma área comercial do vendedor.',
    );
  return adminTransaction(user, async (tx) => {
    const previous = (
      await tx.query<Profile>(
        `SELECT ${PROFILE_COLUMNS} FROM profiles p WHERE p.id=$1 FOR UPDATE OF p`,
        [id],
      )
    ).rows[0];
    if (!previous) throw new HttpError(404, 'Pessoa não encontrada.');
    await requireEditableIdentity(tx, previous.id);
    const unaccepted =
      (
        await tx.query(
          "SELECT id FROM invitations WHERE user_id=$1 AND state<>'ACEITO'",
          [id],
        )
      ).rows.length > 0;
    if (unaccepted && data.status === 'ATIVO')
      throw new HttpError(
        400,
        'A pessoa precisa aceitar seu convite e definir a senha antes de ativar a conta.',
      );
    if (!unaccepted && data.status === 'CONVITE_PENDENTE')
      throw new HttpError(400, 'Esta pessoa já tem uma conta ativada.');
    if (
      previous.role === 'ADMIN' &&
      previous.active &&
      (data.role !== 'ADMIN' || data.status !== 'ATIVO') &&
      !(
        await tx.query(
          "SELECT id FROM profiles WHERE role='ADMIN' AND active AND id<>$1",
          [id],
        )
      ).rows.length
    )
      throw new HttpError(
        400,
        'O último ADMIN ativo não pode perder seu acesso.',
      );
    if (data.role === 'VENDEDOR') {
      const allowedCategories = areas.map((area) => AREA_LABEL[area]);
      const incompatible = (
        await tx.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM appointments
           WHERE owner_id=$1 AND deleted_at IS NULL AND is_opportunity
             AND opportunity_stage NOT IN ('GANHO','PERDA')
             AND NOT(category=ANY($2::text[]))`,
          [id, allowedCategories],
        )
      ).rows[0]?.count;
      if (incompatible)
        throw new HttpError(
          409,
          'Reatribua as oportunidades abertas das áreas removidas antes de salvar.',
          {
            code: 'OPEN_OPPORTUNITIES_REQUIRE_REASSIGNMENT',
            count: incompatible,
          },
        );
    }
    const next = {
      name: data.name,
      phone: data.phone,
      email: data.email,
      role: data.role,
      commercial_area: areas[0] || null,
      commercial_areas: areas,
      status: data.status,
    };
    const changed: Record<string, unknown> = {};
    for (const key of [
      'name',
      'phone',
      'email',
      'role',
      'commercial_area',
      'status',
    ] as const)
      if (previous[key] !== next[key])
        changed[key] = { before: previous[key], after: next[key] };
    if (JSON.stringify(previous.commercial_areas) !== JSON.stringify(areas))
      changed.commercial_areas = {
        before: previous.commercial_areas,
        after: areas,
      };
    await tx.query(
      `UPDATE profiles SET name=$1,phone=$2,email=$3,role=$4,commercial_area=$5,status=$6,active=$7,
       archived_at=CASE WHEN $6='ARQUIVADO' THEN coalesce(archived_at,now()) ELSE NULL END,
       archived_by=CASE WHEN $6='ARQUIVADO' THEN coalesce(archived_by,$8::uuid) ELSE NULL END
       WHERE id=$9`,
      [
        next.name,
        next.phone,
        next.email,
        next.role,
        next.commercial_area,
        next.status,
        next.status === 'ATIVO',
        user.id,
        id,
      ],
    );
    await tx.query('DELETE FROM profile_commercial_areas WHERE profile_id=$1', [
      id,
    ]);
    for (const area of areas)
      await tx.query(
        'INSERT INTO profile_commercial_areas(profile_id,area) VALUES($1,$2)',
        [id, area],
      );
    if (
      ['role', 'commercial_area', 'commercial_areas', 'email', 'status'].some(
        (key) => key in changed,
      )
    ) {
      await tx.query('DELETE FROM sessions WHERE user_id=$1', [id]);
      await tx.query('DELETE FROM password_resets WHERE user_id=$1', [id]);
      changed.sessions = 'REVOGADAS';
    }
    if (Object.keys(changed).length)
      await auditAccess(tx, id, user.id, changed);
    return { ok: true };
  }, true);
}

type OpenOpportunity = {
  id: string;
  client: string;
  category: string;
  opportunity_stage: string;
};

async function archiveDetails(tx: Db, id: string) {
  const opportunities = (
    await tx.query<OpenOpportunity>(
      `SELECT id,client,category,opportunity_stage FROM appointments
       WHERE owner_id=$1 AND deleted_at IS NULL AND is_opportunity
         AND opportunity_stage NOT IN ('GANHO','PERDA') ORDER BY client,id`,
      [id],
    )
  ).rows;
  const sellers = (
    await tx.query<Profile>(
      `SELECT ${PROFILE_COLUMNS} FROM profiles p
       WHERE p.role='VENDEDOR' AND p.active AND p.status='ATIVO' AND p.id<>$1 ORDER BY p.name`,
      [id],
    )
  ).rows;
  return {
    opportunities: opportunities.map((opportunity) => ({
      ...opportunity,
      eligible_sellers: sellers
        .filter((seller) =>
          profileAreas(seller).some(
            (area) => AREA_LABEL[area] === opportunity.category,
          ),
        )
        .map((seller) => ({
          id: seller.id,
          name: seller.name,
          commercial_areas: profileAreas(seller),
        })),
    })),
  };
}

export async function archivePreview(user: Profile, id: string) {
  requireAdmin(user);
  z.uuid().parse(id);
  return adminTransaction(user, async (tx) => {
    const member = (
      await tx.query<Profile>(
        `SELECT ${PROFILE_COLUMNS} FROM profiles p WHERE p.id=$1`,
        [id],
      )
    ).rows[0];
    if (!member) throw new HttpError(404, 'Pessoa não encontrada.');
    return { member, ...(await archiveDetails(tx, id)) };
  });
}

const archiveSchema = z
  .object({
    reason: z.string().trim().min(3).max(1000),
    confirmed: z.literal(true),
    reassignments: z
      .array(
        z.object({ opportunity_id: z.uuid(), seller_id: z.uuid() }).strict(),
      )
      .max(500)
      .default([]),
  })
  .strict();

export async function archiveMember(user: Profile, id: string, input: unknown) {
  requireAdmin(user);
  z.uuid().parse(id);
  const data = archiveSchema.parse(input);
  return adminTransaction(user, async (tx) => {
    await requireEditableIdentity(tx, id);
    const member = (
      await tx.query<Profile>(
        `SELECT ${PROFILE_COLUMNS} FROM profiles p WHERE p.id=$1 FOR UPDATE OF p`,
        [id],
      )
    ).rows[0];
    if (!member) throw new HttpError(404, 'Pessoa não encontrada.');
    if (member.status === 'ARQUIVADO')
      throw new HttpError(409, 'Esta conta já está excluída.');
    if (
      member.role === 'ADMIN' &&
      member.active &&
      !(
        await tx.query(
          "SELECT id FROM profiles WHERE role='ADMIN' AND active AND id<>$1",
          [id],
        )
      ).rows.length
    )
      throw new HttpError(400, 'O último ADMIN ativo não pode ser excluído.');
    const details = await archiveDetails(tx, id);
    const mapping = new Map(
      data.reassignments.map((item) => [item.opportunity_id, item.seller_id]),
    );
    if (details.opportunities.some((item) => !mapping.has(item.id)))
      throw new HttpError(
        409,
        `Este vendedor possui ${details.opportunities.length} oportunidades abertas. Reatribua antes de continuar.`,
        { code: 'REASSIGN_REQUIRED', ...details },
      );
    for (const opportunity of details.opportunities) {
      const sellerId = mapping.get(opportunity.id)!;
      if (
        !opportunity.eligible_sellers.some((seller) => seller.id === sellerId)
      )
        throw new HttpError(
          400,
          `Escolha um vendedor autorizado para ${opportunity.category}.`,
        );
      await tx.query(
        'UPDATE appointments SET owner_id=$1,version=version+1,updated_at=now() WHERE id=$2 OR opportunity_id=$2',
        [sellerId, opportunity.id],
      );
    }
    await tx.query(
      "UPDATE profiles SET status='ARQUIVADO',active=false,archived_at=now(),archived_by=$1 WHERE id=$2",
      [user.id, id],
    );
    await tx.query('DELETE FROM sessions WHERE user_id=$1', [id]);
    await tx.query('DELETE FROM password_resets WHERE user_id=$1', [id]);
    await auditAccess(tx, id, user.id, {
      account: 'ARQUIVADO',
      reason: data.reason,
      sessions: 'REVOGADAS',
      reassigned_opportunities: details.opportunities.map((item) => ({
        id: item.id,
        seller_id: mapping.get(item.id),
      })),
    });
    return { ok: true, reassigned: details.opportunities.length };
  }, true);
}

export async function revokeSessions(user: Profile, id: string) {
  requireAdmin(user);
  z.uuid().parse(id);
  return adminTransaction(user, async (tx) => {
    await requireEditableIdentity(tx, id);
    if (
      !(await tx.query('SELECT id FROM profiles WHERE id=$1', [id])).rows.length
    )
      throw new HttpError(404, 'Pessoa não encontrada.');
    await tx.query('DELETE FROM sessions WHERE user_id=$1', [id]);
    await tx.query('DELETE FROM password_resets WHERE user_id=$1', [id]);
    await auditAccess(tx, id, user.id, { sessions: 'REVOGADAS' });
    return { ok: true };
  });
}

export async function teamHistory(user: Profile, id: string) {
  requireAdmin(user);
  z.uuid().parse(id);
  return asUser(
    user,
    async (tx) =>
      (
        await tx.query(
          'SELECT h.id,h.changes,h.created_at,p.name AS actor_name FROM team_history h LEFT JOIN profiles p ON p.id=h.actor_id WHERE h.user_id=$1 ORDER BY h.created_at DESC LIMIT 100',
          [id],
        )
      ).rows,
  );
}
