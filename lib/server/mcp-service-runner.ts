import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db } from './db';
import { McpVault, type Sealed } from './mcp-crypto';
import {
  McpAuthorizationRejected,
  McpSecurityRejected,
} from './mcp-local-transport';
import { subscriberIdFromDemand } from './mcp-subscriber-simulation';
import type { CommercialSource } from './mcp-commercial-simulation';
import {
  defaultSyncTiming,
  runCommercialCycle,
  simulatedSyncIntervalMs,
  syncLeaseMs,
  syncLimits,
  type CommercialCyclePort,
  type SyncCursor,
  type SyncTiming,
  type SyncCounts,
} from './mcp-commercial-cycle';

const authorization = z.strictObject({
  company: z.literal('210917'),
  mode: z.literal('read'),
});
const opaque = z.string().regex(/^[\x21-\x7e]{1,8192}$/);
const stored = z.strictObject({
  access: opaque,
  refresh: opaque,
  authorization,
});
const renewal = z.object({
  access_token: opaque,
  refresh_token: opaque,
  token_type: z.string().regex(/^Bearer$/i),
  expires_in: z
    .number()
    .int()
    .min(1)
    .max(90 * 86400),
  authorization,
});
type Stored = z.infer<typeof stored>;
export type ServiceAdapter = {
  refresh: (refreshToken: string, signal: AbortSignal) => Promise<unknown>;
  useSource: <T>(
    accessToken: string,
    guard: () => Promise<boolean>,
    remaining: () => number,
    consume: (source: CommercialSource) => Promise<T>,
    onRejected: () => void,
  ) => Promise<T>;
};
export type ServiceOptions = {
  intervalSeconds?: number;
  slot?: Date;
  knownBatch?: number;
  discoveryPages?: number;
  timing?: Partial<SyncTiming>;
  renewalMarginSeconds?: number;
  startedAt?: number;
  hasCapacity?: () => boolean;
};
type Run = SyncCursor & { result: string; run_id: string; expires_at: Date };
type Credential = {
  result: string;
  ciphertext: Sealed | null;
  refresh_id: string | null;
  generation: string | null;
};

export const simulationGrantContext = (connectionId: string) =>
  JSON.stringify([
    'master-mcp-service-simulation',
    connectionId,
    '210917',
    'read',
  ]);
export const realGrantContext = (connectionId: string, clientId: string) =>
  JSON.stringify([
    'master-mcp-service-real',
    connectionId,
    '210917',
    'read',
    clientId,
  ]);
export function sealServiceGrant(
  vault: McpVault,
  context: string,
  value: unknown,
) {
  return vault.seal(stored.parse(value), context);
}
export function currentScheduledSlot(
  now: Date,
  intervalSeconds = simulatedSyncIntervalMs / 1000,
) {
  const seconds = z.number().int().min(60).max(300).parse(intervalSeconds);
  return new Date(
    Math.floor(now.valueOf() / (seconds * 1000)) * seconds * 1000,
  );
}

