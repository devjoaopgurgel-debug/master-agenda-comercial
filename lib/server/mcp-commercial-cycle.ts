import { z } from 'zod';
import type { SubscriberObservation } from './mcp-commercial-simulation';

export const simulatedSyncIntervalMs = 60_000;
export const defaultSyncTiming = {
  knownMs: 24_000,
  discoveryMs: 18_000,
  persistenceMs: 8_000,
  shutdownMs: 5_000,
  queryTimeoutMs: 4_500,
};

const timingSchema = z.strictObject({
  knownMs: z.number().int().positive(),
  discoveryMs: z.number().int().positive(),
  persistenceMs: z.number().int().min(2),
  shutdownMs: z.number().int().positive(),
  queryTimeoutMs: z.number().int().min(1).max(4_500),
});
export type SyncTiming = z.infer<typeof timingSchema>;
export const syncLimits = z
  .strictObject({
    knownBatch: z.number().int().min(1).max(100).default(60),
    discoveryPages: z.number().int().min(1).max(20).default(6),
    timing: timingSchema,
  })
  .refine(
    ({ timing }) =>
      timing.knownMs +
        timing.discoveryMs +
        timing.persistenceMs +
        timing.shutdownMs <=
        55_000 &&
      timing.knownMs >= timing.queryTimeoutMs &&
      timing.discoveryMs >= timing.queryTimeoutMs,
  );
export type SyncLimits = z.infer<typeof syncLimits>;
export type SyncCursor = {
  known_after: string | null;
  manager_after: string | null;
  discovery_pages: Record<string, number>;
};
export type SyncCounts = {
  observations: number;
  failures: number;
  discarded: number;
  pages: number;
};
export type Known = { id: string; subscriberId: number | null };
export type Manager = { id: string; externalId: number | null };
type Page = { rows: SubscriberObservation[]; hasNext: boolean };
type Phase = 'known' | 'discovery';
type CycleStatus = 'CONCLUIDA' | 'PARCIAL' | 'FALHA';

// The same scheduler is used by the isolated database adapter and the virtual
// clock capacity tests. None of these operations has an external transport.
export interface CommercialCyclePort {
  monotonicNow(): number;
  observationTime(): Date;
  hasCapacity?(): boolean;
  known(
    after: string | null,
    limit: number,
  ): Promise<{
    fair: Known[];
    urgent: Known[];
    total: number;
  }>;
  managers(): Promise<Manager[]>;
  detail(id: number, timeoutMs: number): Promise<SubscriberObservation | null>;
  search(
    page: number,
    managerId: number,
    timeoutMs: number,
  ): Promise<Page | null>;
  observe(row: SubscriberObservation, at: Date): Promise<string>;
  unavailable(id: number, at: Date): Promise<boolean>;
  checkpoint(cursor: SyncCursor, counts: SyncCounts): Promise<boolean>;
}

export function syncLeaseMs(timing: SyncTiming) {
  return (
    timing.knownMs +
    timing.discoveryMs +
    timing.persistenceMs +
    timing.shutdownMs
  );
}

class CycleBudget {
  private started: number;
  private rpc = { known: 0, discovery: 0 };
  private writes = { known: 0, discovery: 0 };

  constructor(
    private readonly port: CommercialCyclePort,
    private readonly timing: SyncTiming,
    private readonly maxWorkMs: number,
  ) {
    this.started = port.monotonicNow();
  }

  elapsed() {
    return Math.max(0, this.port.monotonicNow() - this.started);
  }
  private workLeft() {
    return (
      Math.min(
        this.maxWorkMs,
        syncLeaseMs(this.timing) - this.timing.shutdownMs,
      ) - this.elapsed()
    );
  }
  private persistenceLeft(phase: Phase) {
    const total =
      this.timing.persistenceMs - this.writes.known - this.writes.discovery;
    // Reserve half for discovery. It can use all persistence time left over.
    return phase === 'known'
      ? Math.min(
          total,
          Math.floor(this.timing.persistenceMs / 2) - this.writes.known,
        )
      : total;
  }
  canPersist(phase: Phase) {
    return (
      this.persistenceLeft(phase) > 0 && this.workLeft() > 0 &&
      (this.port.hasCapacity?.() ?? true)
    );
  }
  queryTimeout(phase: Phase) {
    if (!this.canPersist(phase)) return 0;
    const left = Math.min(
      this.timing[phase === 'known' ? 'knownMs' : 'discoveryMs'] -
        this.rpc[phase],
      this.workLeft(),
    );
    // Avoid starting a request already doomed to a shortened timeout solely
    // because the run is ending. Leave that lead for the following cycle.
    return left >= this.timing.queryTimeoutMs ? this.timing.queryTimeoutMs : 0;
  }
  async query<T>(phase: Phase, action: (timeoutMs: number) => Promise<T>) {
    const timeout = this.queryTimeout(phase);
    if (timeout <= 0) return { attempted: false } as const;
    const before = this.port.monotonicNow();
    try {
      return { attempted: true, value: await action(timeout) } as const;
    } finally {
      this.rpc[phase] += Math.max(0, this.port.monotonicNow() - before);
    }
  }
  async persistence<T>(phase: Phase, action: () => Promise<T>) {
    const before = this.port.monotonicNow();
    try {
      return await action();
    } finally {
      this.writes[phase] += Math.max(0, this.port.monotonicNow() - before);
    }
  }
  metrics() {
    return {
      knownMs: Math.ceil(this.rpc.known),
      discoveryMs: Math.ceil(this.rpc.discovery),
      persistenceMs: Math.ceil(this.writes.known + this.writes.discovery),
      elapsedMs: Math.ceil(this.elapsed()),
    };
  }
}

