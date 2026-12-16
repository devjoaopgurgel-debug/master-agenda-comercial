import { z } from 'zod';
import { AREAS, type Profile, type Invitation } from '../domain';
import { database, asUser, type Db } from './db';
import { requireAdmin, rateLimit } from './auth';
import { token, digest, hashPassword, HttpError, appOrigin } from './security';
import { requireEditableIdentity } from './special-access';
export const identitySchema = z.object({
  name: z.string().trim().min(2).max(100),
  phone: z
    .string()
    .trim()
    .max(40)
    .refine((v) => {
      const digits = v.replace(/\D/g, '');
      return digits.length >= 8 && digits.length <= 15;
    }, 'Informe um telefone válido.'),
  email: z
    .email()
    .max(250)
    .transform((v) => v.toLowerCase()),
  role: z.enum(['ADMIN', 'VENDEDOR']),
  commercial_area: z.enum(AREAS).nullable().optional(),
  commercial_areas: z.array(z.enum(AREAS)).max(AREAS.length).optional(),
});
export function selectedAreas(data: {
  role: Profile['role'];
  commercial_area?: Profile['commercial_area'];
  commercial_areas?: Profile['commercial_areas'];
}) {
  return data.role === 'ADMIN'
    ? []
    : [
        ...new Set(
          data.commercial_areas?.length
            ? data.commercial_areas
            : data.commercial_area
              ? [data.commercial_area]
              : [],
        ),
      ];
}
export async function adminTransaction<T>(
  user: Profile,
  fn: (tx: Db) => Promise<T>,
  lockAppointments = false,
) {
  requireAdmin(user);
  return (await database()).transaction(async (tx) => {
    // Lock before rows: concurrent role changes cannot remove the last administrator.
    await tx.exec('LOCK TABLE profiles IN SHARE ROW EXCLUSIVE MODE');
    if (lockAppointments)
      await tx.exec('LOCK TABLE appointments IN SHARE ROW EXCLUSIVE MODE');
    if (
      !(
        await tx.query(
          "SELECT id FROM profiles WHERE id=$1 AND role='ADMIN' AND active AND status='ATIVO'",
          [user.id],
        )
      ).rows.length
    )
      throw new HttpError(403, 'Acesso administrativo não disponível.');
    return fn(tx);
  });
}
export async function auditAccess(
  tx: Db,
  userId: string,
  actorId: string,
  changes: unknown,
) {
  await tx.query(
    'INSERT INTO team_history(user_id,actor_id,changes) VALUES($1,$2,$3)',
    [userId, actorId, JSON.stringify(changes)],
  );
}
function issuedLink(raw: string) {
  return {
    url: `${appOrigin()}/ativar#token=${raw}`,
    message:
      'Link válido por 48 horas. Copie e envie à pessoa por um canal privado. O envio automático de e-mail não está configurado.',
  };
}
export async function listInvitations(user: Profile) {
  requireAdmin(user);
  return asUser(
    user,
    async (tx) =>
      (
        await tx.query<Invitation>(
          `SELECT i.id,i.user_id,p.name,p.phone,p.email,p.role,p.commercial_area,ARRAY(SELECT pa.area FROM profile_commercial_areas pa WHERE pa.profile_id=p.id ORDER BY pa.area) AS commercial_areas,CASE WHEN i.state='PENDENTE' AND i.expires_at<=now() THEN 'EXPIRADO' ELSE i.state END AS state,i.created_at,i.sent_at,i.expires_at,c.name AS creator_name FROM invitations i JOIN profiles p ON p.id=i.user_id JOIN profiles c ON c.id=i.created_by ORDER BY i.created_at DESC`,
        )
      ).rows,
  );
}
export async function createInvitation(user: Profile, input: unknown) {
  requireAdmin(user);
  const data = identitySchema.strict().parse(input);
  const areas = selectedAreas(data);
  if (data.role === 'VENDEDOR' && !areas.length)
    throw new HttpError(
      400,
      'Escolha ao menos uma área comercial do vendedor.',
    );
  const raw = token();
  const disabledHash = await hashPassword(token());
  const id = await adminTransaction(user, async (tx) => {
    const profile = (
      await tx.query<{ id: string }>(
        "INSERT INTO profiles(name,phone,email,password_hash,role,commercial_area,status,active) VALUES($1,$2,$3,$4,$5,$6,'CONVITE_PENDENTE',false) RETURNING id",
        [
          data.name,
          data.phone,
          data.email,
          disabledHash,
          data.role,
          areas[0] || null,
        ],
      )
    ).rows[0];
    for (const area of areas)
      await tx.query(
        'INSERT INTO profile_commercial_areas(profile_id,area) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [profile.id, area],
      );
    const invite = (
      await tx.query<{ id: string }>(
        "INSERT INTO invitations(user_id,created_by,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '48 hours') RETURNING id",
        [profile.id, user.id, digest(raw)],
      )
    ).rows[0];
    await auditAccess(tx, profile.id, user.id, {
      invitation: 'CRIADO',
      role: data.role,
      commercial_areas: areas,
    });
    return invite.id;
  });
  return { id, ...issuedLink(raw) };
}
export async function changeInvitation(
  user: Profile,
  id: string,
  action: 'resend' | 'cancel',
) {
  requireAdmin(user);
  z.uuid().parse(id);
  const raw = token();
  await adminTransaction(user, async (tx) => {
    const invite = (
      await tx.query<{ user_id: string; state: string; status: string }>(
        'SELECT i.user_id,i.state,p.status FROM invitations i JOIN profiles p ON p.id=i.user_id WHERE i.id=$1 FOR UPDATE OF i',
        [id],
      )
    ).rows[0];
    if (!invite) throw new HttpError(404, 'Convite não encontrado.');
    await requireEditableIdentity(tx, invite.user_id);
    if (invite.state === 'ACEITO' || invite.status === 'ATIVO')
      throw new HttpError(
        409,
        'Este convite já foi aceito. Gerencie a pessoa na equipe.',
      );
    if (action === 'resend') {
      if (invite.status === 'BLOQUEADO')
        throw new HttpError(
          409,
          'Desbloqueie a conta antes de renovar o convite.',
        );
      await tx.query(
        "UPDATE invitations SET token_hash=$1,state='PENDENTE',expires_at=now()+interval '48 hours',sent_at=now() WHERE id=$2",
        [digest(raw), id],
      );
      await tx.query(
        "UPDATE profiles SET status='CONVITE_PENDENTE',active=false WHERE id=$1",
        [invite.user_id],
      );
    } else {
      await tx.query(
        "UPDATE invitations SET state='CANCELADO',token_hash=NULL WHERE id=$1",
        [id],
      );
      await tx.query(
        "UPDATE profiles SET status='DESATIVADO',active=false WHERE id=$1",
        [invite.user_id],
      );
    }
    await auditAccess(tx, invite.user_id, user.id, {
      invitation: action === 'resend' ? 'REENVIADO' : 'CANCELADO',
    });
  });
  return action === 'resend'
    ? issuedLink(raw)
    : { message: 'Convite cancelado. O link foi invalidado.' };
}
const activationSchema = z
  .object({
    email: z
      .email()
      .max(250)
      .transform((v) => v.toLowerCase()),
    token: z.string().min(32).max(128),
  })
  .strict();
