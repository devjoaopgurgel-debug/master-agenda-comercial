import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { database } from './db';
import {
  requireIsolatedMcpSimulation,
  subscriberCompany,
  subscriberIdFromDemand,
} from './mcp-subscriber-simulation';
import {
  SimulatedCommercialSource,
  type SubscriberObservation,
} from './mcp-commercial-simulation';
import { recordSimulatedOwnerObservation } from './simulated-commercial-history';

export const simulatedSyncIntervalMs = 60_000;
const leaseMs = 55_000;
type Cursor = {
  known_after: string | null;
  manager_after: string | null;
  discovery_pages: Record<string, number>;
};
type Run = Cursor & { id: string; expires_at: Date };
type Counters = {
  observations: number;
  failures: number;
  discarded: number;
  pages: number;
};
type Manager = { id: string; external_responsible_id: string };

async function reserve(connectionId: string) {
  const db = await database();
  return db.transaction(async (tx) => {
    const {
      rows: [source],
    } = await tx.query(
      `
      SELECT id FROM master_internal.integration_connections
      WHERE id=$1 AND company_id='210917' AND provider='BOTCONVERSA'
        AND authorization_mode='SOMENTE_LEITURA' AND enabled AND connection_status='OPERACIONAL'
        AND source_approved_at IS NOT NULL AND source_approved_by IS NOT NULL
        AND responsibility_scope_mode='SIMULACAO' FOR UPDATE`,
      [connectionId],
    );
    if (!source) return 'BLOQUEADA' as const;
    await tx.query(
      `UPDATE master_internal.commercial_sync_runs
      SET status='EXPIRADA',finished_at=clock_timestamp()
      WHERE connection_id=$1 AND status='EXECUTANDO' AND expires_at<=clock_timestamp()`,
      [connectionId],
    );
    if (
      (
        await tx.query(
          `SELECT id FROM master_internal.commercial_sync_runs
      WHERE connection_id=$1 AND status='EXECUTANDO'`,
          [connectionId],
        )
      ).rows.length
    )
      return 'OCUPADA' as const;
    const {
      rows: [prior],
    } = await tx.query<Cursor>(
      `SELECT known_after,manager_after,discovery_pages
      FROM master_internal.commercial_sync_runs WHERE connection_id=$1
      ORDER BY started_at DESC,id DESC LIMIT 1`,
      [connectionId],
    );
    const {
      rows: [run],
    } = await tx.query<Run>(
      `INSERT INTO master_internal.commercial_sync_runs
      (connection_id,expires_at,status,known_after,manager_after,discovery_pages)
      VALUES($1,clock_timestamp()+make_interval(secs=>$2),'EXECUTANDO',$3,$4,$5::jsonb)
      RETURNING id,expires_at,known_after,manager_after,discovery_pages`,
      [
        connectionId,
        leaseMs / 1000,
        prior?.known_after ?? null,
        prior?.manager_after ?? null,
        JSON.stringify(prior?.discovery_pages ?? {}),
      ],
    );
    return run;
  });
}

async function markUnavailable(
  connectionId: string,
  runId: string,
  leadId: string,
  started: Date,
) {
  const db = await database();
  await db.transaction(async (tx) => {
    const {
      rows: [run],
    } = await tx.query(
      `SELECT r.id FROM master_internal.commercial_sync_runs r
      JOIN master_internal.integration_connections c ON c.id=r.connection_id
      WHERE r.id=$1 AND c.id=$2 AND r.status='EXECUTANDO' AND r.expires_at>clock_timestamp()
      AND c.enabled AND c.connection_status='OPERACIONAL' AND c.responsibility_scope_mode='SIMULACAO'
      FOR SHARE OF r,c`,
      [runId, connectionId],
    );
    if (run)
      await tx.query(
        `UPDATE master_leads.commercial_leads
      SET information_status='DESATUALIZADA' WHERE connection_id=$1 AND id=$2
      AND last_observed_at<$3 AND case_status='ABERTO'
      AND responsibility IN ('SUPERVISAO','VENDEDOR')`,
        [connectionId, leadId, started],
      );
  });
}

