import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  defaultSyncTiming,
  runCommercialCycle,
  syncLimits,
  simulatedSyncIntervalMs,
  type CommercialCyclePort,
  type SyncCursor,
  type Manager,
  type SyncLimits,
} from '../lib/server/mcp-commercial-cycle';
import type { SubscriberObservation } from '../lib/server/mcp-commercial-simulation';

const plan = (changes: Partial<SyncLimits> = {}) =>
  syncLimits.parse({
    knownBatch: 60,
    discoveryPages: 6,
    timing: defaultSyncTiming,
    ...changes,
  });
const emptyCursor = (): SyncCursor => ({
  known_after: null,
  manager_after: null,
  discovery_pages: {},
});
const uuid = (id: number) => id.toString().padStart(10, '0');

function virtualOperation(
  volume: number,
  managerCount: number,
  latency: number,
  writeCost = 8,
) {
  let now = 0;
  let persisted = emptyCursor();
  const remote = new Map<number, SubscriberObservation>();
  const saved = new Map<
    number,
    { row: SubscriberObservation; observed: number; valid: boolean }
  >();
  const managers: Manager[] = Array.from(
    { length: managerCount },
    (_, index) => ({
      id: uuid(index + 1),
      externalId: index + 1,
    }),
  );
  const calls: {
    kind: 'detail' | 'search';
    id: number;
    page?: number;
    at: number;
  }[] = [];
  const firstObserved = new Map<number, number>();
  const visitedManagers = new Map<number, number>();
  const failures = new Set<string>();
  for (let id = 1; id <= volume + 1; id++) {
    const row = {
      id,
      displayName: 'Fictício',
      open: true,
      responsibleId:
        id === volume + 1 ? managerCount : ((id - 1) % managerCount) + 1,
    };
    remote.set(id, row);
    if (id <= volume) saved.set(id, { row, observed: 0, valid: true });
  }
  function advance(ms: number) {
    now += ms;
  }
  function query(timeout: number) {
    advance(Math.min(latency, timeout));
    return latency <= timeout;
  }
  const port: CommercialCyclePort = {
    monotonicNow: () => now,
    observationTime: () => new Date(now),
    async known(after, limit) {
      advance(10);
      const rows = [...saved.entries()]
        .filter(
          ([, value]) => value.row.open && value.row.responsibleId !== null,
        )
        .map(([id, value]) => ({
          id: uuid(id),
          subscriberId: id,
          at: value.observed,
        }));
      const fair = [...rows]
        .sort((a, b) => {
          const bucket = (id: string) => (after === null || id > after ? 0 : 1);
          return bucket(a.id) - bucket(b.id) || a.id.localeCompare(b.id);
        })
        .slice(0, limit);
      const urgent = [...rows]
        .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
        .slice(0, limit);
      return { fair, urgent, total: rows.length };
    },
    async managers() {
      advance(10);
      return managers;
    },
    async detail(id, timeout) {
      calls.push({ kind: 'detail', id, at: now });
      return query(timeout) && !failures.has('detail:' + id)
        ? (remote.get(id) ?? null)
        : null;
    },
    async search(page, id, timeout) {
      calls.push({ kind: 'search', id, page, at: now });
      if (!query(timeout) || failures.has('search:' + id + ':' + page))
        return null;
      if (!visitedManagers.has(id)) visitedManagers.set(id, now);
      const rows = [...remote.values()].filter(
        (row) => row.open && row.responsibleId === id,
      );
      return {
        rows: rows.slice((page - 1) * 30, page * 30),
        hasNext: rows.length > page * 30,
      };
    },
    async observe(row, at) {
      advance(writeCost);
      const first = firstObserved.get(row.id);
      if (first === undefined) firstObserved.set(row.id, now);
      saved.set(row.id, {
        row: { ...row },
        observed: at.valueOf(),
        valid: true,
      });
      return row.open ? 'COMERCIAL_CONFIRMADA' : 'FORA_DA_FILA';
    },
    async unavailable(id) {
      advance(writeCost);
      const value = saved.get(id);
      if (value) value.valid = false;
      return true;
    },
    async checkpoint(cursor) {
      advance(2);
      persisted = structuredClone(cursor);
      return true;
    },
  };
  return {
    port,
    remote,
    saved,
    calls,
    failures,
    firstObserved,
    visitedManagers,
    startCycle: (cycle: number) => {
      now = Math.max(now, cycle * simulatedSyncIntervalMs);
    },
    getCursor: () => structuredClone(persisted),
    expired: () =>
      [...saved.values()].filter(
        (value) => !value.valid || now - value.observed > 300_000,
      ).length,
  };
}

