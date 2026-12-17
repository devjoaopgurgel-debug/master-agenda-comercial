import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { LeadHistory } from '../commercial-leads';
import { database, type Db } from './db';
import {
  requireIsolatedMcpSimulation,
  simulateSubscriber,
  subscriberCompany,
  subscriberIdFromDemand,
  type SimulatedSubscriberFixtures,
} from './mcp-subscriber-simulation';

type CaseStatus = 'DESCONHECIDO' | 'ABERTO' | 'ENCERRADO';
type Responsibility =
  | 'AGUARDANDO_CONFIRMACAO'
  | 'SUPERVISAO'
  | 'VENDEDOR'
  | 'OUTRO_SETOR'
  | 'DESCONHECIDO';
type Assignment = {
  responsibility: Responsibility;
  responsible_user_id: string | null;
};
type Demand = Assignment & {
  id: string;
  connection_id: string;
  external_contact_id: string;
  case_status: CaseStatus;
  classification_version: number;
  last_observed_at: string | null;
  captured_at: Date;
  ambiguous: boolean;
};

async function linkedDemand(db: Db, id: string, lock = false) {
  const {
    rows: [demand],
  } = await db.query<Demand>(
    `SELECT l.id, l.connection_id, l.external_contact_id, l.case_status, l.responsibility,
      l.responsible_user_id, l.classification_version, l.last_observed_at::text,
      l.captured_at, EXISTS (
        SELECT 1 FROM master_leads.commercial_leads other
        WHERE other.connection_id = l.connection_id
          AND other.external_contact_id = l.external_contact_id AND other.id <> l.id
      ) AS ambiguous
      FROM master_leads.commercial_leads l
      JOIN master_internal.integration_connections c ON c.id = l.connection_id AND c.company_id = l.company_id
      WHERE l.id = $1 AND c.company_id = $2 AND c.provider = 'BOTCONVERSA'
        AND c.authorization_mode = 'SOMENTE_LEITURA' AND NOT c.enabled
        AND c.source_approved_at IS NOT NULL AND c.connection_status = 'AGUARDANDO_HOMOLOGACAO'` +
      (lock ? ' FOR UPDATE OF l FOR SHARE OF c' : ''),
    [id, String(subscriberCompany)],
  );
  return demand;
}

async function classify(
  db: Db,
  connection: string,
  owner: number | null,
  outsideSector: ReadonlySet<number>,
): Promise<Assignment> {
  if (owner !== null) {
    const {
      rows: [person],
    } = await db.query<{ id: string; role: 'ADMIN' | 'VENDEDOR' }>(
      `SELECT p.id, p.role FROM master_internal.integration_user_mappings m
       JOIN public.profiles p ON p.id = m.profile_id
       WHERE m.connection_id = $1 AND m.external_responsible_id = $2
         AND m.ended_at IS NULL AND m.linked_at <= statement_timestamp()
         AND p.active AND p.status = 'ATIVO'
         AND (p.role = 'VENDEDOR' OR (p.role = 'ADMIN' AND EXISTS (
           SELECT 1 FROM master_internal.special_access a
           WHERE a.profile_id = p.id AND a.access_kind = 'LEAD_SUPERVISOR' AND a.revoked_at IS NULL
         )))
       FOR SHARE OF m, p`,
      [connection, String(owner)],
    );
    if (person)
      return {
        responsibility: person.role === 'ADMIN' ? 'SUPERVISAO' : 'VENDEDOR',
        responsible_user_id: person.id,
      };
  }
  return {
    responsibility:
      owner !== null && outsideSector.has(owner)
        ? 'OUTRO_SETOR'
        : 'DESCONHECIDO',
    responsible_user_id: null,
  };
}

