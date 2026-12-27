import { z } from 'zod';
import { addDays, type Profile } from '../domain';
import {
  leadPeriods,
  leadSegments,
  leadServices,
  leadStates,
  type LeadAction,
  type LeadDetail,
  type LeadEntry,
  type LeadHistory,
  type LeadHistoricalDetail,
  type LeadOverview,
  type LeadPerson,
  type LeadTab,
  type LeadView,
} from '../commercial-leads';
import { HttpError } from './security';
import { withSpecialCapability } from './special-access';

const pageSize = 15;
const maxPage = 2000;
const fortalezaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Fortaleza',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const pageSchema = z
  .string()
  .regex(/^[1-9]\d{0,3}$/)
  .transform(Number)
  .pipe(z.number().max(maxPage));
const changeSchema = z
  .object({
    version: z.number().int().min(0).max(2147483647),
    requestId: z.uuid(),
  })
  .strict();

function filters(input: URLSearchParams, tab: LeadTab, today: string) {
  const allOpen = tab === 'abertos';
  const currentOnly = allOpen || tab === 'pendencias' || tab === 'atendimento-proprio';
  const schema = z
    .object({
      period: z.enum(Object.keys(leadPeriods)).optional(),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      seller: z.uuid().optional(),
      responsible: z.uuid().optional(),
      segment: z.enum(Object.keys(leadSegments)).optional(),
      service: z.enum(Object.keys(leadServices)).optional(),
      state: z.enum(Object.keys(leadStates)).optional(),
      q: z.string().trim().min(2).max(100).optional(),
      page: pageSchema.optional(),
    })
    .strict();
  for (const key of input.keys()) {
    if (input.getAll(key).length !== 1)
      throw new HttpError(400, 'Filtro duplicado.');
  }
  const result = schema.safeParse(Object.fromEntries(input));
  if (!result.success)
    throw new HttpError(400, 'Confira os filtros informados.');
  const value = result.data;
  if (
    (currentOnly &&
      (value.period ||
        value.from ||
        value.to ||
        value.seller ||
        value.state)) ||
    (tab === 'visao-geral' && value.page) ||
    (!allOpen && value.responsible)
  )
    throw new HttpError(400, 'Filtro indisponível nesta seção.');
  const first = today.slice(0, 7) + '-01';
  let from = addDays(today, -29);
  let to = today;
  switch (value.period) {
    case 'hoje':
      from = today;
      break;
    case '7-dias':
      from = addDays(today, -6);
      break;
    case 'mes':
      from = first;
      break;
    case 'mes-anterior':
      to = addDays(first, -1);
      from = to.slice(0, 7) + '-01';
      break;
    case 'personalizado':
      if (
        !value.from ||
        !value.to ||
        value.from > value.to ||
        value.to > today ||
        value.from < addDays(value.to, -365)
      )
        throw new HttpError(
          400,
          'Informe um período de até 366 dias, com término até hoje.',
        );
      from = value.from;
      to = value.to;
      break;
  }
  if (value.period !== 'personalizado' && (value.from || value.to))
    throw new HttpError(
      400,
      'Selecione o período personalizado para usar datas.',
    );
  return { ...value, from, to, page: value.page ?? 1 };
}

function page<T>(rows: T[], index: number) {
  return {
    rows: rows.slice(0, pageSize),
    page: index,
    hasNext: rows.length > pageSize && index < maxPage,
  };
}

function localPreview() {
  const env = process.env;
  return (
    env.LEADS_LOCAL_PREVIEW === '1' &&
    !env.DATABASE_URL &&
    !!env.PGLITE_PATH &&
    !env.VERCEL &&
    !env.NETLIFY &&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(env.APP_URL ?? '')
  );
}