void test('produção percorre as páginas antes da consulta pontual e reconcilia uma saída', async () => {
  const lab = virtualOperation(71, 5, 100);
  const moved = lab.remote.get(1)!;
  lab.remote.set(1, { ...moved, responsibleId: 50 });
  const result = await runCommercialCycle(lab.port, lab.getCursor(), plan(), undefined, true);
  assert.equal(result.status, 'CONCLUIDA');
  assert.equal(result.counts.observations, 72);
  assert.equal(result.metrics.knownQueries, 1);
  assert.equal(lab.visitedManagers.size, 5);
  assert.ok(lab.calls.slice(0, -1).every((call) => call.kind === 'search'));
  assert.equal(lab.calls.at(-1)?.id, 1);
  assert.equal(lab.saved.get(1)?.row.responsibleId, 50);
  assert.ok(lab.firstObserved.has(72));
});

void test('limite de dados preserva o checkpoint sem marcar página incompleta como concluída', async () => {
  const lab = virtualOperation(8, 1, 100);
  lab.port.hasCapacity = () => lab.firstObserved.size < 3;
  const result = await runCommercialCycle(lab.port, lab.getCursor(), plan(), undefined, true);
  assert.equal(result.status, 'PARCIAL');
  assert.equal(result.counts.observations, 3);
  assert.equal(lab.getCursor().discovery_pages[uuid(1)], undefined);
  assert.equal(result.metrics.knownQueries, 0);
});

for (const [volume, managers] of [
  [50, 3],
  [100, 5],
  [250, 8],
  [500, 12],
  [1000, 20],
]) {
  void test(`capacidade virtual de ${volume} leads e ${managers} responsáveis, três latências`, async (t) => {
    for (const latency of [100, 1_200, 4_500]) {
      const lab = virtualOperation(volume, managers, latency);
      let maxExpired = 0,
        partial = 0,
        maxCalls = 0,
        maxDuration = 0,
        maxKnown = 0,
        maxDiscovery = 0,
        totalCalls = 0,
        failures = 0;
      const pagesPerCycle: number[] = [];
      for (let n = 0; n < 12; n++) {
        lab.startCycle(n);
        const result = await runCommercialCycle(
          lab.port,
          lab.getCursor(),
          plan(),
        );
        const m = result.metrics;
        const count = m.knownQueries + m.discoveryQueries + m.conflictQueries;
        assert.ok(m.knownMs <= defaultSyncTiming.knownMs);
        assert.ok(m.discoveryMs <= defaultSyncTiming.discoveryMs);
        assert.ok(m.elapsedMs <= 55_000 - defaultSyncTiming.shutdownMs);
        assert.ok(
          m.discoveryQueries > 0,
          'descoberta deve ter tempo mesmo sob carga',
        );
        assert.ok(m.knownQueries > 0, 'reconciliação deve avançar');
        assert.notEqual(result.status, 'FALHA');
        partial += Number(result.status === 'PARCIAL');
        failures += result.counts.failures;
        maxExpired = Math.max(maxExpired, lab.expired());
        maxCalls = Math.max(maxCalls, count);
        maxDuration = Math.max(maxDuration, m.elapsedMs);
        maxKnown = Math.max(maxKnown, m.knownMs);
        maxDiscovery = Math.max(maxDiscovery, m.discoveryMs);
        totalCalls += count;
        pagesPerCycle.push(result.counts.pages);
      }
      assert.equal(
        lab.visitedManagers.size,
        managers,
        'todos os responsáveis devem receber uma vez',
      );
      assert.ok(
        lab.firstObserved.has(volume + 1),
        'nova demanda no último responsável deve ser encontrada',
      );
      const knownVisited = [...lab.firstObserved.keys()].filter(
        (id) => id <= volume,
      ).length;
      t.diagnostic(
        JSON.stringify({
          volume,
          managers,
          latency,
          cycles: 12,
          maxCalls,
          totalCalls,
          maxDuration,
          maxKnown,
          maxDiscovery,
          newLeadMs: lab.firstObserved.get(volume + 1),
          sweepManagersMs: Math.max(...lab.visitedManagers.values()),
          knownVisited,
          fullKnownSweepMs:
            knownVisited === volume
              ? Math.max(
                  ...[...lab.firstObserved]
                    .filter(([id]) => id <= volume)
                    .map(([, at]) => at),
                )
              : null,
          maxExpired,
          partial,
          failures,
          minPages: Math.min(...pagesPerCycle),
        }),
      );
    }
  });
}

void test('prioridade por vencimento intercala com cursor justo e observação positiva de página poupa consultas', async () => {
  const lab = virtualOperation(35, 2, 100);
  lab.saved.get(30)!.observed = -299_000;
  const config = plan({ knownBatch: 2, discoveryPages: 2 });
  const result = await runCommercialCycle(lab.port, lab.getCursor(), config);
  const details = lab.calls.filter((call) => call.kind === 'detail');
  assert.deepEqual(
    details.map((call) => call.id),
    [1, 30],
  );
  assert.equal(result.metrics.knownQueries, 2);
  assert.equal(result.metrics.reused, 2);
  assert.equal(lab.firstObserved.size, 36);
  assert.ok(lab.saved.get(35)!.observed > 0);
  assert.equal(lab.getCursor().known_after, uuid(1));
});