const limits = z
  .object({
    knownBatch: z.number().int().min(1).max(100).default(60),
    discoveryPages: z.number().int().min(1).max(20).default(6),
  })
  .strict();

// No scheduler, network transport or production endpoint calls this function.
// Every accepted observation is fenced by the database reservation.
export async function synchronizeSimulatedCommercialLeads(
  connectionId: string,
  source: SimulatedCommercialSource,
  options: {
    knownBatch?: number;
    discoveryPages?: number;
    confirmedNonCommercial?: ReadonlySet<number>;
  } = {},
) {
  requireIsolatedMcpSimulation();
  source.assertContext();
  if (!z.uuid().safeParse(connectionId).success)
    return { status: 'BLOQUEADA' } as const;
  const budget = limits.parse({
    knownBatch: options.knownBatch,
    discoveryPages: options.discoveryPages,
  });
  const reservation = await reserve(connectionId);
  if (typeof reservation === 'string') return { status: reservation };
  const run: Run = reservation;
  const db = await database();
  const counts: Counters = {
    observations: 0,
    failures: 0,
    discarded: 0,
    pages: 0,
  };
  const deadline = new Date(run.expires_at).valueOf();
  const seen = new Map<number, number | null>();
  let status: 'CONCLUIDA' | 'PARCIAL' | 'FALHA' = 'CONCLUIDA';
  let terminated = false;
  const canContinue = () => !terminated && Date.now() < deadline - 500;
  async function observe(row: SubscriberObservation, observedAt: Date) {
    if (!canContinue()) return false;
    const outside =
      row.responsibleId !== null &&
      !!options.confirmedNonCommercial?.has(row.responsibleId);
    const result = await recordSimulatedOwnerObservation({
      id: randomUUID(),
      runId: run.id,
      connectionId,
      companyId: String(subscriberCompany),
      contactId: String(row.id),
      observedAt,
      externalResponsibleId:
        row.responsibleId === null ? null : String(row.responsibleId),
      caseStatus: row.open ? 'ABERTO' : 'ENCERRADO',
      displayName: row.displayName,
      confirmedOutside: outside,
    });
    if (result === 'NAO_ELEGIVEL') {
      terminated = true;
      counts.failures++;
      return false;
    }
    if (result === 'COMERCIAL_CONFIRMADA' || result === 'FORA_DA_FILA')
      counts.observations++;
    else counts.discarded++;
    return true;
  }
  try {
    // A keyset cursor revisits known open leads even without fresh messages.
    // Search absence is never treated as an exit.
    const { rows: known } = await db.query<{
      id: string;
      external_contact_id: string;
    }>(
      `
      SELECT id,external_contact_id FROM master_leads.commercial_leads
      WHERE connection_id=$1 AND case_status='ABERTO' AND responsibility IN ('SUPERVISAO','VENDEDOR')
        AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT $3`,
      [connectionId, run.known_after, budget.knownBatch + 1],
    );
    let processed = 0;
    for (const lead of known.slice(0, budget.knownBatch)) {
      if (!canContinue()) break;
      const id = subscriberIdFromDemand(lead.external_contact_id);
      const started = new Date();
      if (id === null) {
        counts.discarded++;
      } else {
        const row = await source.detail(id);
        // A failed direct read does not infer a transfer, close or refresh.
        seen.set(id, row?.responsibleId ?? null);
        if (!row) {
          counts.failures++;
          await markUnavailable(connectionId, run.id, lead.id, started);
        } else if (!(await observe(row, started))) break;
      }
      run.known_after = lead.id;
      processed++;
    }
    if (processed === known.length) run.known_after = null;
    else status = 'PARCIAL';

    const { rows: managers } = await db.query<Manager>(
      `
      SELECT m.id,m.external_responsible_id FROM master_internal.integration_user_mappings m
      JOIN public.profiles p ON p.id=m.profile_id
      WHERE m.connection_id=$1 AND m.ended_at IS NULL AND m.suspended_at IS NULL
        AND m.exclusive_confirmed_at<=statement_timestamp()
        AND p.active AND p.status='ATIVO' AND p.role IN ('ADMIN','VENDEDOR')
      ORDER BY m.id LIMIT 201`,
      [connectionId],
    );
    if (managers.length > 200) {
      counts.failures++;
      status = 'PARCIAL';
    } else {
      // Each mapping has its own page checkpoint and a round-robin cursor.
      // Failing pages are retried next run, without starving other managers.
      const cursors: Record<string, number> = {};
      for (const manager of managers) {
        const next = run.discovery_pages[manager.id];
        if (Number.isInteger(next) && next >= 1 && next <= 10000)
          cursors[manager.id] = next;
      }
      run.discovery_pages = cursors;
      const finished = new Set<string>();
      for (
        let pageCount = 0;
        pageCount < budget.discoveryPages &&
        canContinue() &&
        finished.size < managers.length;
        pageCount++
      ) {
        const candidates = managers.filter((m) => !finished.has(m.id));
        const manager =
          candidates.find(
            (m) => run.manager_after === null || m.id > run.manager_after,
          ) ?? candidates[0];
        run.manager_after = manager.id;
        const page = cursors[manager.id] ?? 1;
        const id = subscriberIdFromDemand(manager.external_responsible_id);
        if (id === null) {
          counts.failures++;
          finished.add(manager.id);
          continue;
        }
        const started = new Date();
        const result = await source.search(page, id);
        counts.pages++;
        if (!result) {
          counts.failures++;
          finished.add(manager.id);
          continue;
        }
        let pageComplete = true;
        for (const row of result.rows) {
          if (!canContinue()) {
            pageComplete = false;
            break;
          }
          if (seen.has(row.id)) {
            if (seen.get(row.id) === row.responsibleId) {
              counts.discarded++;
              continue;
            }
            // A change across pages is ambiguous: obtain an explicit fresh
            // point observation before persisting a new assignment.
            const recheckedAt = new Date();
            const latest = await source.detail(row.id);
            if (!latest) {
              counts.failures++;
              pageComplete = false;
              continue;
            }
            seen.set(row.id, latest.responsibleId);
            if (!(await observe(latest, recheckedAt))) {
              pageComplete = false;
              break;
            }
          } else {
            seen.set(row.id, row.responsibleId);
            if (!(await observe(row, started))) {
              pageComplete = false;
              break;
            }
          }
        }
        if (!pageComplete) {
          finished.add(manager.id);
          continue;
        }
        if (!result.hasNext) {
          delete cursors[manager.id];
          finished.add(manager.id);
        } else if (page === 10000) {
          counts.failures++;
          delete cursors[manager.id];
          finished.add(manager.id);
        } else cursors[manager.id] = page + 1;
      }
      if (finished.size < managers.length) status = 'PARCIAL';
    }
    if (counts.failures || terminated || !canContinue()) status = 'PARCIAL';
  } catch {
    // No response or exception content in the ledger.
    counts.failures++;
    status = 'FALHA';
  }
  const finished = await db.query(
    `UPDATE master_internal.commercial_sync_runs
    SET status=$2,finished_at=clock_timestamp(),known_after=$3,manager_after=$4,discovery_pages=$5::jsonb,
      observations=$6,failures=$7,discarded=$8,pages=$9
    WHERE id=$1 AND status='EXECUTANDO' AND expires_at>clock_timestamp() RETURNING id`,
    [
      run.id,
      status,
      run.known_after,
      run.manager_after,
      JSON.stringify(run.discovery_pages),
      counts.observations,
      counts.failures,
      counts.discarded,
      counts.pages,
    ],
  );
  return { status: finished.rows.length ? status : 'EXPIRADA', ...counts };
}
