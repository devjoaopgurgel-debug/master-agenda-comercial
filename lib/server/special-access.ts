import type { Profile } from '../domain';
import { asUser, type Db } from './db';
import { digest, HttpError } from './security';
import { readSessionToken } from './session-cookie';

const capabilities = {
  TECHNICAL_OWNER: [
    'leads:read',
    'leads:self-service',
    'technical:settings',
    'technical:integrations',
    'technical:sync',
    'technical:security',
    'technical:permissions',
    'technical:logs',
    'technical:audit',
    'technical:diagnostics',
    'technical:mapping',
  ],
  LEAD_SUPERVISOR: ['leads:read', 'leads:self-service'],
} as const;

export type SpecialCapability =
  (typeof capabilities)[keyof typeof capabilities][number];

export const specialSections = {
  'central-leads': { title: 'Central de Leads', capability: 'leads:read' },
  'configuracoes-tecnicas': {
    title: 'Configurações do Sistema',
    capability: 'technical:settings',
  },
} as const satisfies Record<
  string,
  { title: string; capability: SpecialCapability }
>;

export function specialSection(section: string) {
  return Object.hasOwn(specialSections, section)
    ? specialSections[section as keyof typeof specialSections]
    : undefined;
}

export async function getSpecialCapabilities(
  user: Profile,
  sessionToken?: string,
): Promise<readonly SpecialCapability[]> {
  if (user.role !== 'ADMIN') return [];
  const token = sessionToken ?? (await readSessionToken());
  if (!token) return [];
  return asUser(user, (tx) => sessionCapabilities(tx, token));
}

async function sessionCapabilities(tx: Db, token: string): Promise<readonly SpecialCapability[]> {
  await tx.query("SELECT set_config('app.session_token_hash',$1,true)", [digest(token)]);
  const { rows } = await tx.query<{ access: string | null }>(
    'SELECT master_internal.current_special_access() AS access',
  );
  const access = rows[0]?.access;
  return access && Object.hasOwn(capabilities, access)
    ? capabilities[access as keyof typeof capabilities]
    : [];
}

export async function requireSpecialCapability(
  user: Profile,
  capability: SpecialCapability,
  sessionToken?: string,
) {
  const granted = await getSpecialCapabilities(user, sessionToken);
  if (!granted.includes(capability))
    throw new HttpError(403, 'Acesso não autorizado.');
  return granted;
}

export async function withSpecialCapability<T>(
  user: Profile,
  capability: SpecialCapability,
  read: (tx: Db, granted: readonly SpecialCapability[]) => Promise<T>,
  sessionToken?: string,
): Promise<T> {
  const token = sessionToken ?? (await readSessionToken());
  if (!token || user.role !== 'ADMIN') throw new HttpError(403, 'Acesso não autorizado.');
  return asUser(user, async (tx) => {
    const granted = await sessionCapabilities(tx, token);
    if (!granted.includes(capability)) throw new HttpError(403, 'Acesso não autorizado.');
    return read(tx, granted);
  });
}

export async function isTechnicalIdentity(tx: Db, profileId: string) {
  const { rows } = await tx.query<{ protected: boolean }>(
    'SELECT master_internal.is_technical_identity($1) AS protected',
    [profileId],
  );
  return rows[0].protected;
}

export async function requireEditableIdentity(tx: Db, profileId: string) {
  const { rows } = await tx.query<{ protected: boolean }>(
    'SELECT master_internal.is_protected_identity($1) AS protected',
    [profileId],
  );
  if (rows[0].protected)
    throw new HttpError(403, 'Esta conta não pode ser gerenciada por aqui.');
}
