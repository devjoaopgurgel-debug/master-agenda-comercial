import { z } from 'zod';
import type { Profile } from '../domain';
import { database } from './db';
import { digest, HttpError } from './security';
import { requireIsolatedMcpSimulation } from './mcp-subscriber-simulation';

const actions = {
  PAUSAR: 'PAUSADA',
  DESLIGAR_SEGURANCA: 'DESABILITADA_SEGURANCA',
  REQUERER_REAUTENTICACAO: 'REAUTENTICACAO_NECESSARIA',
  DESCONECTAR: 'DESCONECTADA',
  PREPARAR_HOMOLOGACAO: 'AGUARDANDO_HOMOLOGACAO',
} as const;
const inputSchema = z.strictObject({
  connectionId: z.uuid(),
  action: z.enum([
    'PAUSAR',
    'DESLIGAR_SEGURANCA',
    'REQUERER_REAUTENTICACAO',
    'DESCONECTAR',
    'PREPARAR_HOMOLOGACAO',
  ]),
});
type Actor = { user: Profile; sessionToken: string };

// Privileged fixture only. No application route or database grant is introduced.
export async function simulateMcpSafetyTransition(
  actor: Actor,
  input: unknown,
) {
  requireIsolatedMcpSimulation();
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, 'Transição inválida.');
  const { connectionId, action } = parsed.data;
  const target = actions[action];
  const db = await database();
  return db.transaction(async (tx) => {
    await tx.exec('LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE');
    await tx.query(
      "SELECT set_config('app.user_id',$1,true),set_config('app.session_token_hash',$2,true)",
      [actor.user.id, digest(actor.sessionToken)],
    );
    const {
      rows: [session],
    } = await tx.query<{ access: string }>(
      `SELECT master_internal.current_special_access() AS access FROM public.sessions s
       WHERE user_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp() FOR SHARE`,
      [actor.user.id, digest(actor.sessionToken)],
    );
    if (session?.access !== 'TECHNICAL_OWNER')
      throw new HttpError(403, 'Acesso não autorizado.');
    await tx.exec(
      'LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE',
    );
    const {
      rows: [connection],
    } = await tx.query<{ connection_status: string }>(
      `SELECT connection_status FROM master_internal.integration_connections WHERE id=$1
       AND company_id='210917' AND provider='BOTCONVERSA' FOR UPDATE`,
      [connectionId],
    );
    if (!connection) throw new HttpError(404, 'Integração indisponível.');
    if (
      connection.connection_status === 'DESABILITADA_SEGURANCA' &&
      action !== 'DESLIGAR_SEGURANCA'
    )
      throw new HttpError(
        409,
        'Desligamento de segurança exige nova aprovação.',
      );
    await tx.query(
      `UPDATE master_internal.integration_connections SET enabled=false,connection_status=$2,
      responsibility_scope_mode='DESABILITADA',source_approved_at=NULL,source_approved_by=NULL WHERE id=$1`,
      [connectionId, target],
    );
    await tx.query(
      `UPDATE master_leads.commercial_leads SET information_status='DESATUALIZADA',
      commercial_scope_confirmed_at=NULL,commercial_scope_mapping_id=NULL
      WHERE connection_id=$1 AND (commercial_scope_confirmed_at IS NOT NULL OR information_status='CONFIRMADA')`,
      [connectionId],
    );
    await tx.query(
      `UPDATE master_internal.commercial_sync_runs SET status='PARCIAL',finished_at=clock_timestamp()
      WHERE connection_id=$1 AND status='EXECUTANDO'`,
      [connectionId],
    );
    await tx.query(
      'DELETE FROM master_internal.mcp_oauth_attempts WHERE connection_id=$1',
      [connectionId],
    );
    // Even a pause discards the local grant, so no ambiguous refresh is reused.
    const credentialStatus =
      action === 'DESCONECTAR' || action === 'DESLIGAR_SEGURANCA'
        ? 'DESCONECTADA_LOCAL'
        : 'REAUTENTICACAO';
    await tx.query(
      `UPDATE master_internal.mcp_credentials SET status=$2,ciphertext=NULL,expires_at=NULL,
      refresh_id=NULL,refresh_until=NULL WHERE connection_id=$1`,
      [connectionId, credentialStatus],
    );
    await tx.query(
      'INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action) VALUES($1,$2,$3)',
      [
        connectionId,
        actor.user.id,
        action === 'PREPARAR_HOMOLOGACAO'
          ? 'CONFIGURACAO_ALTERADA'
          : 'FONTE_DESABILITADA',
      ],
    );
    return {
      status: target,
      enabled: false,
      remoteRevocation: 'NAO_SOLICITADA',
    } as const;
  });
}
