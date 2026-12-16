import { cookies } from 'next/headers';
import { z } from 'zod';
import { database } from './db';
import {
  appOrigin,
  digest,
  hashPassword,
  HttpError,
  token,
  verifyPassword,
} from './security';
import { landingFor, type Profile } from '../domain';
import { isTechnicalIdentity } from './special-access';
import { COOKIE, readSessionToken } from './session-cookie';
export async function sessionUser(raw?: string): Promise<Profile | null> {
  const value = raw ?? (await readSessionToken());
  if (!value) return null;
  const db = await database();
  const { rows } = await db.query<Profile>(
    "SELECT p.id,p.name,p.phone,p.email,p.role,p.commercial_area,p.status,p.active,p.created_at,p.last_login_at,p.archived_at,p.archived_by,(SELECT photo.updated_at FROM profile_photos photo WHERE photo.profile_id=p.id) AS avatar_updated_at,ARRAY(SELECT pa.area FROM profile_commercial_areas pa WHERE pa.profile_id=p.id ORDER BY pa.area) AS commercial_areas FROM profiles p JOIN sessions s ON s.user_id=p.id WHERE s.token_hash=$1 AND s.expires_at>now() AND p.active=true AND p.status='ATIVO'",
    [digest(value)],
  );
  return rows[0] || null;
}
export async function requireUser() {
  const user = await sessionUser();
  if (!user) throw new HttpError(401, 'Sua sessão expirou. Entre novamente.');
  return user;
}
export function requireAdmin(user: Profile) {
  if (user.role !== 'ADMIN')
    throw new HttpError(403, 'Este recurso é exclusivo da administração.');
}
export async function rateLimit(key: string, limit = 8, minutes = 15) {
  const db = await database();
  const { rows } = await db.query<{ count: number }>(
    `INSERT INTO auth_attempts(key,count,expires_at) VALUES($1,1,now()+($2||' minutes')::interval) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN auth_attempts.expires_at<now() THEN 1 ELSE auth_attempts.count+1 END,expires_at=CASE WHEN auth_attempts.expires_at<now() THEN now()+($2||' minutes')::interval ELSE auth_attempts.expires_at END RETURNING count`,
    [digest(key), String(minutes)],
  );
  if (rows[0].count > limit)
    throw new HttpError(
      429,
      'Muitas tentativas. Aguarde alguns minutos e tente novamente.',
    );
}
export async function authenticate(input: unknown) {
  const data = z
    .object({
      email: z
        .email()
        .max(250)
        .transform((s) => s.toLowerCase()),
      password: z.string().min(1).max(256),
      remember: z.boolean().default(false),
    })
    .parse(input);
  await rateLimit('login:' + data.email);
  const db = await database();
  const { rows } = await db.query<Profile & { password_hash: string }>(
    'SELECT * FROM profiles WHERE email=$1',
    [data.email],
  );
  const user = rows[0];
  const fallback = 'scrypt:00000000000000000000000000000000:' + '00'.repeat(64);
  const valid = await verifyPassword(
    data.password,
    user?.password_hash || fallback,
  );
  if (!user || !user.active || user.status !== 'ATIVO' || !valid)
    throw new HttpError(401, 'E-mail ou senha incorretos.');
  const raw = token();
  const days = data.remember ? 30 : 1;
  await db.transaction(async (tx) => {
    await tx.exec('LOCK TABLE profiles IN ROW EXCLUSIVE MODE');
    const current = (
      await tx.query<Profile & { password_hash: string }>(
        'SELECT * FROM profiles WHERE id=$1 FOR UPDATE',
        [user.id],
      )
    ).rows[0];
    if (
      !current?.active ||
      current.status !== 'ATIVO' ||
      current.email !== data.email ||
      current.password_hash !== user.password_hash
    )
      throw new HttpError(401, 'E-mail ou senha incorretos.');
    await tx.query(
      "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+($3||' days')::interval)",
      [digest(raw), user.id, String(days)],
    );
    await tx.query('UPDATE profiles SET last_login_at=now() WHERE id=$1', [
      user.id,
    ]);
    user.role = current.role;
  });
  await db.query('DELETE FROM auth_attempts WHERE key=$1', [
    digest('login:' + data.email),
  ]);
  return { raw, days, remember: data.remember, redirect: landingFor(user) };
}
export async function login(input: unknown) {
  const { raw, days, remember, redirect } = await authenticate(input);
  (await cookies()).set(COOKIE, raw, {
    httpOnly: true,
    sameSite: 'lax',
    secure: appOrigin().startsWith('https://'),
    path: '/',
    ...(remember ? { maxAge: days * 86400 } : {}),
  });
  return { ok: true, redirect };
}
export async function logout() {
  const jar = await cookies();
  const value = jar.get(COOKIE)?.value;
  if (value)
    await (
      await database()
    ).query('DELETE FROM sessions WHERE token_hash=$1', [digest(value)]);
  jar.delete(COOKIE);
  return { ok: true };
}
export async function forgot(input: unknown) {
  const { email } = z
    .object({
      email: z
        .email()
        .max(250)
        .transform((s) => s.toLowerCase()),
    })
    .parse(input);
  await rateLimit('reset:' + email, 3, 30);
  const db = await database();
  await db.transaction(async (tx) => {
    await tx.exec('LOCK TABLE profiles IN SHARE ROW EXCLUSIVE MODE');
    const { rows } = await tx.query<{ id: string }>(
      "SELECT id FROM profiles WHERE email=$1 AND active AND status='ATIVO'",
      [email],
    );
    const profile = rows[0];
    if (!profile || await isTechnicalIdentity(tx, profile.id)) return;
    const raw = token();
    await tx.query('DELETE FROM password_resets WHERE user_id=$1', [profile.id]);
    await tx.query(
      "INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '30 minutes')",
      [digest(raw), profile.id],
    );
    await tx.query(
      'INSERT INTO mail_outbox(recipient,subject,body) VALUES($1,$2,$3)',
      [
        email,
        'Recuperação de acesso — Master',
        `Para redefinir sua senha, acesse ${appOrigin()}/recuperar?token=${raw}\nEste link expira em 30 minutos. Se não solicitou, ignore esta mensagem.`,
      ],
    );
  });
  return {
    message: process.env.SMTP_HOST
      ? 'Se o e-mail estiver cadastrado, você receberá as instruções de recuperação.'
      : 'Solicitação registrada. O envio de e-mail ainda precisa ser configurado pela administração.',
  };
}
export async function resetPassword(input: unknown) {
  const data = z
    .object({
      token: z.string().min(32).max(128),
      password: z.string().min(12, 'Use pelo menos 12 caracteres.').max(256),
    })
    .parse(input);
  await rateLimit('reset-token:' + digest(data.token), 5, 30);
  const db = await database();
  const passwordHash = await hashPassword(data.password);
  await db.transaction(async (tx) => {
    await tx.exec('LOCK TABLE profiles IN SHARE ROW EXCLUSIVE MODE');
    const { rows } = await tx.query<{ user_id: string }>(
      `UPDATE password_resets r SET used_at=now()
       FROM profiles p WHERE r.user_id=p.id AND p.active AND p.status='ATIVO'
         AND NOT master_internal.is_technical_identity(p.id)
         AND r.token_hash=$1 AND r.used_at IS NULL AND r.expires_at>now()
       RETURNING r.user_id`,
      [digest(data.token)],
    );
    if (!rows[0])
      throw new HttpError(400, 'Link inválido ou expirado. Solicite outro.');
    await tx.query('UPDATE profiles SET password_hash=$1 WHERE id=$2', [
      passwordHash,
      rows[0].user_id,
    ]);
    await tx.query('DELETE FROM sessions WHERE user_id=$1', [rows[0].user_id]);
  });
  return { ok: true };
}
