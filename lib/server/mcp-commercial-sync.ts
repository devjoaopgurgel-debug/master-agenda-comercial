import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { database } from './db';
import {
  requireIsolatedMcpSimulation,
  subscriberCompany,
  subscriberIdFromDemand,
} from './mcp-subscriber-simulation';
import { SimulatedCommercialSource } from './mcp-commercial-simulation';
import { recordSimulatedOwnerObservation } from './simulated-commercial-history';
import {
  defaultSyncTiming,
  runCommercialCycle,
  syncLeaseMs,
  syncLimits,
  type CommercialCyclePort,
  type SyncCounts,
  type SyncCursor,
  type SyncTiming,
} from './mcp-commercial-cycle';
export { simulatedSyncIntervalMs } from './mcp-commercial-cycle';

type Run = SyncCursor & { id: string; expires_at: Date };

async function reserve(connectionId: string, leaseMs: number) {
  const db = await database();
  return db.transaction(async (tx) => {
    const {
      rows: [source],
    } = await tx.query(
      `SELECT id FROM master_internal.integration_connections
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
    } = await tx.query<SyncCursor>(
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
  subscriberId: number,
  started: Date,
) {
  const db = await database();
  return db.transaction(async (tx) => {
    // Match the history recorder's table/connection lock order. A failed
    // observation never erases a newer successful one.
    await tx.exec('LOCK TABLE public.profiles IN ROW EXCLUSIVE MODE');
    await tx.exec(
      'LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE',
    );
    const {
      rows: [run],
    } = await tx.query(
      `SELECT r.id FROM master_internal.commercial_sync_runs r
      JOIN master_internal.integration_connections c ON c.id=r.connection_id
      WHERE r.id=$1 AND c.id=$2 AND r.status='EXECUTANDO' AND r.expires_at>clock_timestamp()
      AND c.company_id='210917' AND c.authorization_mode='SOMENTE_LEITURA'
      AND c.enabled AND c.connection_status='OPERACIONAL' AND c.responsibility_scope_mode='SIMULACAO'
      AND c.source_approved_at IS NOT NULL AND c.source_approved_by IS NOT NULL
      AND r.started_at>=c.responsibility_scope_valid_from AND $3::timestamptz>=c.responsibility_scope_valid_from
      FOR SHARE OF r,c`,
      [runId, connectionId, started],
    );
    if (!run) return false;
    await tx.query(
      `UPDATE master_leads.commercial_leads SET information_status='DESATUALIZADA'
        WHERE connection_id=$1 AND external_contact_id=$2
        AND (last_observed_at IS NULL OR last_observed_at<$3) AND case_status='ABERTO'
        AND responsibility IN ('SUPERVISAO','VENDEDOR')`,
      [connectionId, String(subscriberId), started],
    );
    return true;
  });
}

async function persistRunProgress(
  connectionId: string,
  runId: string,
  cursor: SyncCursor,
  counts: SyncCounts,
  status?: 'CONCLUIDA' | 'PARCIAL' | 'FALHA',
) {
  const db = await database();
  // Checkpoints are durable between completed units. The final write also
  // succeeds only while this reservation is current. Never update a newer run.
  const { rows } = await db.query(
    `UPDATE master_internal.commercial_sync_runs r
    SET known_after=$3,manager_after=$4,discovery_pages=$5::jsonb,observations=$6,
      failures=$7,discarded=$8,pages=$9,status=coalesce($10::text,r.status),
      finished_at=CASE WHEN $10::text IS NULL THEN r.finished_at ELSE clock_timestamp() END
    WHERE r.id=$1 AND r.connection_id=$2 AND r.status='EXECUTANDO' AND r.expires_at>clock_timestamp()
      AND ($10::text IS NOT NULL OR EXISTS(
        SELECT 1 FROM master_internal.integration_connections c WHERE c.id=r.connection_id
          AND c.company_id='210917' AND c.authorization_mode='SOMENTE_LEITURA'
          AND c.enabled AND c.connection_status='OPERACIONAL' AND c.responsibility_scope_mode='SIMULACAO'
          AND c.source_approved_at IS NOT NULL AND c.source_approved_by IS NOT NULL
          AND r.started_at>=c.responsibility_scope_valid_from
      )) RETURNING r.id`,
    [
      runId,
      connectionId,
      cursor.known_after,
      cursor.manager_after,
      JSON.stringify(cursor.discovery_pages),
      counts.observations,
      counts.failures,
      counts.discarded,
      counts.pages,
      status ?? null,
    ],
  );
  return rows.length > 0;
}

// No scheduler, network transport or production endpoint calls this function.
// Every accepted observation is fenced by the database reservation.
export async function synchronizeSimulatedCommercialLeads(
  connectionId: string,
  source: SimulatedCommercialSource,
  options: {
    knownBatch?: number;
    discoveryPages?: number;
    timing?: Partial<SyncTiming>;
    confirmedNonCommercial?: ReadonlySet<number>;
  } = {},
) {
  requireIsolatedMcpSimulation();
  source.assertContext();
  if (!z.uuid().safeParse(connectionId).success)
    return { status: 'BLOQUEADA' } as const;
  const limits = syncLimits.parse({
    knownBatch: options.knownBatch,
    discoveryPages: options.discoveryPages,
    timing: { ...defaultSyncTiming, ...options.timing },
  });
  const reservation = await reserve(connectionId, syncLeaseMs(limits.timing));
  if (typeof reservation === 'string') return { status: reservation };
  const run = reservation;
  const db = await database();
  const port: CommercialCyclePort = {
    monotonicNow: () => performance.now(),
    observationTime: () => new Date(),
    async known(after, limit) {
      // A window rank gives both oldest-first and rotating UUID candidates in
      // one bounded projection. Positive discovery pages can refresh known
      // contacts outside this batch; absence is never interpreted as an exit.
      const { rows } = await db.query<{
        id: string;
        external_contact_id: string;
        fair_rank: number;
        urgent_rank: number;
        total: number;
      }>(
        `WITH ranked AS (
          SELECT id,external_contact_id,
            row_number() OVER(ORDER BY
              CASE WHEN $2::uuid IS NULL OR id>$2 THEN 0 ELSE 1 END,id)::int AS fair_rank,
            row_number() OVER(ORDER BY last_observed_at ASC NULLS FIRST,id)::int AS urgent_rank,
            count(*) OVER()::int AS total
          FROM master_leads.commercial_leads
          WHERE connection_id=$1 AND case_status='ABERTO' AND responsibility IN ('SUPERVISAO','VENDEDOR')
        ) SELECT * FROM ranked WHERE fair_rank<=$3 OR urgent_rank<=$3`,
        [connectionId, after, limit],
      );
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
    },
    async managers() {
      const { rows } = await db.query<{
        id: string;
        external_responsible_id: string;
      }>(
        `SELECT m.id,m.external_responsible_id FROM master_internal.integration_user_mappings m
        JOIN public.profiles p ON p.id=m.profile_id
        WHERE m.connection_id=$1 AND m.ended_at IS NULL AND m.suspended_at IS NULL
          AND m.exclusive_confirmed_at<=statement_timestamp()
          AND p.active AND p.status='ATIVO' AND p.role IN ('ADMIN','VENDEDOR')
        ORDER BY m.id LIMIT 201`,
        [connectionId],
      );
      return rows.map((row) => ({
        id: row.id,
        externalId: subscriberIdFromDemand(row.external_responsible_id),
      }));
    },
    detail: (id, timeout) => source.detail(id, timeout),
    search: (page, manager, timeout) => source.search(page, manager, timeout),
    observe: (row, observedAt) =>
      recordSimulatedOwnerObservation({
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
        confirmedOutside:
          row.responsibleId !== null &&
          !!options.confirmedNonCommercial?.has(row.responsibleId),
      }),
    unavailable: (subscriberId, at) =>
      markUnavailable(connectionId, run.id, subscriberId, at),
    checkpoint: (cursor, counts) =>
      persistRunProgress(connectionId, run.id, cursor, counts),
  };
  const outcome = await runCommercialCycle(
    port,
    run,
    limits,
    Math.max(
      0,
      new Date(run.expires_at).valueOf() -
        Date.now() -
        limits.timing.shutdownMs,
    ),
  );
  const finished = await persistRunProgress(
    connectionId,
    run.id,
    outcome.cursor,
    outcome.counts,
    outcome.status,
  );
  return {
    status: finished ? outcome.status : 'EXPIRADA',
    ...outcome.counts,
    metrics: outcome.metrics,
  };
}
