import { z } from 'zod';
import { database, type Db } from './db';
import {
  requireIsolatedMcpSimulation,
  subscriberIdFromDemand,
} from './mcp-subscriber-simulation';

const snapshotSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(160).nullable(),
  segment: z
    .enum(['FORMATURA', 'CASAMENTO', 'BATIZADO', 'CORPORATIVO', 'ANIVERSARIO'])
    .nullable(),
  services: z
    .array(z.enum(['BUFFET', 'LOCACAO', 'FOTOGRAFIA', 'OUTRO']))
    .max(4),
  eventDate: z.iso.date().nullable(),
});
const observationSchema = z.strictObject({
  id: z.uuid(),
  leadId: z.uuid(),
  companyId: z.literal('210917'),
  contactId: z.string().min(1).max(128),
  observedAt: z.date(),
  // Independent, synthetic sector evidence. The real subscriber schema does
  // not currently supply this proof; no production adapter is implemented.
  scope: z.enum(['COMERCIAL', 'OUTRO_SETOR', 'DESCONHECIDO']),
  caseStatus: z.enum(['ABERTO', 'ENCERRADO']),
  externalResponsibleId: z.string().min(1).max(128).nullable(),
  snapshot: snapshotSchema.nullable(),
});
type Snapshot = z.infer<typeof snapshotSchema>;
type Party = { id: string; name: string; kind: 'SUPERVISAO' | 'VENDEDOR' };
type CurrentLead = {
  id: string;
  connection_id: string;
  company_id: string;
  external_contact_id: string;
  captured_at: Date;
  display_name: string | null;
  segment: Snapshot['segment'];
  services: Snapshot['services'];
  event_date: string | null;
  last_observed_at: Date | null;
  commercial_scope_confirmed_at: Date | null;
  commercial_scope_mapping_id: string | null;
  case_status: string;
  responsibility: string;
  responsible_user_id: string | null;
  information_status: string;
};

// This function is a local rehearsal of the persistence contract only. It
// derives the event from an accepted transition and never imports old events.
export async function recordSimulatedCommercialObservation(value: unknown) {
  requireIsolatedMcpSimulation();
  const o = observationSchema.parse(value);
  const db = await database();
  return db.transaction(async (tx) => {
    await lockCommercialObservation(tx);
    return applyObservation(tx, o);
  });
}

async function lockCommercialObservation(tx: Db) {
  await tx.exec('LOCK TABLE public.profiles IN ROW EXCLUSIVE MODE');
  await tx.exec(
    'LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE',
  );
}