function sameState(a: SubscriberObservation, b: SubscriberObservation) {
  return a.open === b.open && a.responsibleId === b.responsibleId;
}

export async function runCommercialCycle(
  port: CommercialCyclePort,
  initial: SyncCursor,
  limits: SyncLimits,
  maxWorkMs = syncLeaseMs(limits.timing) - limits.timing.shutdownMs,
  discoveryFirst = false,
) {
  const cursor: SyncCursor = {
    ...initial,
    discovery_pages: { ...initial.discovery_pages },
  };
  const counts: SyncCounts = {
    observations: 0,
    failures: 0,
    discarded: 0,
    pages: 0,
  };
  const budget = new CycleBudget(port, limits.timing, maxWorkMs);
  const seen = new Map<number, SubscriberObservation | null>();
  let status: CycleStatus = 'CONCLUIDA';
  let stopped = false;
  let knownQueries = 0,
    discoveryQueries = 0,
    conflictQueries = 0,
    reused = 0;
  const incomplete = () => {
    if (status === 'CONCLUIDA') status = 'PARCIAL';
  };

  async function checkpoint(phase: Phase) {
    // A completed unit must have its progress recorded even if it consumed
    // the last of its phase allocation. The database fences expired leases.
    const accepted = await budget.persistence(phase, () =>
      port.checkpoint(cursor, counts),
    );
    if (!accepted) {
      stopped = true;
      incomplete();
    }
    return accepted;
  }

  async function observe(phase: Phase, row: SubscriberObservation, at: Date) {
    if (!budget.canPersist(phase) || stopped) {
      incomplete();
      return false;
    }
    const outcome = await budget.persistence(phase, () =>
      port.observe(row, at),
    );
    if (outcome === 'NAO_ELEGIVEL') {
      stopped = true;
      counts.failures++;
      incomplete();
      return false;
    }
    if (outcome === 'COMERCIAL_CONFIRMADA' || outcome === 'FORA_DA_FILA') {
      counts.observations++;
      seen.set(row.id, row);
    } else {
      counts.discarded++;
      // Ambiguous or old observations cannot serve as positive evidence.
      seen.set(row.id, null);
      incomplete();
    }
    return true;
  }

  async function unavailable(phase: Phase, id: number, at: Date) {
    seen.set(id, null);
    counts.failures++;
    incomplete();
    // Invalidation is a security action. Complete it even if a timed-out
    // call used the last of this phase's allowance. Fencing still applies.
    if (!(await budget.persistence(phase, () => port.unavailable(id, at))))
      stopped = true;
  }

  async function reconcileKnown() {
    if (stopped || !budget.canPersist('known')) {
      incomplete();
      return;
    }
    // Alternate a durable round-robin position with oldest observation.
    // The first slot progresses the round robin even with a one-query budget.
    const known = await budget.persistence('known', () =>
      port.known(cursor.known_after, discoveryFirst ? 101 : limits.knownBatch + 1),
    );
    const visited = new Set<string>();
    if (discoveryFirst) {
      // A validated open page already proves these IDs, including rows found
      // for the first time this round. Reserve point reads for missing IDs.
      for (const item of [...known.fair, ...known.urgent]) {
        if (item.subscriberId !== null && seen.has(item.subscriberId))
          visited.add(item.id);
      }
      reused += visited.size;
    }
    for (
      let slot = 0;
      slot < limits.knownBatch && !stopped && budget.queryTimeout('known') > 0;
      slot++
    ) {
      const choose = (rows: Known[]) =>
        rows.find((row) => !visited.has(row.id));
      const fair = choose(known.fair);
      const urgent = choose(known.urgent);
      const useFair = !!fair && (slot % 2 === 0 || !urgent);
      const item = useFair ? fair : urgent;
      if (!item) break;
      const at = port.observationTime();
      const id = item.subscriberId;
      if (id === null || seen.has(id)) {
        counts.discarded++;
      } else {
        const result = await budget.query('known', (timeout) =>
          port.detail(id, timeout),
        );
        if (!result.attempted) break;
        knownQueries++;
        if (!result.value) await unavailable('known', id, at);
        else if (!(await observe('known', result.value, at))) break;
      }
      visited.add(item.id);
      if (useFair) cursor.known_after = item.id;
      if (!(await checkpoint('known'))) break;
    }
    if (visited.size < known.total) incomplete();
  }

  async function discover() {
    // Discovery has an independent quota and a protected share of persistence.
    // A slow detail lookup cannot consume the discovery request budget.
    if (!stopped && budget.queryTimeout('discovery') > 0) {
      const managers = await budget.persistence('discovery', () =>
        port.managers(),
      );
      if (managers.length > 200) {
        counts.failures++;
        incomplete();
      } else {
        const pages: Record<string, number> = {};
        for (const manager of managers) {
          const page = cursor.discovery_pages[manager.id];
          if (Number.isInteger(page) && page >= 1 && page <= 10_000)
            pages[manager.id] = page;
        }
        cursor.discovery_pages = pages;
        const finished = new Set<string>();
        for (
          let attempt = 0;
          attempt < limits.discoveryPages &&
          !stopped &&
          budget.queryTimeout('discovery') > 0 &&
          finished.size < managers.length;
          attempt++
        ) {
          const candidates = managers.filter(
            (manager) => !finished.has(manager.id),
          );
          const manager =
            candidates.find(
              (row) =>
                cursor.manager_after === null || row.id > cursor.manager_after,
            ) ?? candidates[0];
          const page = pages[manager.id] ?? 1;
          const id = manager.externalId;
          const at = port.observationTime();
          cursor.manager_after = manager.id;
          if (id === null) {
            counts.failures++;
            incomplete();
            finished.add(manager.id);
            if (!(await checkpoint('discovery'))) break;
            continue;
          }
          const result = await budget.query('discovery', (timeout) =>
            port.search(page, id, timeout),
          );
          if (!result.attempted) {
            incomplete();
            break;
          }
          discoveryQueries++;
          counts.pages++;
          if (!result.value) {
            counts.failures++;
            incomplete();
            finished.add(manager.id);
            if (!(await checkpoint('discovery'))) break;
            continue;
          }
          let pageComplete = true;
          for (const row of result.value.rows) {
            if (stopped || !budget.canPersist('discovery')) {
              pageComplete = false;
              break;
            }
            if (seen.has(row.id)) {
              const previous = seen.get(row.id);
              if (!previous || sameState(previous, row)) {
                if (previous) reused++;
                counts.discarded++;
                continue;
              }
              // Two observations disagree about status or owner. No inferred
              // transition or late positive page may replace the point read.
              const recheckedAt = port.observationTime();
              const latest = await budget.query('discovery', (timeout) =>
                port.detail(row.id, timeout),
              );
              if (latest.attempted) conflictQueries++;
              if (!latest.attempted || !latest.value) {
                await unavailable('discovery', row.id, recheckedAt);
                pageComplete = false;
                break;
              }
              if (!(await observe('discovery', latest.value, recheckedAt))) {
                pageComplete = false;
                break;
              }
            } else if (!(await observe('discovery', row, at))) {
              pageComplete = false;
              break;
            }
          }
          if (!pageComplete) {
            incomplete();
            finished.add(manager.id);
          } else if (!result.value.hasNext) {
            delete pages[manager.id];
            finished.add(manager.id);
          } else if (page === 10_000) {
            counts.failures++;
            incomplete();
            delete pages[manager.id];
            finished.add(manager.id);
          } else pages[manager.id] = page + 1;
          // Page offset advances only after every row has been handled.
          if (!(await checkpoint('discovery'))) break;
        }
        if (finished.size < managers.length) incomplete();
      }
    } else incomplete();
  }

  try {
    if (discoveryFirst) {
      await discover();
      await reconcileKnown();
    } else {
      await reconcileKnown();
      await discover();
    }
  } catch {
    counts.failures++;
    status = 'FALHA';
  }
  if (counts.failures || stopped) incomplete();
  return {
    status: status as CycleStatus,
    cursor,
    counts,
    metrics: {
      ...budget.metrics(),
      knownQueries,
      discoveryQueries,
      conflictQueries,
      reused,
    },
  };
}
