import type { Profile } from '../domain';
import { sessionUser } from './auth';
import { asUser } from './db';
import { digest, HttpError } from './security';
import { readSessionToken } from './session-cookie';

export type SellerLead = {
  id: string;
  display_name: string | null;
  segment: string | null;
  services: string[];
  event_date: string | null;
  captured_at: Date | string;
  last_observed_at: Date | string;
};

export async function readSellerLeads(
  user: Profile,
  sessionToken?: string,
) {
  const token = sessionToken ?? (await readSessionToken());

  if (!token) {
    throw new HttpError(401, 'Sua sessão expirou. Entre novamente.');
  }

  const current = await sessionUser(token);

  if (!current || current.id !== user.id) {
    throw new HttpError(401, 'Sua sessão expirou. Entre novamente.');
  }

  if (current.role !== 'VENDEDOR' || user.role !== 'VENDEDOR') {
    throw new HttpError(403, 'Acesso não autorizado.');
  }

  return asUser(current, async (tx) => {
    await tx.query(
      "SELECT set_config('app.session_token_hash',$1,true)",
      [digest(token)],
    );

    const { rows } = await tx.query<SellerLead>(
      'SELECT * FROM master_leads.read_own_commercial_leads()',
    );

    return {
      leads: rows,
      total: rows.length,
    };
  });
}