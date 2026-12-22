import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Profile } from '../domain';
import { database, type Db } from './db';
import { withSpecialCapability } from './special-access';
import { McpVault, type Sealed } from './mcp-crypto';
import { McpAuthorizationRejected } from './mcp-local-transport';
import {
  requireIsolatedMcpSimulation,
  subscriberIdFromDemand,
} from './mcp-subscriber-simulation';
import {
  SimulatedCommercialSource,
  type CommercialMcpFixture,
} from './mcp-commercial-simulation';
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
type ServiceFixture = {
  refresh: (refreshToken: string, signal: AbortSignal) => Promise<unknown>;
  source: (accessToken: string) => CommercialMcpFixture;
};
type Options = {
  intervalSeconds?: number;
  slot?: Date;
  knownBatch?: number;
  discoveryPages?: number;
  timing?: Partial<SyncTiming>;
  renewalMarginSeconds?: number;
};
type Run = SyncCursor & { result: string; run_id: string; expires_at: Date };
type Credential = {
  result: string;
  ciphertext: Sealed | null;
  refresh_id: string | null;
  generation: string | null;
};
type Actor = { user: Profile; sessionToken: string };

// Explicitly separate fictitious grants from both historical and future real
// OAuth material. The AES-GCM envelope and key handling are shared.
const context = (connectionId: string) =>
  JSON.stringify([
    'master-mcp-service-simulation',
    connectionId,
    '210917',
    'read',
  ]);
export function sealSimulatedServiceGrant(
  vault: McpVault,
  connectionId: string,
  value: unknown,
) {
  requireIsolatedMcpSimulation();
  return vault.seal(stored.parse(value), context(z.uuid().parse(connectionId)));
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

// These administrative commands are local-only and use the same session and
// capability checks as the technical console. No endpoint or real mode exists.
export async function approveSimulatedService(
  actor: Actor,
  connectionId: string,
  intervalSeconds = 60,
) {
  requireIsolatedMcpSimulation();
  return withSpecialCapability(
    actor.user,
    'technical:sync',
    async (tx) => {
      const {
        rows: [row],
      } = await tx.query<{ approved: boolean }>(
        'SELECT master_automation.approve_simulation($1,$2) AS approved',
        [connectionId, intervalSeconds],
      );
      return row.approved;
    },
    actor.sessionToken,
  );
}
export async function stopSimulatedService(
  actor: Actor,
  connectionId: string,
  reason: 'PAUSA' | 'SEGURANCA' | 'REAUTENTICACAO' | 'DESCONECTADA',
) {
  requireIsolatedMcpSimulation();
  return withSpecialCapability(
    actor.user,
    'technical:sync',
    async (tx) => {
      const {
        rows: [row],
      } = await tx.query<{ stopped: boolean }>(
        'SELECT master_automation.owner_stop($1,$2) AS stopped',
        [connectionId, reason],
      );
      return row.stopped;
    },
    actor.sessionToken,
  );
}

// The future dedicated project will use its own DB login. The local harness
// exercises precisely the same SQL grants by switching role for each short
// transaction. No service operation sees the owner's personal session.
class ServiceStore {
  constructor(private readonly db: Db) {}
  private async query<T>(sql: string, params: unknown[]) {
    requireIsolatedMcpSimulation();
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
        'SELECT * FROM master_automation.reserve_run($1,$2,$3)',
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

async function renewFixture(
  fixture: ServiceFixture,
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

// A scheduler supplies only a time slot. There is no HTTP route, deployment,
// environment override or live MCP transport in this phase.
export async function runSimulatedServiceTick(
  connectionId: string,
  vault: McpVault,
  fixture: ServiceFixture,
  options: Options = {},
  db?: Db,
) {
  requireIsolatedMcpSimulation();
  z.uuid().parse(connectionId);
  const started = performance.now();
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
  const service = new ServiceStore(db ?? (await database()));
  let run: Run;
  try {
    run = await service.reserve(connectionId, slot, total);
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
      tokens = vault.open(credential.ciphertext, context(connectionId), stored);
    } catch {
      return stop('REAUTENTICACAO');
    }
    if (credential.result === 'RENOVAR') {
      let rotated: z.infer<typeof renewal>;
      try {
        if (remaining() < limits.timing.queryTimeoutMs)
          return stop('REAUTENTICACAO');
        rotated = await renewFixture(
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
          vault.seal(tokens, context(connectionId)),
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
  let source: SimulatedCommercialSource;
  try {
    const supplied = fixture.source(tokens.access);
    source = new SimulatedCommercialSource(
      {
        ...supplied,
        invoke: async (name, args) => {
          try {
            return await supplied.invoke(name, args);
          } catch (error) {
            if (error instanceof McpAuthorizationRejected) rejected = true;
            throw error;
          }
        },
      },
      limits.timing.queryTimeoutMs,
    );
    source.assertContext();
  } catch {
    return stop('SEGURANCA');
  }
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
    known: (after, limit) => service.known(runId, after, limit),
    managers: () => service.managers(runId),
    detail: (id, timeout) => guardedQuery(() => source.detail(id, timeout)),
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
}