// Periods use the local date convention, with an exclusive upper bound.
// These parameters are also used by the snapshot queries, which intentionally ignore the date range.
const base = `WITH f AS (
  SELECT $1::date::timestamp AT TIME ZONE 'America/Fortaleza' AS from_at,
    $2::date::timestamp AT TIME ZONE 'America/Fortaleza' AS to_at,
    $3::text AS segment, $4::text AS service, $5::text AS state, $6::text AS q,
    $7::uuid AS seller
), eligible AS (
  SELECT w.* FROM master_leads.active_commercial_workspace w CROSS JOIN f
  WHERE (f.segment IS NULL OR coalesce(w.segment,'SEM_SEGMENTO') = f.segment)
    AND (f.service IS NULL OR f.service = ANY(w.services))
    AND (f.state IS NULL OR w.state = f.state)
    AND (f.q IS NULL OR strpos(lower(coalesce(w.display_name,'')),lower(f.q)) > 0
      OR strpos(w.id::text,lower(f.q)) = 1)
), timeline AS (
  SELECT e.*, coalesce(e.segment,'SEM_SEGMENTO') AS commercial_segment
  FROM master_leads.commercial_history_workspace e CROSS JOIN f
  WHERE e.event_at <= statement_timestamp() AND e.scope_verified_at <= statement_timestamp()
    AND (f.segment IS NULL OR coalesce(e.segment,'SEM_SEGMENTO') = f.segment)
    AND (f.service IS NULL OR f.service = ANY(e.services))
    AND (f.q IS NULL OR strpos(lower(coalesce(e.display_name,'')),lower(f.q)) > 0
      OR strpos(e.lead_id::text,lower(f.q)) = 1)
    AND (f.state IS NULL OR EXISTS (
      SELECT 1 FROM eligible w WHERE w.id=e.lead_id
    ))
), operational_timeline AS (
  SELECT e.id,e.lead_id,e.source,e.event_type,e.event_at,e.confirmed,
    e.previous_id,e.next_id,e.previous_kind,e.next_kind
  FROM master_leads.commercial_history_workspace e JOIN eligible w ON w.id=e.lead_id
  WHERE e.event_at<=statement_timestamp() AND e.scope_verified_at<=statement_timestamp()
), period_events AS (
  SELECT e.* FROM timeline e CROSS JOIN f WHERE e.event_at >= f.from_at AND e.event_at < f.to_at
), commercial_events AS (
  SELECT e.* FROM timeline e WHERE e.event_type IN ('DISTRIBUIDO','REDISTRIBUIDO')
    AND e.next_kind = 'VENDEDOR'
    AND e.previous_id IS DISTINCT FROM e.next_id
    AND (e.event_type <> 'REDISTRIBUIDO' OR e.previous_kind = 'VENDEDOR')
), period_dispatch AS (
  SELECT e.* FROM commercial_events e CROSS JOIN f
  WHERE e.confirmed AND e.event_at >= f.from_at AND e.event_at < f.to_at
    AND (f.seller IS NULL OR e.next_id = f.seller)
), period_returns AS (
  SELECT e.* FROM period_events e CROSS JOIN f
  WHERE e.confirmed AND e.event_type = 'RETORNO_SUPERVISAO'
    AND e.previous_kind = 'VENDEDOR' AND e.next_kind = 'SUPERVISAO'
    AND (f.seller IS NULL OR e.previous_id = f.seller)
)`;

const latestQueue = `LEFT JOIN LATERAL (
  SELECT e.event_at AS queue_at,
    CASE WHEN e.source = 'CLASSIFICACAO_LOCAL' THEN 'LOCAL'
         WHEN e.confirmed THEN 'CONFIRMADO' ELSE 'DETECTADO' END AS queue_basis
  FROM operational_timeline e
  WHERE e.lead_id = w.id AND e.next_id = w.responsible_id AND e.next_kind = 'SUPERVISAO'
    AND e.event_type IN ('ATRIBUICAO_CONFIRMADA','RETORNO_SUPERVISAO','RETORNO_PENDENCIA','REABERTO')
    AND (e.event_type <> 'ATRIBUICAO_CONFIRMADA' OR e.previous_id IS DISTINCT FROM e.next_id)
    AND NOT EXISTS (SELECT 1 FROM operational_timeline later WHERE later.lead_id=w.id AND later.event_at > e.event_at
      AND later.event_type IN ('DISTRIBUIDO','REDISTRIBUIDO','ENCAMINHADO_OUTRO_SETOR',
       'RESPONSAVEL_DESCONHECIDO','ENCERRADO'))
  ORDER BY e.event_at DESC, e.id DESC LIMIT 1
) q ON w.state IN ('PENDENCIA','ATENDIMENTO_PROPRIO')`;