class ServiceStore {
  constructor(
    private readonly db: Db,
    private readonly mode: 'simulation' | 'real',
  ) {}
  private async query<T>(sql: string, params: unknown[]) {
    return this.db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE master_mcp_service');
      await tx.exec(
        "SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='3000ms'",
      );
      return (await tx.query<T>(sql, params)).rows;
    });
  }
  async reserve(connectionId: string, slot: Date, lease: number) {
    return (
      await this.query<Run>(
        this.mode === 'real'
          ? 'SELECT * FROM master_automation.reserve_real_run($1,$2,$3)'
          : 'SELECT * FROM master_automation.reserve_run($1,$2,$3)',
        [connectionId, slot, lease],
      )
    )[0];
  }
  async take(runId: string, margin: number) {
    return (
      await this.query<Credential>(
        'SELECT * FROM master_automation.take_credential($1,$2)',
        [runId, margin],
      )
    )[0];
  }
  async commitRefresh(
    runId: string,
    credential: Credential,
    envelope: Sealed,
    expiry: number,
  ) {
    return (
      await this.query<{ ok: boolean }>(
        'SELECT master_automation.finish_refresh($1,$2,$3,$4,$5) AS ok',
        [runId, credential.refresh_id, credential.generation, envelope, expiry],
      )
    )[0].ok;
  }
  async check(runId: string) {
    return (
      await this.query<{ ok: boolean }>(
        'SELECT master_automation.check_run($1) AS ok',
        [runId],
      )
    )[0].ok;
  }
  async stop(
    runId: string,
    reason: 'REAUTENTICACAO' | 'SEGURANCA',
    generation: string | null,
  ) {
    return (
      await this.query<{ ok: boolean }>(
        'SELECT master_automation.stop_service_run($1,$2,$3) AS ok',
        [runId, reason, generation],
      )
    )[0].ok;
  }
  async finishUncredentialed(runId: string) {
    return (
      await this.query<{ ok: boolean }>(
        'SELECT master_automation.finish_uncredentialed($1) AS ok',
        [runId],
      )
    )[0].ok;
  }
  async known(runId: string, after: string | null, limit: number) {
    const rows = await this.query<{
      id: string;
      external_contact_id: string;
      fair_rank: number;
      urgent_rank: number;
      total: number;
    }>('SELECT * FROM master_automation.known_contacts($1,$2,$3)', [
      runId,
      after,
      limit,
    ]);
    const item = (row: (typeof rows)[number]) => ({
      id: row.id,
      subscriberId: subscriberIdFromDemand(row.external_contact_id),
    });
    return {
      fair: rows
        .filter((row) => row.fair_rank <= limit)
        .sort((a, b) => a.fair_rank - b.fair_rank)
        .map(item),
      urgent: rows
        .filter((row) => row.urgent_rank <= limit)
        .sort((a, b) => a.urgent_rank - b.urgent_rank)
        .map(item),
      total: rows[0]?.total ?? 0,
    };
  }
  async managers(runId: string) {
    const rows = await this.query<{
      id: string;
      external_responsible_id: string;
    }>('SELECT * FROM master_automation.eligible_managers($1)', [runId]);
    return rows.map((row) => ({
      id: row.id,
      externalId: subscriberIdFromDemand(row.external_responsible_id),
    }));
  }
  async observe(
    runId: string,
    row: Parameters<CommercialCyclePort['observe']>[0],
    at: Date,
  ) {
    return (
      await this.query<{ outcome: string }>(
        'SELECT master_automation.observe($1,$2,$3,$4,$5,$6,$7) AS outcome',
        [
          runId,
          randomUUID(),
          String(row.id),
          at,
          row.responsibleId === null ? null : String(row.responsibleId),
          row.open,
          row.displayName,
        ],
      )
    )[0].outcome;
  }
  async unavailable(runId: string, id: number, at: Date) {
    return (
      await this.query<{ ok: boolean }>(
        'SELECT master_automation.unavailable($1,$2,$3) AS ok',
        [runId, String(id), at],
      )
    )[0].ok;
  }
  async checkpoint(
    runId: string,
    cursor: SyncCursor,
    counts: SyncCounts,
    latency: number,
    status?: 'CONCLUIDA' | 'PARCIAL' | 'FALHA',
  ) {
    return (
      await this.query<{ ok: boolean }>(
        'SELECT master_automation.checkpoint($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS ok',
        [
          runId,
          cursor.known_after,
          cursor.manager_after,
          JSON.stringify(cursor.discovery_pages),
          counts.observations,
          counts.failures,
          counts.discarded,
          counts.pages,
          latency,
          status ?? null,
        ],
      )
    )[0].ok;
  }
}