async function applyObservation(
  tx: Db,
  o: z.infer<typeof observationSchema>,
  exclusive?: { mappingId?: string; validFrom: Date },
) {
  const {
    rows: [lead],
  } = await tx.query<CurrentLead>(
    `SELECT l.*,l.event_date::text AS event_date FROM master_leads.commercial_leads l
       JOIN master_internal.integration_connections c ON c.id=l.connection_id AND c.company_id=l.company_id
       WHERE l.id=$1 AND c.company_id=$2 AND l.external_contact_id=$3
         AND c.provider='BOTCONVERSA' AND c.authorization_mode='SOMENTE_LEITURA'
         AND c.enabled AND c.connection_status='OPERACIONAL'
         AND c.source_approved_at IS NOT NULL AND c.source_approved_by IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM master_leads.commercial_leads other
           WHERE other.connection_id=l.connection_id AND other.external_contact_id=l.external_contact_id
             AND other.id<>l.id)
       FOR UPDATE OF l FOR SHARE OF c`,
    [o.leadId, o.companyId, o.contactId],
  );
  if (!lead) return 'NAO_ELEGIVEL';
  const {
    rows: [duplicate],
  } = await tx.query(
    `SELECT id FROM master_leads.lead_events
       WHERE lead_id=$1 AND event_key LIKE $2`,
    [lead.id, o.id + ':%'],
  );
  if (duplicate) return 'REPETIDA';
  const recorded = new Date();
  if (
    o.observedAt > recorded ||
    o.observedAt.valueOf() < recorded.valueOf() - 300_000 ||
    o.observedAt < new Date(lead.captured_at) ||
    (lead.last_observed_at && o.observedAt <= new Date(lead.last_observed_at))
  )
    return 'DESATUALIZADA';
  const { rows: parties } = await tx.query<
    Party & {
      external_responsible_id: string;
      linked_at: Date;
      mapping_id: string;
      exclusive_confirmed_at: Date | null;
    }
  >(
    `SELECT p.id,p.name,m.external_responsible_id,m.linked_at,m.id AS mapping_id,m.exclusive_confirmed_at,
         CASE WHEN p.role='VENDEDOR' THEN 'VENDEDOR' ELSE 'SUPERVISAO' END AS kind
       FROM master_internal.integration_user_mappings m
       JOIN public.profiles p ON p.id=m.profile_id
       WHERE m.connection_id=$1 AND m.ended_at IS NULL AND m.suspended_at IS NULL AND m.linked_at<=$2
         AND p.active AND p.status='ATIVO' AND p.role IN ('ADMIN','VENDEDOR')
         AND (m.external_responsible_id=$3 OR p.id=$4)
       FOR SHARE OF m,p`,
    [
      lead.connection_id,
      o.observedAt,
      o.externalResponsibleId,
      lead.responsible_user_id,
    ],
  );
  const mapped = parties.find(
    (p) => p.external_responsible_id === o.externalResponsibleId,
  );
  const previous = parties.find((p) => p.id === lead.responsible_user_id);
  const exclusiveMappingId = exclusive?.mappingId;
  const previousVerified =
    lead.case_status === 'ABERTO' &&
    lead.information_status === 'CONFIRMADA' &&
    lead.last_observed_at &&
    lead.commercial_scope_confirmed_at &&
    new Date(lead.last_observed_at).valueOf() ===
      new Date(lead.commercial_scope_confirmed_at).valueOf() &&
    previous &&
    new Date(previous.linked_at) <= new Date(lead.last_observed_at) &&
    (!exclusive ||
      new Date(lead.last_observed_at) >= new Date(exclusive.validFrom)) &&
    (!lead.commercial_scope_mapping_id ||
      (previous.mapping_id === lead.commercial_scope_mapping_id &&
        previous.exclusive_confirmed_at &&
        new Date(previous.exclusive_confirmed_at) <=
          new Date(lead.last_observed_at)));
  const previousScope =
    previousVerified &&
    new Date(lead.last_observed_at!).valueOf() >=
      o.observedAt.valueOf() - 300_000;
  const {
    rows: [lastHistory],
  } = await tx.query<{
    display_name: string | null;
    segment: Snapshot['segment'];
    services: Snapshot['services'];
    event_date: string | null;
    event_type: string;
    observed_at: Date;
  }>(
    `SELECT display_name,segment,services,event_date::text,event_type,observed_at
        FROM master_leads.verified_commercial_history WHERE lead_id=$1
        ORDER BY observed_at DESC,id DESC LIMIT 1`,
    [lead.id],
  );

  const current =
    o.scope === 'COMERCIAL' && o.caseStatus === 'ABERTO' && o.snapshot
      ? mapped &&
        (!exclusiveMappingId || mapped.mapping_id === exclusiveMappingId)
        ? mapped
        : undefined
      : undefined;
  if (exclusive && o.snapshot) {
    // The source supplies no verified segment/service/date. Preserve a
    // currently proven snapshot, or restore the last immutable commercial
    // snapshot after expiry, suspension, closure or non-commercial reentry.
    // Never restore mutable fields of an unverified lead.
    const trusted = previousVerified ? lead : lastHistory;
    o = {
      ...o,
      snapshot: {
        ...o.snapshot,
        displayName: o.snapshot.displayName ?? trusted?.display_name ?? null,
        segment: trusted?.segment ?? null,
        services: trusted?.services ?? [],
        eventDate: trusted?.event_date ?? null,
      },
    };
  }
  const responsibility =
    current?.kind ??
    (o.scope === 'OUTRO_SETOR' ? 'OUTRO_SETOR' : 'DESCONHECIDO');
  await tx.query(
    `UPDATE master_leads.commercial_leads SET case_status=$2,responsibility=$3,
        responsible_user_id=$4,information_status='CONFIRMADA',last_observed_at=$5,
        display_name=CASE WHEN $6 THEN $7 ELSE display_name END,
        segment=CASE WHEN $6 THEN $8 ELSE segment END,
        services=CASE WHEN $6 THEN $9 ELSE services END,
        event_date=CASE WHEN $6 THEN $10 ELSE event_date END WHERE id=$1`,
    [
      lead.id,
      o.caseStatus,
      responsibility,
      current?.id ?? null,
      o.observedAt,
      !!current,
      o.snapshot?.displayName ?? null,
      o.snapshot?.segment ?? null,
      o.snapshot?.services ?? [],
      o.snapshot?.eventDate ?? null,
    ],
  );
  if (current)
    await tx.query(
      'UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=last_observed_at,commercial_scope_mapping_id=$2 WHERE id=$1',
      [lead.id, exclusiveMappingId ?? null],
    );

  async function append(
    type: string,
    snapshot: Snapshot,
    before?: Party,
    after?: Party,
  ) {
    const source = type === 'CAPTADO' ? 'CAPTACAO' : 'OBSERVACAO';
    const {
      rows: [event],
    } = await tx.query<{ id: string }>(
      `INSERT INTO master_leads.lead_events
          (lead_id,source,event_key,event_type,observed_at,previous_responsible_id,next_responsible_id)
         VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [
        lead.id,
        source,
        o.id + ':' + type,
        type,
        o.observedAt,
        before?.id ?? null,
        after?.id ?? null,
      ],
    );
    await tx.query(
      `INSERT INTO master_leads.verified_commercial_history
          (lead_id,source_event_id,connection_id,company_id,display_name,segment,services,event_date,
           source,event_type,observed_at,previous_responsible_id,next_responsible_id,scope_verified_at,
           recorded_at,scope_mapping_id,previous_name,next_name,previous_kind,next_kind)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [
        lead.id,
        event.id,
        lead.connection_id,
        lead.company_id,
        snapshot.displayName,
        snapshot.segment,
        snapshot.services,
        snapshot.eventDate,
        source,
        type,
        o.observedAt,
        before?.id ?? null,
        after?.id ?? null,
        current ? o.observedAt : lead.commercial_scope_confirmed_at,
        recorded,
        current
          ? (exclusiveMappingId ?? null)
          : lead.commercial_scope_mapping_id,
        before?.name ?? null,
        after?.name ?? null,
        before?.kind ?? null,
        after?.kind ?? null,
      ],
    );
  }
  if (current && o.snapshot) {
    if (!lastHistory) await append('CAPTADO', o.snapshot);
    if (
      lead.case_status === 'ENCERRADO' &&
      lastHistory?.event_type === 'ENCERRADO'
    )
      await append('REABERTO', o.snapshot, undefined, current);
    if (!previousScope || previous.id !== current.id) {
      const type = !previousScope
        ? 'ATRIBUICAO_CONFIRMADA'
        : current.kind === 'VENDEDOR'
          ? previous.kind === 'VENDEDOR'
            ? 'REDISTRIBUIDO'
            : 'DISTRIBUIDO'
          : previous.kind === 'VENDEDOR'
            ? 'RETORNO_SUPERVISAO'
            : 'ATRIBUICAO_CONFIRMADA';
      await append(
        type,
        o.snapshot,
        previousScope ? previous : undefined,
        current,
      );
    }
  } else if (
    previousScope &&
    lastHistory &&
    (o.scope === 'OUTRO_SETOR' ||
      (o.scope === 'COMERCIAL' && o.caseStatus === 'ENCERRADO'))
  ) {
    // Only the previous, still-confirmed commercial state is used for an
    // exit. No fields from the outside/closed observation are persisted.
    const snapshot = exclusive ? lead : lastHistory;
    await append(
      o.scope === 'OUTRO_SETOR' ? 'ENCAMINHADO_OUTRO_SETOR' : 'ENCERRADO',
      {
        displayName: snapshot.display_name,
        segment: snapshot.segment,
        services: snapshot.services,
        eventDate: snapshot.event_date,
      },
      previous,
    );
  }
  return current ? 'COMERCIAL_CONFIRMADA' : 'FORA_DA_FILA';
}