const entryColumns = `w.id, w.display_name, w.segment, w.services, w.event_date::text, w.captured_at,
  w.last_observed_at, w.responsible_name, w.state,
  CASE WHEN w.information_status='CONFIRMADA' AND
    w.last_observed_at < statement_timestamp() - interval '5 minutes'
    THEN 'DESATUALIZADA' ELSE w.information_status END AS information_status,
  w.classification_version,
  q.queue_at, q.queue_basis,
  CASE WHEN w.state='PENDENCIA' THEN floor(extract(epoch FROM (statement_timestamp()-q.queue_at))/60)::int END AS wait_minutes,
  (SELECT max(event_at) FROM operational_timeline e WHERE e.lead_id=w.id AND e.event_type='ATENDIMENTO_PROPRIO'
     AND w.state='ATENDIMENTO_PROPRIO') AS assumed_at,
  (SELECT next_name FROM commercial_events e WHERE e.lead_id=w.id AND e.confirmed
     ORDER BY event_at,id LIMIT 1) AS first_seller,
  recent.event_at AS distribution_at, recent.confirmed AS distribution_confirmed,
  recent.next_name AS distribution_seller,
  (SELECT count(*)::int FROM commercial_events e WHERE e.lead_id=w.id AND e.confirmed) AS confirmed_changes,
  CASE WHEN w.responsible_id=public.master_user() AND w.state IN ('PENDENCIA','ATENDIMENTO_PROPRIO')
    THEN CASE WHEN w.state='PENDENCIA' THEN 'assumir' ELSE 'retornar' END END AS action,
  coalesce(w.information_status <> 'CONFIRMADA'
    OR w.last_observed_at NOT BETWEEN statement_timestamp()-interval '5 minutes' AND statement_timestamp(),true)
    AS operation_blocked`;

const eventColumns = `id, lead_id, display_name, event_type, source, event_at, occurred_at, observed_at,
  previous_name, next_name, actor_name`;