async function renewGrant(
  fixture: ServiceAdapter,
  refresh: string,
  timeout: number,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      Promise.resolve().then(() => fixture.refresh(refresh, controller.signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Prazo excedido.'));
        }, timeout);
      }),
    ]);
    const result = renewal.parse(response);
    if (result.refresh_token === refresh) throw new Error('Rotação inválida.');
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export async function runServiceTick(
  connectionId: string,
  vault: McpVault,
  fixture: ServiceAdapter,
  options: ServiceOptions,
  db: Db,
  mode: 'simulation' | 'real',
  context: string,
) {
  z.uuid().parse(connectionId);
  const started = options.startedAt ?? performance.now();
  const limits = syncLimits.parse({
    knownBatch: options.knownBatch,
    discoveryPages: options.discoveryPages,
    timing: { ...defaultSyncTiming, ...options.timing },
  });
  const interval = z
    .number()
    .int()
    .min(60)
    .max(300)
    .parse(options.intervalSeconds ?? 60);
  const slot = z
    .date()
    .parse(options.slot ?? currentScheduledSlot(new Date(), interval));
  const margin = z
    .number()
    .int()
    .min(60)
    .max(180)
    .parse(options.renewalMarginSeconds ?? 90);
  const total = syncLeaseMs(limits.timing);
  const service = new ServiceStore(db, mode);
  let run: Run;
  try {
    const lease = Math.floor(total - (performance.now() - started));
    if (lease < 1000) return { status: 'FALHA' };
    run = await service.reserve(connectionId, slot, lease);
  } catch {
    return { status: 'FALHA' };
  }
  if (run.result !== 'RESERVADA') return { status: run.result };
  const runId = run.run_id;
  const remaining = () =>
    Math.floor(
      Math.min(
        total - (performance.now() - started),
        new Date(run.expires_at).valueOf() - Date.now(),
      ) - limits.timing.shutdownMs,
    );
  let credential: Credential | undefined;
  let tokens: Stored;
  const stop = async (reason: 'REAUTENTICACAO' | 'SEGURANCA') => {
    try {
      return {
        status: (await service.stop(
          runId,
          reason,
          credential?.generation ?? null,
        ))
          ? reason
          : 'EXPIRADA',
      };
    } catch {
      return { status: 'FALHA' };
    }
  };
  try {
    if (remaining() < limits.timing.queryTimeoutMs) {
      await service.finishUncredentialed(runId);
      return { status: 'FALHA' };
    }
    credential = await service.take(runId, margin);
    if (credential.result === 'REAUTENTICACAO') return stop('REAUTENTICACAO');
    if (credential.result !== 'AUTORIZADA' && credential.result !== 'RENOVAR') {
      await service.finishUncredentialed(runId);
      return { status: credential.result };
    }
    try {
      tokens = vault.open(credential.ciphertext, context, stored);
    } catch {
      return stop('REAUTENTICACAO');
    }
    if (credential.result === 'RENOVAR') {
      let rotated: z.infer<typeof renewal>;
      try {
        if (remaining() < limits.timing.queryTimeoutMs)
          return stop('REAUTENTICACAO');
        rotated = await renewGrant(
          fixture,
          tokens.refresh,
          limits.timing.queryTimeoutMs,
        );
      } catch {
        return stop('REAUTENTICACAO');
      }
      tokens = {
        access: rotated.access_token,
        refresh: rotated.refresh_token,
        authorization: rotated.authorization,
      };
      // If persistence is uncertain, do not retry the refresh or erase a
      // potentially newer grant. Its durable reservation decides recovery.
      if (
        !(await service.commitRefresh(
          runId,
          credential,
          vault.seal(tokens, context),
          rotated.expires_in,
        ))
      )
        return { status: 'REAUTENTICACAO' };
      credential = await service.take(runId, margin);
      if (credential.result === 'BLOQUEADA' || credential.result === 'OCUPADA')
        return { status: 'EXPIRADA' };
      if (credential.result !== 'AUTORIZADA') return stop('REAUTENTICACAO');
    }
  } catch {
    // The process may have failed after the provider rotated the token. Leave
    // the reservation intact; a subsequent tick must treat expiry as ambiguous.
    await service.finishUncredentialed(runId).catch(() => false);
    return { status: 'FALHA' };
  }
  let rejected = false,
    maxLatency = 0;
  try {
    if (
      remaining() < limits.timing.queryTimeoutMs ||
      !(await service.check(runId))
    )
      return { status: 'EXPIRADA' };
    return await fixture.useSource(
      tokens.access,
      () => service.check(runId),
      remaining,
      async (source) => {
        source.assertContext();
        async function guardedQuery<T>(query: () => Promise<T | null>) {
          if (rejected) {
            await stop('REAUTENTICACAO');
            return null;
          }
          if (
            remaining() < limits.timing.queryTimeoutMs ||
            !(await service.check(runId)) ||
            remaining() < limits.timing.queryTimeoutMs
          )
            return null;
          const before = performance.now();
          const result = await query();
          maxLatency = Math.min(
            55000,
            Math.max(maxLatency, Math.ceil(performance.now() - before)),
          );
          if (rejected) {
            await stop('REAUTENTICACAO');
            return null;
          }
          if (remaining() <= 0 || !(await service.check(runId))) return null;
          return result;
        }
        const port: CommercialCyclePort = {
          monotonicNow: () => performance.now(),
          observationTime: () => new Date(),
          hasCapacity: options.hasCapacity,
          known: (after, limit) => service.known(runId, after, limit),
          managers: () => service.managers(runId),
          detail: (id, timeout) =>
            guardedQuery(() => source.detail(id, timeout)),
          search: (page, id, timeout) =>
            guardedQuery(() => source.search(page, id, timeout)),
          observe: (row, at) => service.observe(runId, row, at),
          unavailable: (id, at) => service.unavailable(runId, id, at),
          checkpoint: (cursor, counts) =>
            service.checkpoint(runId, cursor, counts, maxLatency),
        };
        const outcome = await runCommercialCycle(
          port,
          run,
          limits,
          Math.max(0, remaining()),
          mode === 'real',
        );
        const finished = await service
          .checkpoint(
            runId,
            outcome.cursor,
            outcome.counts,
            maxLatency,
            outcome.status,
          )
          .catch(() => false);
        return {
          status: finished
            ? outcome.status
            : rejected
              ? 'REAUTENTICACAO'
              : 'EXPIRADA',
          ...outcome.counts,
          metrics: { ...outcome.metrics, maxLatencyMs: maxLatency },
        };
      },
      () => {
        rejected = true;
      },
    );
  } catch (error) {
    if (error instanceof McpAuthorizationRejected || rejected)
      return stop('REAUTENTICACAO');
    if (error instanceof McpSecurityRejected) return stop('SEGURANCA');
    await service
      .checkpoint(
        runId,
        run,
        { observations: 0, failures: 1, discarded: 0, pages: 0 },
        maxLatency,
        'FALHA',
      )
      .catch(() => false);
    return { status: 'FALHA' };
  }
}