void test('uma fase esgotada preserva descoberta e deixa consultas curtas para o próximo ciclo', async () => {
  const lab = virtualOperation(100, 2, 1_200);
  const config = plan({
    timing: {
      knownMs: 2_500,
      discoveryMs: 2_500,
      persistenceMs: 500,
      shutdownMs: 200,
      queryTimeoutMs: 1_200,
    },
  });
  const result = await runCommercialCycle(lab.port, lab.getCursor(), config);
  assert.equal(result.status, 'PARCIAL');
  assert.equal(result.metrics.knownQueries, 2);
  assert.equal(result.metrics.discoveryQueries, 2);
  assert.equal(result.metrics.knownMs, 2_400);
  assert.equal(result.metrics.discoveryMs, 2_400);
  assert.ok(result.metrics.elapsedMs < 5_500);
  assert.throws(() =>
    plan({ timing: { ...defaultSyncTiming, discoveryMs: 30_000 } }),
  );
});

void test('persistência lenta na reconciliação reserva capacidade para descoberta', async () => {
  const lab = virtualOperation(100, 3, 100, 250);
  const result = await runCommercialCycle(lab.port, lab.getCursor(), plan());
  assert.ok(result.metrics.knownQueries < 60);
  assert.ok(result.metrics.discoveryQueries > 0);
  assert.equal(result.status, 'PARCIAL');
  assert.ok(result.metrics.elapsedMs < 50_000);
});

void test('página que falha não avança, demais responsáveis seguem e recuperação retoma a página', async () => {
  const lab = virtualOperation(120, 2, 100);
  lab.failures.add('search:1:1');
  const config = plan({ knownBatch: 1, discoveryPages: 2 });
  const first = await runCommercialCycle(lab.port, lab.getCursor(), config);
  assert.equal(first.status, 'PARCIAL');
  assert.equal(first.counts.failures, 1);
  assert.equal(lab.getCursor().discovery_pages[uuid(1)], undefined);
  assert.equal(lab.getCursor().discovery_pages[uuid(2)], 2);
  lab.failures.clear();
  lab.startCycle(1);
  const start = lab.calls.length;
  await runCommercialCycle(lab.port, lab.getCursor(), config);
  assert.deepEqual(
    lab.calls
      .slice(start)
      .filter((call) => call.kind === 'search')
      .map((call) => [call.id, call.page]),
    [
      [1, 1],
      [2, 2],
    ],
  );
});

void test('interrupção preserva o último checkpoint concluído e repete somente a página incompleta', async () => {
  const lab = virtualOperation(65, 1, 100);
  const config = plan({ knownBatch: 1, discoveryPages: 3 });
  const original = lab.port.checkpoint.bind(lab.port);
  lab.port.checkpoint = async (cursor, counts) => {
    if (counts.pages === 2) throw new Error('processo interrompido');
    return original(cursor, counts);
  };
  const stopped = await runCommercialCycle(lab.port, lab.getCursor(), config);
  assert.equal(stopped.status, 'FALHA');
  assert.equal(lab.getCursor().discovery_pages[uuid(1)], 2);
  lab.port.checkpoint = original;
  lab.startCycle(1);
  const start = lab.calls.length;
  await runCommercialCycle(lab.port, lab.getCursor(), config);
  assert.equal(
    lab.calls.slice(start).find((call) => call.kind === 'search')?.page,
    2,
  );
  assert.equal(lab.saved.size, 66);
});

void test('conflito de estado com responsável igual exige nova consulta e falha invalida sem reabrir', async () => {
  const lab = virtualOperation(1, 1, 100);
  const row = lab.remote.get(1)!;
  lab.remote.set(1, { ...row, open: false });
  const original = lab.port.detail.bind(lab.port);
  let detailCalls = 0;
  lab.port.detail = async (id, timeout) => {
    detailCalls++;
    if (detailCalls === 2) lab.failures.add('detail:' + id);
    return original(id, timeout);
  };
  const search = lab.port.search.bind(lab.port);
  lab.port.search = async (page, id, timeout) => {
    const result = await search(page, id, timeout);
    return result && { rows: [row, ...result.rows], hasNext: result.hasNext };
  };
  const result = await runCommercialCycle(lab.port, lab.getCursor(), plan());
  assert.equal(result.metrics.conflictQueries, 1);
  assert.equal(lab.saved.get(1)?.row.open, false);
  assert.equal(lab.saved.get(1)?.valid, false);
  assert.equal(result.status, 'PARCIAL');
});