const overviewQuery =
  base +
  `,
received AS (
  SELECT DISTINCT ON (e.lead_id)
    e.lead_id AS id, e.event_at AS captured_at
  FROM period_events e CROSS JOIN f
  WHERE e.event_type='CAPTADO' AND e.source='CAPTACAO'
    AND (f.seller IS NULL OR EXISTS (
      SELECT 1 FROM period_dispatch d WHERE d.lead_id=e.lead_id
    ))
  ORDER BY e.lead_id,e.event_at,e.id
), first_dispatch AS (
  SELECT DISTINCT ON (lead_id) * FROM commercial_events WHERE confirmed ORDER BY lead_id, event_at, id
), first_delays AS (
  SELECT extract(epoch FROM (e.event_at - entry.event_at))/60 AS minutes
  FROM first_dispatch e
  JOIN period_dispatch d ON d.id=e.id
  JOIN LATERAL (
    SELECT h.event_at FROM timeline h WHERE h.lead_id=e.lead_id AND h.confirmed
      AND h.event_at <= e.event_at AND h.next_kind='SUPERVISAO'
      AND h.event_type IN ('ATRIBUICAO_CONFIRMADA','RETORNO_SUPERVISAO','REABERTO')
      AND (h.event_type <> 'ATRIBUICAO_CONFIRMADA' OR h.previous_id IS DISTINCT FROM h.next_id)
      AND NOT EXISTS (SELECT 1 FROM timeline x WHERE x.lead_id=e.lead_id AND x.confirmed
        AND x.event_at>h.event_at AND x.event_at<e.event_at
        AND x.event_type IN ('ENCERRADO','ENCAMINHADO_OUTRO_SETOR','RESPONSAVEL_DESCONHECIDO'))
    ORDER BY h.event_at DESC, h.id DESC LIMIT 1
  ) entry ON true
), waits AS (
  SELECT q.queue_basis AS basis, floor(extract(epoch FROM (statement_timestamp()-q.queue_at))/60) AS minutes
  FROM eligible w ` +
  latestQueue +
  ` WHERE w.state='PENDENCIA' AND q.queue_at IS NOT NULL
), durations AS (
  SELECT basis, minutes FROM waits UNION ALL SELECT 'FIRST',minutes FROM first_delays
), timing AS (
  SELECT basis, jsonb_build_object('count', count(*), 'average',round(avg(minutes))::int,
    'median',round(percentile_cont(.5) WITHIN GROUP (ORDER BY minutes)::numeric)::int) AS stats
  FROM durations GROUP BY basis
), per_seller AS (
  SELECT e.next_id AS id, max(e.next_name) AS name, count(DISTINCT e.lead_id) AS "uniqueLeads",
    count(*) AS events, count(*) FILTER (WHERE e.event_type='REDISTRIBUIDO') AS reassigned,
    (SELECT count(*) FROM period_returns r WHERE r.previous_id=e.next_id) AS returned,
    array_agg(DISTINCT e.commercial_segment ORDER BY e.commercial_segment) AS segments
  FROM period_dispatch e GROUP BY e.next_id
  UNION ALL
  SELECT r.previous_id, max(r.previous_name), 0, 0, 0, count(*), '{}'::text[]
  FROM period_returns r WHERE NOT EXISTS (SELECT 1 FROM period_dispatch e WHERE e.next_id=r.previous_id)
  GROUP BY r.previous_id
), trend_counts AS (
  SELECT (captured_at AT TIME ZONE 'America/Fortaleza')::date AS day, count(*) AS received, 0 AS distributed
  FROM received GROUP BY 1
  UNION ALL
  SELECT (event_at AT TIME ZONE 'America/Fortaleza')::date, 0, count(DISTINCT lead_id)
  FROM period_dispatch GROUP BY 1
)
SELECT jsonb_build_object(
  'received',(SELECT count(*) FROM received),
  'distributed',(SELECT count(DISTINCT lead_id) FROM period_dispatch),
  'dispatches',(SELECT count(*) FROM period_dispatch),
  'reassigned',(SELECT count(*) FROM period_dispatch WHERE event_type='REDISTRIBUIDO'),
  'returned',(SELECT count(*) FROM period_returns),
  'closed',(SELECT count(DISTINCT e.lead_id) FROM period_events e CROSS JOIN f WHERE e.confirmed
    AND e.event_type='ENCERRADO' AND (f.seller IS NULL OR e.previous_id=f.seller)),
  'states',coalesce((SELECT jsonb_agg(item ORDER BY item.state) FROM
    (SELECT state,count(*) FROM eligible GROUP BY state) item),'[]'),
  'segments',coalesce((SELECT jsonb_agg(item ORDER BY item.count DESC,item.segment) FROM
    (SELECT commercial_segment AS segment,count(DISTINCT lead_id) FROM period_dispatch GROUP BY commercial_segment) item),'[]'),
  'trend',coalesce((SELECT jsonb_agg(item ORDER BY item.date) FROM
    (SELECT calendar.day::date::text AS date,coalesce(sum(received),0) AS received,
       coalesce(sum(distributed),0) AS distributed FROM f
       CROSS JOIN LATERAL generate_series(f.from_at,f.to_at-interval '1 day',interval '1 day') calendar(day)
       LEFT JOIN trend_counts counts ON counts.day=(calendar.day AT TIME ZONE 'America/Fortaleza')::date
       GROUP BY calendar.day) item),'[]'),
  'waiting',coalesce((SELECT jsonb_agg(item ORDER BY item.range) FROM
    (SELECT width_bucket(minutes, ARRAY[0,60,240,1440]) AS range,count(*) FROM waits WHERE basis='CONFIRMADO' GROUP BY 1) item),'[]'),
  'waitConfirmed',(SELECT stats FROM timing WHERE basis='CONFIRMADO'),
  'waitDetected',(SELECT stats FROM timing WHERE basis='DETECTADO'),
  'waitLocal',(SELECT stats FROM timing WHERE basis='LOCAL'),
  'firstDelay',(SELECT stats FROM timing WHERE basis='FIRST'),
  'sellers',coalesce((SELECT jsonb_agg(s ORDER BY s.events DESC,s.name,s.id) FROM per_seller s),'[]')
) AS overview`;