const invalid = () =>
  new HttpError(
    400,
    'Convite inválido, expirado ou indisponível para este e-mail. Solicite um novo link à administração.',
  );
export async function validateInvitation(input: unknown) {
  const data = activationSchema.parse(input);
  await rateLimit('activation:' + data.email, 12, 15);
  const row = (
    await (
      await database()
    ).query<{
      name: string;
      role: Profile['role'];
      commercial_area: Profile['commercial_area'];
      commercial_areas: Profile['commercial_areas'];
    }>(
      "SELECT p.name,p.role,p.commercial_area,ARRAY(SELECT pa.area FROM profile_commercial_areas pa WHERE pa.profile_id=p.id ORDER BY pa.area) AS commercial_areas FROM invitations i JOIN profiles p ON p.id=i.user_id WHERE i.token_hash=$1 AND p.email=$2 AND i.state='PENDENTE' AND i.expires_at>now() AND p.status='CONVITE_PENDENTE' AND NOT p.active AND NOT master_internal.is_protected_identity(p.id)",
      [digest(data.token), data.email],
    )
  ).rows[0];
  if (!row) throw invalid();
  return row;
}
export async function activateInvitation(input: unknown) {
  const data = activationSchema
    .extend({
      password: z.string().min(12, 'Use pelo menos 12 caracteres.').max(256),
      confirmation: z.string().max(256),
    })
    .strict()
    .refine((v) => v.password === v.confirmation, {
      message: 'As senhas devem ser iguais.',
      path: ['confirmation'],
    })
    .parse(input);
  await rateLimit('activation:' + data.email, 12, 15);
  const passwordHash = await hashPassword(data.password);
  return (await database()).transaction(async (tx) => {
    await tx.exec('LOCK TABLE profiles IN SHARE ROW EXCLUSIVE MODE');
    const row = (
      await tx.query<{ id: string; user_id: string }>(
        "SELECT i.id,i.user_id FROM invitations i JOIN profiles p ON p.id=i.user_id WHERE i.token_hash=$1 AND p.email=$2 AND i.state='PENDENTE' AND i.expires_at>now() AND p.status='CONVITE_PENDENTE' AND NOT p.active AND NOT master_internal.is_protected_identity(p.id) FOR UPDATE OF i",
        [digest(data.token), data.email],
      )
    ).rows[0];
    if (!row) throw invalid();
    await tx.query(
      "UPDATE profiles SET password_hash=$1,status='ATIVO',active=true WHERE id=$2",
      [passwordHash, row.user_id],
    );
    await tx.query(
      "UPDATE invitations SET state='ACEITO',token_hash=NULL,accepted_at=now() WHERE id=$1",
      [row.id],
    );
    await tx.query('DELETE FROM sessions WHERE user_id=$1', [row.user_id]);
    await auditAccess(tx, row.user_id, row.user_id, {
      invitation: 'ACEITO',
      account: 'ATIVADO',
    });
    return { ok: true };
  });
}
