import process from 'node:process';
import { z } from 'zod';
import type { Db } from './db';
import { McpVault } from './mcp-crypto';
import {
  corporateMcp,
  tokenEndpoint,
  requestWorkerMcp,
  readCorporateOAuthResponse,
} from './mcp-homologation';
import { withCommercialMcpSource } from './mcp-local-transport';
import {
  realGrantContext,
  runServiceTick,
  type ServiceAdapter,
} from './mcp-service-runner';
import { quotaHasHeadroom, type QuotaReading } from './mcp-supabase-quota';

export const realSyncIntervalSeconds = 120;
const authorization = { company: '210917', mode: 'read' } as const;
const clientIdSchema = z.string().regex(/^[\x21-\x7e]{1,512}$/);
const opaque = z.string().regex(/^[\x21-\x7e]{1,8192}$/);
const providerRenewal = z.object({
  access_token: opaque,
  refresh_token: opaque,
  token_type: z.string().regex(/^Bearer$/i),
  expires_in: z.number().int().min(120).max(900),
  scope: z.literal('company_admin').optional(),
  company_id: z.union([z.literal(210917), z.literal('210917')]).optional(),
  company: z.union([z.literal(210917), z.literal('210917')]).optional(),
  mode: z.literal('read').optional(),
  authorization: z
    .object({ company: z.literal('210917'), mode: z.literal('read') })
    .optional(),
});

export function realServiceAdapter(
  clientId: string,
  request = requestWorkerMcp,
): ServiceAdapter {
  clientIdSchema.parse(clientId);
  let calls = 0;
  const bounded = async (url: string, init: RequestInit) => {
    if (++calls > 80) throw new Error('Limite de consultas da rodada.');
    return request(url, init);
  };
  return {
    async refresh(refreshToken, signal) {
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        resource: corporateMcp,
      });
      const result = providerRenewal.parse(
        await readCorporateOAuthResponse(
          await bounded(tokenEndpoint, {
            method: 'POST',
            signal,
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
            body: form.toString(),
          }),
        ),
      );
      // The original approved context is retained across rotation. The fresh
      // MCP session must independently confirm company and read-only before
      // any subscriber query. Explicit contradictory renewal metadata fails.
      return { ...result, authorization };
    },
    async useSource(accessToken, guard, remaining, consume, onRejected) {
      return withCommercialMcpSource(
        async (init) => {
          if (
            init.method !== 'DELETE' &&
            (remaining() <= 0 || !(await guard()) || remaining() <= 0)
          )
            throw new Error('Autorização ou rodada expirada.');
          return bounded(corporateMcp, init);
        },
        accessToken,
        Math.min(45000, Math.floor(remaining())),
        consume,
        onRejected,
      );
    },
  };
}

export async function serviceQuery<T>(db: Db, sql: string, values: unknown[]) {
  return db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE master_mcp_service');
    await tx.exec(
      "SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='3000ms'",
    );
    return (await tx.query<T>(sql, values)).rows[0];
  });
}

export async function runRealServiceTick(
  connectionId: string,
  clientId: string,
  slot: Date,
  vault: McpVault,
  db: Db,
  readQuota: () => Promise<QuotaReading>,
  startedAt = performance.now(),
  request = requestWorkerMcp,
) {
  z.uuid().parse(connectionId);
  clientIdSchema.parse(clientId);
  if (process.env.NODE_ENV === 'test' && request === requestWorkerMcp)
    throw new Error('Transporte externo desabilitado em teste.');
  const claim = await serviceQuery<{ ok: boolean }>(
    db,
    'SELECT master_automation.claim_dispatch($1,$2) AS ok',
    [connectionId, slot],
  );
  if (!claim?.ok) return { status: 'BLOQUEADA' };
  let quota: QuotaReading | null = null;
  try {
    quota = await readQuota();
  } catch {
    /* missing meter: latch the circuit open */
  }
  const allowed = await serviceQuery<{ ok: boolean }>(
    db,
    'SELECT master_automation.record_quota($1,$2,$3,$4,$5) AS ok',
    [
      connectionId,
      slot,
      quota?.invocations ?? null,
      quota?.egress ?? null,
      quota?.logs ?? null,
    ],
  );
  if (!allowed?.ok || !quota || !quotaHasHeadroom(quota))
    return { status: 'COTA_BLOQUEADA' };
  return runServiceTick(
    connectionId,
    vault,
    realServiceAdapter(clientId, request),
    { intervalSeconds: realSyncIntervalSeconds, slot, startedAt },
    db,
    'real',
    realGrantContext(connectionId, clientId),
  );
}