function withoutOperationalAction(lead: LeadEntry, operational: boolean) {
  return operational ? lead : { ...lead, action: null };
}

export function readLeadView(
  user: Profile,
  tab: LeadTab,
  input: URLSearchParams,
  sessionToken?: string,
): Promise<LeadView> {
  return withSpecialCapability(
    user,
    'leads:read',
    async (tx, granted) => {
      const filter = filters(input, tab, fortalezaDate.format(new Date()));
      const params = [
        filter.from,
        addDays(filter.to, 1),
        filter.segment ?? null,
        filter.service ?? null,
        filter.state ?? null,
        filter.q ?? null,
        filter.seller ?? null,
      ];
      const operational = granted.includes('leads:self-service');
      const sellers = tab === 'abertos' ? [] : (
        await tx.query<LeadPerson>(`SELECT profile_id AS id,max(name) AS name
      FROM (
        SELECT profile_id,name
        FROM master_internal.lead_commercial_parties()
        WHERE kind='VENDEDOR'
        UNION ALL
        SELECT next_id AS profile_id,next_name AS name
        FROM master_leads.commercial_history_workspace
        WHERE next_kind='VENDEDOR'
          AND next_id IS NOT NULL AND next_name IS NOT NULL
        UNION ALL
        SELECT previous_id AS profile_id,previous_name AS name
        FROM master_leads.commercial_history_workspace
        WHERE previous_kind='VENDEDOR'
          AND previous_id IS NOT NULL AND previous_name IS NOT NULL
      ) parties GROUP BY profile_id ORDER BY name,id`)).rows;
      if (
        filter.seller &&
        !sellers.some((seller) => seller.id === filter.seller)
      )
        throw new HttpError(400, 'Vendedor indisponível no escopo comercial.');
      const {
        rows: [status],
      } = await tx.query<{ integration: LeadView['integration'] }>(
        'SELECT master_internal.lead_workspace_status() AS integration',
      );
      const shared = {
        integration: status.integration ?? 'NAO_CONFIGURADA',
        demo: localPreview(),
        sellers,
        from: filter.from,
        to: filter.to,
      };
      if (tab === 'visao-geral') {
        const {
          rows: [{ overview }],
        } = await tx.query<{ overview: LeadOverview }>(overviewQuery, params);
        const empty = { count: 0, average: null, median: null };
        return {
          ...shared,
          tab,
          overview: {
            ...overview,
            waitConfirmed: overview.waitConfirmed ?? empty,
            waitDetected: overview.waitDetected ?? empty,
            waitLocal: overview.waitLocal ?? empty,
            firstDelay: overview.firstDelay ?? empty,
          },
        };
      }
      const offset = (filter.page - 1) * pageSize;
      if (tab === 'abertos') {
        const { rows: responsibles } = await tx.query<LeadPerson>(`
          SELECT DISTINCT profile_id AS id,name
          FROM master_internal.lead_commercial_parties()
          WHERE active ORDER BY name,id`);
        if (filter.responsible && !responsibles.some(({ id }) => id === filter.responsible))
          throw new HttpError(400, 'Responsável indisponível no escopo comercial.');
        const { rows } = await tx.query<LeadEntry>(
          base + ` SELECT ` + entryColumns + ` FROM eligible w ` + latestQueue + `
          LEFT JOIN LATERAL (
            SELECT e.event_at,e.confirmed,e.next_name FROM commercial_events e
            WHERE e.lead_id=w.id ORDER BY e.event_at DESC,e.id DESC LIMIT 1
          ) recent ON w.state='DISTRIBUIDO'
          WHERE w.information_status='CONFIRMADA'
            AND w.last_observed_at BETWEEN statement_timestamp()-interval '5 minutes' AND statement_timestamp()
            AND ($9::uuid IS NULL OR w.responsible_id=$9)
          ORDER BY w.captured_at DESC,w.id LIMIT 16 OFFSET $8`,
          [...params, offset, filter.responsible ?? null],
        );
        return {
          ...shared,
          tab,
          responsibles,
          leads: page(rows.map((row) => withoutOperationalAction(row, operational)), filter.page),
        };
      }
      if (tab === 'historico') {
        const { rows } = await tx.query<LeadHistory>(
          base +
            ` SELECT ` +
            eventColumns +
            `
        FROM period_events CROSS JOIN f
        WHERE f.seller IS NULL OR (next_kind='VENDEDOR' AND next_id=f.seller)
          OR (previous_kind='VENDEDOR' AND previous_id=f.seller)
        ORDER BY event_at DESC,id DESC LIMIT 16 OFFSET $8`,
          [...params, offset],
        );
        return { ...shared, tab, events: page(rows, filter.page) };
      }
      const distributed = tab === 'distribuidos';
      const { rows } = await tx.query<LeadEntry>(
        base +
          ` SELECT ` +
          entryColumns +
          `
      FROM eligible w CROSS JOIN f ` +
          latestQueue +
          `
      LEFT JOIN LATERAL (
        SELECT e.event_at,e.confirmed,e.next_name FROM commercial_events e WHERE e.lead_id=w.id
          ` +
          (distributed
            ? `AND e.event_at>=f.from_at AND e.event_at<f.to_at
          AND (f.seller IS NULL OR e.next_id=f.seller)`
            : '') +
          `
        ORDER BY e.event_at DESC,e.id DESC LIMIT 1
      ) recent ON true
      WHERE ` +
          (distributed ? "w.state='DISTRIBUIDO' AND (f.seller IS NULL OR w.responsible_id=f.seller)" : 'w.state=$9') +
          `
      ORDER BY ` +
          (distributed
            ? 'recent.event_at DESC'
            : tab === 'pendencias'
              ? 'q.queue_at ASC NULLS LAST,w.captured_at ASC'
              : 'assumed_at DESC NULLS LAST,w.captured_at DESC') +
          `, w.id
      LIMIT 16 OFFSET $8`,
        distributed
          ? [...params, offset]
          : [
              ...params,
              offset,
              tab === 'pendencias' ? 'PENDENCIA' : 'ATENDIMENTO_PROPRIO',
            ],
      );
      return {
        ...shared,
        tab,
        leads: page(
          rows.map((row) => withoutOperationalAction(row, operational)),
          filter.page,
        ),
      };
    },
    sessionToken,
  );
}