function assignmentEvent(
  before: Demand,
  after: Assignment,
): LeadHistory['event_type'] | null {
  if (
    before.responsibility === after.responsibility &&
    before.responsible_user_id === after.responsible_user_id
  )
    return null;
  switch (after.responsibility) {
    case 'SUPERVISAO':
      return before.responsibility === 'VENDEDOR'
        ? 'RETORNO_SUPERVISAO'
        : 'ATRIBUICAO_CONFIRMADA';
    case 'VENDEDOR':
      return before.responsibility === 'VENDEDOR'
        ? 'REDISTRIBUIDO'
        : 'DISTRIBUIDO';
    case 'OUTRO_SETOR':
      return 'ENCAMINHADO_OUTRO_SETOR';
    case 'DESCONHECIDO':
      return 'RESPONSAVEL_DESCONHECIDO';
    default:
      return null;
  }
}

const uuid = z.uuid();

export async function reconcileSimulatedLead(
  leadId: string,
  fixtures: SimulatedSubscriberFixtures,
  {
    now = () => new Date(),
    outsideSector = new Set<number>(),
  }: { now?: () => Date; outsideSector?: ReadonlySet<number> } = {},
) {
  requireIsolatedMcpSimulation();
  if (!uuid.safeParse(leadId).success) return 'NAO_ELEGIVEL';
  const db = await database();
  const before = await linkedDemand(db, leadId);
  if (!before) return 'NAO_ELEGIVEL';
  if (before.ambiguous) return 'MULTIPLAS_DEMANDAS';
  const subscriber = subscriberIdFromDemand(before.external_contact_id);
  if (subscriber === null) return 'NAO_ELEGIVEL';
  const started = new Date(now());
  if (
    !Number.isFinite(started.valueOf()) ||
    started < before.captured_at ||
    (before.last_observed_at && started <= new Date(before.last_observed_at))
  )
    return 'DESATUALIZADA';
  const observation = await simulateSubscriber(
    'get_subscriber',
    subscriber,
    fixtures,
  );
  const detected = new Date(now());
  if (!Number.isFinite(detected.valueOf()) || detected < started)
    return 'DESATUALIZADA';

  return db.transaction(async (tx) => {
    // The local rehearsal serializes lead writes so a sibling cannot appear after rechecking ambiguity.
    await tx.exec(
      'LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE',
    );
    const current = await linkedDemand(tx, leadId, true);
    if (
      !current ||
      current.connection_id !== before.connection_id ||
      current.external_contact_id !== before.external_contact_id
    )
      return 'NAO_ELEGIVEL';
    if (current.ambiguous) return 'MULTIPLAS_DEMANDAS';
    if (
      current.classification_version !== before.classification_version ||
      current.last_observed_at !== before.last_observed_at ||
      started < current.captured_at
    )
      return 'DESATUALIZADA';

    if (observation.kind !== 'OBSERVADO') {
      if (current.last_observed_at !== null)
        await tx.query(
          "UPDATE master_leads.commercial_leads SET information_status = 'DESATUALIZADA' WHERE id = $1",
          [leadId],
        );
      return observation.kind;
    }

    const snapshot = observation.snapshot;
    const next = await classify(
      tx,
      current.connection_id,
      snapshot.assigned_to?.id ?? null,
      outsideSector,
    );
    const caseStatus = snapshot.is_case_opened ? 'ABERTO' : 'ENCERRADO';
    const statusEvent =
      current.case_status === caseStatus
        ? null
        : caseStatus === 'ENCERRADO'
          ? 'ENCERRADO'
          : current.case_status === 'ENCERRADO'
            ? 'REABERTO'
            : null;
    await tx.query(
      `UPDATE master_leads.commercial_leads
       SET case_status = $2, responsibility = $3, responsible_user_id = $4,
           information_status = 'CONFIRMADA', last_observed_at = $5 WHERE id = $1`,
      [
        leadId,
        caseStatus,
        next.responsibility,
        next.responsible_user_id,
        detected,
      ],
    );
    for (const event of [assignmentEvent(current, next), statusEvent]) {
      if (event === null) continue;
      await tx.query(
        `INSERT INTO master_leads.lead_events
         (lead_id, source, event_key, event_type, observed_at, previous_responsible_id, next_responsible_id)
         VALUES ($1, 'OBSERVACAO', $2, $3, $4, $5, $6)`,
        [
          leadId,
          randomUUID(),
          event,
          detected,
          current.responsible_user_id,
          next.responsible_user_id,
        ],
      );
    }
    return 'OBSERVADO';
  });
}