const ownerObservation = z.strictObject({
  id: z.uuid(),
  runId: z.uuid(),
  connectionId: z.uuid(),
  companyId: z.literal('210917'),
  contactId: z
    .string()
    .refine((value) => subscriberIdFromDemand(value) !== null),
  observedAt: z.date(),
  externalResponsibleId: z
    .string()
    .refine((value) => subscriberIdFromDemand(value) !== null)
    .nullable(),
  caseStatus: z.enum(['ABERTO', 'ENCERRADO']),
  displayName: snapshotSchema.shape.displayName,
  confirmedOutside: z.boolean(),
});

// Validate the lease and the explicit strategy state inside each write
// transaction. The caller cannot supply a commercial sector proof.
export async function recordSimulatedOwnerObservation(value: unknown) {
  requireIsolatedMcpSimulation();
  const o = ownerObservation.parse(value);
  const db = await database();
  return db.transaction(async (tx) => {
    await lockCommercialObservation(tx);
    const {
      rows: [source],
    } = await tx.query<{ id: string; responsibility_scope_valid_from: Date }>(
      `
      SELECT c.id,c.responsibility_scope_valid_from FROM master_internal.integration_connections c
      JOIN master_internal.commercial_sync_runs r ON r.connection_id=c.id
      WHERE c.id=$1 AND c.company_id=$2 AND c.provider='BOTCONVERSA'
        AND c.authorization_mode='SOMENTE_LEITURA' AND c.enabled
        AND c.connection_status='OPERACIONAL' AND c.source_approved_at IS NOT NULL
        AND c.source_approved_by IS NOT NULL AND c.responsibility_scope_mode='SIMULACAO'
        AND r.id=$3 AND r.status='EXECUTANDO' AND r.expires_at>clock_timestamp()
        AND r.started_at>=c.responsibility_scope_valid_from AND $4::timestamptz>=c.responsibility_scope_valid_from
      FOR SHARE OF c,r`,
      [o.connectionId, o.companyId, o.runId, o.observedAt],
    );
    if (!source) return 'NAO_ELEGIVEL';
    const now = new Date();
    if (o.observedAt > now || now.valueOf() - o.observedAt.valueOf() > 300_000)
      return 'DESATUALIZADA';

    const {
      rows: [mapping],
    } = await tx.query<{ id: string; eligible: boolean }>(
      `
      SELECT m.id,
        m.ended_at IS NULL AND m.suspended_at IS NULL
        AND m.linked_at<=$3 AND m.exclusive_confirmed_at<=$3
        AND p.active AND p.status='ATIVO'
        AND p.role IN ('ADMIN','VENDEDOR') AS eligible
      FROM master_internal.integration_user_mappings m
      JOIN public.profiles p ON p.id=m.profile_id
      WHERE m.connection_id=$1 AND m.external_responsible_id=$2 AND m.ended_at IS NULL
      FOR SHARE OF m,p`,
      [source.id, o.externalResponsibleId, o.observedAt],
    );
    const mappingId =
      mapping?.eligible && !o.confirmedOutside ? mapping.id : undefined;
    const scope = mappingId
      ? 'COMERCIAL'
      : o.confirmedOutside && !mapping && o.externalResponsibleId !== null
        ? 'OUTRO_SETOR'
        : 'DESCONHECIDO';
    const { rows: existing } = await tx.query<{
      id: string;
      segment: Snapshot['segment'];
      services: Snapshot['services'];
      event_date: string | null;
      commercial_scope_confirmed_at: Date | null;
      case_status: string;
    }>(
      `SELECT id,segment,services,event_date::text,commercial_scope_confirmed_at,case_status
      FROM master_leads.commercial_leads WHERE connection_id=$1 AND external_contact_id=$2
      FOR UPDATE`,
      [source.id, o.contactId],
    );
    if (existing.length > 1) {
      // A subscriber observation cannot select a particular opportunity.
      // Hide ambiguous active demands without rewriting identity, the
      // assignment, the last observation or the verified history.
      await tx.query(
        `UPDATE master_leads.commercial_leads SET information_status='DESATUALIZADA'
        WHERE connection_id=$1 AND external_contact_id=$2
          AND case_status='ABERTO' AND responsibility IN ('SUPERVISAO','VENDEDOR')
          AND (last_observed_at IS NULL OR last_observed_at<=$3)`,
        [source.id, o.contactId, o.observedAt],
      );
      return 'MULTIPLAS_DEMANDAS';
    }
    const existingLead = existing[0];
    if (!existingLead && (!mappingId || o.caseStatus !== 'ABERTO'))
      return 'FORA_DA_FILA';
    const leadId =
      existingLead?.id ??
      (
        await tx.query<{ id: string }>(
          `
      INSERT INTO master_leads.commercial_leads
        (connection_id,company_id,demand_key,external_contact_id,captured_at)
      VALUES($1,$2,$3,$4,$5) RETURNING id`,
          [
            source.id,
            o.companyId,
            'mcp-subscriber:' + o.contactId,
            o.contactId,
            o.observedAt,
          ],
        )
      ).rows[0].id;
    return applyObservation(
      tx,
      {
        id: o.id,
        leadId,
        companyId: o.companyId,
        contactId: o.contactId,
        observedAt: o.observedAt,
        scope,
        caseStatus: o.caseStatus,
        externalResponsibleId: o.externalResponsibleId,
        snapshot:
          mappingId && o.caseStatus === 'ABERTO'
            ? {
                displayName: o.displayName,
                segment: null,
                services: [],
                eventDate: null,
              }
            : null,
      },
      { mappingId, validFrom: source.responsibility_scope_valid_from },
    );
  });
}