export function readLeadDetail(
  user: Profile,
  id: string,
  input: URLSearchParams,
  sessionToken?: string,
): Promise<LeadDetail> {
  return withSpecialCapability(
    user,
    'leads:read',
    async (tx, granted) => {
      if (!z.uuid().safeParse(id).success)
        throw new HttpError(404, 'Demanda não encontrada.');
      const parsed = pageSchema.safeParse(input.get('page') ?? '1');
      if (
        !parsed.success ||
        [...input.keys()].some((key) => key !== 'page') ||
        input.getAll('page').length > 1
      )
        throw new HttpError(400, 'Página inválida.');
      const index = parsed.data;
      const today = fortalezaDate.format(new Date());
      const {
        rows: [lead],
      } = await tx.query<LeadEntry>(
        base +
          ` SELECT ` +
          entryColumns +
          `
      FROM eligible w ` +
          latestQueue +
          `
      LEFT JOIN LATERAL (SELECT e.event_at,e.confirmed,e.next_name FROM commercial_events e WHERE e.lead_id=w.id
        ORDER BY e.event_at DESC,e.id DESC LIMIT 1) recent ON true
      WHERE w.id=$8`,
        [today, addDays(today, 1), null, null, null, id, null, id],
      );
      if (!lead) throw new HttpError(404, 'Demanda não encontrada.');
      const { rows: events } = await tx.query<LeadHistory>(
        `SELECT ` +
          eventColumns +
          ` FROM master_leads.commercial_history_workspace
          WHERE lead_id=$1 AND event_at<=statement_timestamp()
            AND scope_verified_at<=statement_timestamp()
          ORDER BY event_at DESC,id DESC LIMIT 16 OFFSET $2`,
        [id, (index - 1) * pageSize],
      );
      return {
        lead: withoutOperationalAction(
          lead,
          granted.includes('leads:self-service'),
        ),
        events: page(events, index),
      };
    },
    sessionToken,
  );
}

