import { z } from 'zod';
import { asUser } from './db';
import { requireAdmin } from './auth';
import { HttpError } from './security';
import { ACCOUNT_STATUSES, type Profile } from '../domain';
import { identitySchema, adminTransaction, auditAccess } from './invitations';
export const PROFILE_COLUMNS =
  'id,name,phone,email,role,commercial_area,status,active,demo,created_at,last_login_at';
export async function listTeam(user: Profile) {
  requireAdmin(user);
  return asUser(
    user,
    async (tx) =>
      (
        await tx.query<Profile>(
          `SELECT ${PROFILE_COLUMNS} FROM profiles ORDER BY name`,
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
  if (data.role === 'VENDEDOR' && !data.commercial_area)
    throw new HttpError(400, 'Escolha a área comercial do vendedor.');
  return adminTransaction(user, async (tx) => {
    const previous = (
      await tx.query<Profile>(
        `SELECT ${PROFILE_COLUMNS} FROM profiles WHERE id=$1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    if (!previous) throw new HttpError(404, 'Pessoa não encontrada.');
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
    const next = {
      name: data.name,
      phone: data.phone,
      email: data.email,
      role: data.role,
      commercial_area: data.role === 'ADMIN' ? null : data.commercial_area,
      status: data.status,
    };
    const changed: Record<string, unknown> = {};
    for (const key of Object.keys(next) as (keyof typeof next)[])
      if (previous[key] !== next[key])
        changed[key] = { before: previous[key], after: next[key] };
    await tx.query(
      'UPDATE profiles SET name=$1,phone=$2,email=$3,role=$4,commercial_area=$5,status=$6,active=$7 WHERE id=$8',
      [
        next.name,
        next.phone,
        next.email,
        next.role,
        next.commercial_area,
        next.status,
        next.status === 'ATIVO',
        id,
      ],
    );
    if (
      ['role', 'commercial_area', 'email', 'status'].some((k) => k in changed)
    ) {
      await tx.query('DELETE FROM sessions WHERE user_id=$1', [id]);
      await tx.query('DELETE FROM password_resets WHERE user_id=$1', [id]);
    }
    if (Object.keys(changed).length)
      await auditAccess(tx, id, user.id, changed);
    return { ok: true };
  });
}
export async function revokeSessions(user: Profile, id: string) {
  requireAdmin(user);
  z.uuid().parse(id);
  return adminTransaction(user, async (tx) => {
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