export function changeLeadClassification(
  user: Profile,
  id: string,
  action: LeadAction,
  body: unknown,
  sessionToken?: string,
) {
  return withSpecialCapability(
    user,
    'leads:self-service',
    async (tx) => {
      if (!z.uuid().safeParse(id).success)
        throw new HttpError(404, 'Demanda não encontrada.');
      const { version, requestId } = changeSchema.parse(body);
      try {
        await tx.query(
          'SELECT master_internal.set_lead_self_service($1,$2,$3,$4)',
          [id, action === 'assumir', version, requestId],
        );
      } catch (error) {
        switch ((error as { code?: string }).code) {
          case 'P0002':
            throw new HttpError(404, 'Demanda não encontrada.');
          case '42501':
            throw new HttpError(403, 'Acesso não autorizado.');
          case '40001':
            throw new HttpError(
              409,
              'A demanda mudou. Atualize a lista e tente novamente.',
            );
          case '55000':
            throw new HttpError(
              409,
              'A atribuição precisa estar confirmada e atualizada para esta operação.',
            );
          default:
            throw error;
        }
      }
      return { ok: true };
    },
    sessionToken,
  );
}


export function readLeadHistoryDetail(
  user: Profile,
  id: string,
  input: URLSearchParams,
  sessionToken?: string,
): Promise<LeadHistoricalDetail> {
  return withSpecialCapability(
    user,
    'leads:read',
    async (tx) => {
      if (!z.uuid().safeParse(id).success)
        throw new HttpError(404, 'Demanda não encontrada.');

      const parsed = pageSchema.safeParse(input.get('page') ?? '1');

      if (
        !parsed.success ||
        [...input.keys()].some((key) => key !== 'page') ||
        input.getAll('page').length > 1
      )
        throw new HttpError(400, 'Página inválida.');

      const index = parsed.data;

      const { rows: [lead] } = await tx.query<{
        id: string;
        display_name: string | null;
        segment: LeadEntry['segment'];
        services: LeadEntry['services'];
        event_date: string | null;
        scope_verified_at: string;
      }>(
        `SELECT
          lead_id AS id,
          display_name,
          segment,
          services,
          event_date::text,
          scope_verified_at
        FROM master_leads.commercial_history_workspace
        WHERE lead_id=$1
          AND event_at<=statement_timestamp()
          AND scope_verified_at<=statement_timestamp()
        ORDER BY scope_verified_at DESC, event_at DESC, id DESC
        LIMIT 1`,
        [id],
      );

      if (!lead)
        throw new HttpError(404, 'Demanda não encontrada.');

      const { rows: events } = await tx.query<LeadHistory>(
        `SELECT ${eventColumns}
        FROM master_leads.commercial_history_workspace
        WHERE lead_id=$1
          AND event_at<=statement_timestamp()
          AND scope_verified_at<=statement_timestamp()
        ORDER BY event_at DESC,id DESC
        LIMIT 16 OFFSET $2`,
        [id, (index - 1) * pageSize],
      );

      return {
        historical: true as const,
        lead,
        events: page(events, index),
      };
    },
    sessionToken,
  );
}
