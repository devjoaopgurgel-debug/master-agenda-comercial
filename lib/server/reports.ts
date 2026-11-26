import { z } from 'zod';
import {
  addDays,
  CATEGORIES,
  OPPORTUNITY_STAGES,
  OPPORTUNITY_STAGE_LABEL,
  STATUSES,
  TYPES,
  STATUS_LABEL,
  type Profile,
} from '../domain';
import {
  REPORTS,
  SOCIAL_REPORT_AREAS,
  type ReportCell,
  type ReportColumn,
  type ReportFormat,
  type ReportId,
  type ReportMetric,
  type ReportResult,
  type ReportTable,
} from '../report-catalog';
import { asUser, type Db } from './db';
import { HttpError } from './security';
import { inactiveOpportunityDays } from './attention';

const agendaReports: ReportId[] = ['agenda', 'status', 'produtividade'];
const pipelineReports: ReportId[] = ['funil', 'etapas', 'sem-acompanhamento'];
const targetReports: ReportId[] = ['metas-mensais', 'metas-semanais'];
const maxRows = 20000;
const scopeSchema = z.object({
  type: z.enum(REPORTS.map((report) => report.id)),
  from: z.iso.date(),
  to: z.iso.date(),
  owner: z.uuid().nullable(),
  area: z.enum(CATEGORIES).nullable(),
  areas: z.array(z.enum(CATEGORIES)).max(CATEGORIES.length),
  activity: z.enum(TYPES).nullable(),
  search: z.string().trim().max(150),
  status: z.enum(STATUSES).nullable(),
  stage: z.enum(OPPORTUNITY_STAGES).nullable(),
  segment: z.enum(['FORMATURA', 'CORPORATIVO_SOCIAL']).nullable(),
});

type Filters = z.infer<typeof scopeSchema>;
type EventRow = {
  id: string;
  owner_id: string;
  responsible: string;
  category: string;
  client: string;
  starts: string | null;
  ends: string | null;
  type: string | null;
  status: (typeof STATUSES)[number];
  reason: string | null;
  location: string;
  notes: string;
  linked: string | null;
  stage: (typeof OPPORTUNITY_STAGES)[number];
  value: number | null;
  loss: string | null;
  created: string;
  updated: string;
  closed: string | null;
  closed_month: string | null;
};
type TargetRow = {
  responsible: string;
  segment: 'FORMATURA' | 'CORPORATIVO_SOCIAL' | 'LEGADA';
  start: string;
  finish: string;
  revenue: number;
  adhesions: number | null;
  contracts: number | null;
  won_revenue: number;
  won_contracts: number;
};
type Segment = TargetRow['segment'];
const segmentLabel: Record<Segment, string> = {
  FORMATURA: 'Formatura',
  CORPORATIVO_SOCIAL: 'Corporativo / Social',
  LEGADA: 'Meta mensal legada',
};

const col = (
  label: string,
  width = 19,
  format?: ReportFormat,
): ReportColumn => ({ label, width, format });
const metric = (
  label: string,
  value: ReportCell,
  format?: ReportFormat,
): ReportMetric => ({ label, value, format });
const table = (
  title: string,
  columns: ReportColumn[],
  rows: ReportCell[][],
): ReportTable => ({ title, columns, rows });
const percent = (numerator: number, denominator: number) =>
  denominator > 0 ? (numerator * 100) / denominator : null;
const sumMoney = (amounts: number[]) =>
  amounts.reduce((total, value) => total + Math.round(value * 100), 0) / 100;
const valueOf = (rows: EventRow[]) =>
  sumMoney(rows.map((row) => row.value ?? 0));

function readFilters(user: Profile, params: URLSearchParams) {
  const filters = scopeSchema.parse({
    type: params.get('type'),
    from: params.get('from'),
    to: params.get('to'),
    owner: params.get('owner') || null,
    area: params.get('area') || null,
    areas: params.getAll('areas'),
    activity: params.get('activity') || null,
    search: params.get('q') || '',
    status: params.get('status') || null,
    stage: params.get('stage') || null,
    segment: params.get('segment') || null,
  });
  const days = (Date.parse(filters.to) - Date.parse(filters.from)) / 86400000;
  if (days < 0 || days > 730)
    throw new HttpError(400, 'Escolha um período ordenado de até 731 dias.');
  if (user.role !== 'ADMIN') {
    if (
      filters.type === 'equipe' ||
      (filters.owner && filters.owner !== user.id)
    )
      throw new HttpError(
        403,
        'Você só pode consultar seus próprios relatórios.',
      );
    filters.owner = user.id;
  }
  if (filters.type === 'individual' && !filters.owner)
    throw new HttpError(
      400,
      'Selecione um responsável para consultar o desempenho individual.',
    );
  const target = targetReports.includes(filters.type);
  const agenda = agendaReports.includes(filters.type);
  const pipeline = pipelineReports.includes(filters.type);
  const closedOnly = filters.type === 'ganhos-perdas';
  if (
    (closedOnly &&
      filters.stage &&
      !['GANHO', 'PERDA'].includes(filters.stage)) ||
    ((filters.area || filters.areas.length || filters.search) && target) ||
    (filters.area && filters.areas.length) ||
    (filters.activity && !agenda) ||
    (filters.status && !agenda) ||
    (filters.stage && !pipeline && !closedOnly) ||
    (filters.segment && !target)
  )
    throw new HttpError(
      400,
      'Esse filtro não se aplica ao relatório selecionado.',
    );
  return filters;
}

async function events(
  tx: Db,
  filters: Filters,
  kind: 'agenda' | 'created' | 'closed',
  now: Date,
) {
  const dateColumn = {
    agenda: 'starts_at',
    created: 'created_at',
    closed: 'opportunity_closed_at',
  }[kind];
  const conditions =
    kind === 'agenda'
      ? "a.record_kind='APPOINTMENT' AND a.agenda_archived_at IS NULL AND ($5::text IS NULL OR a.status=$5)"
      : `a.is_opportunity AND ($5::text IS NULL OR a.opportunity_stage=$5)
       ${kind === 'closed' ? "AND a.opportunity_stage IN ('GANHO','PERDA')" : ''}`;
  const extra =
    filters.type === 'sem-acompanhamento'
      ? "AND a.opportunity_stage IN ('PROSPECCAO','ORCAMENTO','NEGOCIACAO') AND a.updated_at <= $9::timestamptz - interval '7 days'"
      : filters.type === 'motivos'
        ? "AND a.opportunity_stage='PERDA'"
        : ['vendas-categoria', 'vendas', 'contratos'].includes(filters.type)
          ? "AND a.opportunity_stage='GANHO'"
          : '';
  const args: unknown[] = [
    filters.from,
    addDays(filters.to, 1),
    filters.owner,
    filters.area,
    kind === 'agenda' ? filters.status : filters.stage,
    filters.areas.length ? filters.areas : null,
    filters.activity,
    filters.search,
  ];
  if (filters.type === 'sem-acompanhamento') args.push(now.toISOString());
  const { rows } = await tx.query<EventRow>(
    `SELECT a.id, a.owner_id, p.name AS responsible, a.client, a.category,
            a.starts_at::text AS starts, a.ends_at::text AS ends, a.type, a.status, a.reason, a.location, a.notes,
            COALESCE(linked.client, CASE WHEN a.is_opportunity THEN a.client END) AS linked,
            a.opportunity_stage AS stage, a.opportunity_value::float8 AS value,
            a.opportunity_loss_reason AS loss, a.created_at::text AS created,
            a.updated_at::text AS updated, a.opportunity_closed_at::text AS closed,
            to_char(a.opportunity_closed_at AT TIME ZONE 'America/Sao_Paulo','YYYY-MM') AS closed_month
       FROM appointments a JOIN profiles p ON p.id=a.owner_id
       LEFT JOIN appointments linked ON linked.id=a.opportunity_id AND linked.deleted_at IS NULL AND linked.owner_id=a.owner_id
      WHERE a.deleted_at IS NULL AND ${conditions} ${extra}
        AND ($3::uuid IS NULL OR a.owner_id=$3) AND ($4::text IS NULL OR a.category=$4)
        AND ($6::text[] IS NULL OR a.category=ANY($6::text[])) AND ($7::text IS NULL OR a.type=$7)
        AND ($8::text='' OR a.client ILIKE '%'||$8||'%' OR a.phone ILIKE '%'||$8||'%' OR a.location ILIKE '%'||$8||'%' OR a.notes ILIKE '%'||$8||'%' OR p.name ILIKE '%'||$8||'%')
        AND a.${dateColumn} >= ($1::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
        AND a.${dateColumn} < ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
      ORDER BY a.${dateColumn}, a.id LIMIT ${maxRows + 1}`,
    args,
  );
  if (rows.length > maxRows)
    throw new HttpError(
      413,
      'O relatório ultrapassa 20.000 registros. Reduza o período ou selecione um responsável ou área.',
    );
  return rows;
}

async function targets(tx: Db, filters: Filters) {
  const weekly = filters.type === 'metas-semanais';
  const source = weekly
    ? `
    SELECT seller_id, segment, week_start AS start, week_start + 7 AS finish,
           revenue_target, adhesions_target, contracts_target
    FROM sales_target_weeks`
    : `
    SELECT seller_id, segment, make_date(year,month,1) AS start,
           (make_date(year,month,1) + interval '1 month')::date AS finish,
           revenue_target, adhesions_target, contracts_target
    FROM sales_target_segments WHERE archived_at IS NULL
    UNION ALL
    SELECT l.seller_id, 'LEGADA', make_date(l.year,l.month,1),
           (make_date(l.year,l.month,1) + interval '1 month')::date,
           l.amount, NULL, NULL
    FROM sales_targets l
    WHERE NOT EXISTS (
      SELECT 1 FROM sales_target_segments s
      WHERE s.seller_id=l.seller_id AND s.year=l.year AND s.month=l.month
    ) AND NOT EXISTS (
      SELECT 1 FROM (
        SELECT DISTINCT ON (h.segment) h.action
        FROM sales_target_segment_history h
        WHERE h.seller_id=l.seller_id AND h.year=l.year AND h.month=l.month AND h.action IS NOT NULL
        ORDER BY h.segment,h.created_at DESC,h.id DESC
      ) latest WHERE latest.action='ARQUIVAMENTO'
    )`;
  const { rows } = await tx.query<TargetRow>(
    `WITH targets AS (${source})
     SELECT p.name AS responsible, t.segment, t.start::text, (t.finish - 1)::text AS finish,
            t.revenue_target::float8 AS revenue, t.adhesions_target AS adhesions, t.contracts_target AS contracts,
            w.amount AS won_revenue, w.contracts AS won_contracts
       FROM targets t JOIN profiles p ON p.id=t.seller_id
       CROSS JOIN LATERAL (
         SELECT COALESCE(SUM(a.opportunity_value),0)::float8 AS amount, COUNT(*)::int AS contracts
         FROM appointments a
         WHERE a.owner_id=t.seller_id AND a.deleted_at IS NULL AND a.is_opportunity AND a.opportunity_stage='GANHO'
           AND a.opportunity_closed_at >= (t.start::timestamp AT TIME ZONE 'America/Sao_Paulo')
           AND a.opportunity_closed_at < (t.finish::timestamp AT TIME ZONE 'America/Sao_Paulo')
           AND (t.segment='LEGADA' OR (t.segment='FORMATURA' AND a.category='Formatura') OR
                (t.segment='CORPORATIVO_SOCIAL' AND a.category IN ('Corporativo','Casamento','Batizado','Aniversário')))
       ) w
       WHERE t.start <= $1::date AND t.finish > $2::date
         AND ($3::uuid IS NULL OR t.seller_id=$3) AND ($4::text IS NULL OR t.segment=$4)
       ORDER BY t.start,p.name,t.segment LIMIT ${maxRows + 1}`,
    [filters.to, filters.from, filters.owner, filters.segment],
  );
  if (rows.length > maxRows)
    throw new HttpError(413, 'Reduza o período ou selecione um responsável.');
  return rows;
}

const appointmentTable = (rows: EventRow[]) =>
  table(
    'Compromissos',
    [
      col('Cliente / evento', 38),
      col('Responsável', 27),
      col('Área'),
      col('Tipo'),
      col('Início', 23, 'datetime'),
      col('Fim', 23, 'datetime'),
      col('Situação'),
      col('Motivo', 42),
      col('Local', 32),
      col('Observações', 48),
      col('Oportunidade vinculada', 34),
      col('Cadastro', 23, 'datetime'),
      col('Última atualização', 23, 'datetime'),
    ],
    rows.map((row) => [
      row.client,
      row.responsible,
      row.category,
      row.type,
      row.starts,
      row.ends,
      STATUS_LABEL[row.status],
      row.reason,
      row.location,
      row.notes,
      row.linked,
      row.created,
      row.updated,
    ]),
  );

const dealTable = (rows: EventRow[], now: Date, stale = false) =>
  table(
    'Oportunidades',
    [
      col('Cliente / evento', 38),
      col('Responsável', 27),
      col('Área'),
      col('Etapa'),
      col('Valor comercial', 22, 'money'),
      col('Cadastro', 23, 'datetime'),
      col('Última atualização', 23, 'datetime'),
      col('Fechamento', 23, 'datetime'),
      col('Motivo da perda', 44),
      ...(stale ? [col('Dias sem atualização', 24)] : []),
    ],
    rows.map((row) => [
      row.client,
      row.responsible,
      row.category,
      OPPORTUNITY_STAGE_LABEL[row.stage],
      row.value,
      row.created,
      row.updated,
      row.closed,
      row.loss,
      ...(stale ? [inactiveOpportunityDays(row.updated, now)] : []),
    ]),
  );

function grouping(rows: EventRow[], key: (row: EventRow) => string) {
  const groups = new Map<string, EventRow[]>();
  for (const row of rows) {
    const label = key(row);
    const current = groups.get(label);
    if (current) current.push(row);
    else groups.set(label, [row]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b, 'pt-BR'));
}

function appointmentMetrics(rows: EventRow[]) {
  return [
    metric('Compromissos', rows.length),
    ...STATUSES.map((status) =>
      metric(
        STATUS_LABEL[status],
        rows.filter((row) => row.status === status).length,
      ),
    ),
  ];
}

function outcomes(rows: EventRow[]) {
  const won = rows.filter((row) => row.stage === 'GANHO');
  const lost = rows.filter((row) => row.stage === 'PERDA');
  return [
    metric('Ganhos', won.length),
    metric('Perdas', lost.length),
    metric('Valor ganho', valueOf(won), 'money'),
    metric(
      'Conversão',
      percent(won.length, won.length + lost.length),
      'percent',
    ),
  ];
}

function performanceTable(activities: EventRow[], deals: EventRow[]) {
  const byOwner = new Map(
    [...activities, ...deals].map((row) => [row.owner_id, row.responsible]),
  );
  const activityGroups = new Map(grouping(activities, (row) => row.owner_id));
  const dealGroups = new Map(grouping(deals, (row) => row.owner_id));
  return table(
    'Por responsável',
    [
      col('Responsável', 31),
      col('Compromissos'),
      col('Realizados'),
      col('Taxa de realização', 24, 'percent'),
      col('Ganhos'),
      col('Perdas'),
      col('Valor ganho', 22, 'money'),
      col('Conversão', 18, 'percent'),
    ],
    [...byOwner]
      .sort(([, a], [, b]) => a.localeCompare(b, 'pt-BR'))
      .map(([id, name]) => {
        const items = activityGroups.get(id) ?? [];
        const completed = items.filter(
          (row) => row.status === 'REALIZADA',
        ).length;
        return [
          name,
          items.length,
          completed,
          percent(completed, items.length),
          ...outcomes(dealGroups.get(id) ?? []).map((item) => item.value),
        ];
      }),
  );
}

function targetTable(rows: TargetRow[], title: string) {
  return table(
    title,
    [
      col('Responsável', 30),
      col('Segmento', 24),
      col('Início', 15, 'date'),
      col('Fim', 15, 'date'),
      col('Meta de faturamento', 23, 'money'),
      col('Valor ganho', 22, 'money'),
      col('Atingimento', 16, 'percent'),
      col('Meta de adesões'),
      col('Meta de contratos'),
      col('Contratos ganhos'),
      col('Faturamento restante', 24, 'money'),
      col('Contratos restantes'),
      col('Contratos atingidos', 22, 'percent'),
      col('Situação de faturamento', 28),
    ],
    rows.map((row) => [
      row.responsible,
      segmentLabel[row.segment],
      row.start,
      row.finish,
      row.revenue,
      row.won_revenue,
      percent(row.won_revenue, row.revenue),
      row.adhesions,
      row.contracts,
      row.segment === 'FORMATURA' ? row.won_contracts : null,
      row.revenue > 0 ? Math.max(0, row.revenue - row.won_revenue) : null,
      row.contracts ? Math.max(0, row.contracts - row.won_contracts) : null,
      row.contracts ? percent(row.won_contracts, row.contracts) : null,
      row.revenue <= 0
        ? 'Sem meta definida'
        : row.won_revenue >= row.revenue
          ? 'Meta atingida'
          : 'Em acompanhamento',
    ]),
  );
}

export async function buildReport(
  user: Profile,
  params: URLSearchParams,
  now = new Date(),
): Promise<ReportResult> {
  const filters = readFilters(user, params);
  const definition = REPORTS.find((report) => report.id === filters.type)!;
  return asUser(user, async (tx) => {
    const owner =
      filters.owner &&
      (
        await tx.query<{ name: string }>(
          'SELECT name FROM profiles WHERE id=$1',
          [filters.owner],
        )
      ).rows[0];
    if (filters.owner && !owner)
      throw new HttpError(404, 'Responsável não encontrado.');
    const report: ReportResult = {
      title: definition.label,
      description: definition.description,
      from: filters.from,
      to: filters.to,
      issuedAt: now.toISOString(),
      scope: owner ? owner.name : 'Equipe',
      filters:
        [
          filters.area,
          ...filters.areas,
          filters.activity,
          filters.search && `Busca: ${filters.search}`,
          filters.status && STATUS_LABEL[filters.status],
          filters.stage && OPPORTUNITY_STAGE_LABEL[filters.stage],
          filters.segment && segmentLabel[filters.segment],
        ]
          .filter(Boolean)
          .join(' · ') || 'Sem filtros adicionais',
      metrics: [],
      tables: [],
    };
    if (targetReports.includes(filters.type)) {
      const rows = await targets(tx, filters);
      report.metrics = [
        metric('Metas cadastradas', rows.length),
        metric(
          'Meta de faturamento',
          rows.length ? sumMoney(rows.map((row) => row.revenue)) : null,
          'money',
        ),
        metric(
          'Valor ganho nos recortes com meta',
          rows.length ? sumMoney(rows.map((row) => row.won_revenue)) : null,
          'money',
        ),
      ];
      report.tables = [targetTable(rows, 'Metas')];
      return report;
    }
    if (
      agendaReports.includes(filters.type) ||
      filters.type === 'individual' ||
      filters.type === 'equipe'
    ) {
      const rows = await events(tx, filters, 'agenda', now);
      report.metrics = appointmentMetrics(rows);
      report.tables = [appointmentTable(rows)];
      if (filters.type === 'status') {
        report.tables.push(
          table(
            'Por situação',
            [col('Situação', 24), col('Compromissos')],
            STATUSES.map((status) => [
              STATUS_LABEL[status],
              rows.filter((row) => row.status === status).length,
            ]),
          ),
        );
      }
      if (
        filters.type === 'produtividade' ||
        filters.type === 'individual' ||
        filters.type === 'equipe'
      ) {
        const deals =
          filters.type === 'produtividade'
            ? []
            : await events(tx, filters, 'closed', now);
        const performance = performanceTable(rows, deals);
        if (filters.type === 'produtividade') {
          performance.columns = performance.columns.slice(0, 4);
          performance.rows = performance.rows.map((row) => row.slice(0, 4));
          report.metrics.push(
            metric(
              'Taxa de realização',
              percent(
                rows.filter((row) => row.status === 'REALIZADA').length,
                rows.length,
              ),
              'percent',
            ),
          );
        } else {
          report.metrics.push(...outcomes(deals));
          report.tables.push(dealTable(deals, now));
        }
        report.tables.push(performance);
        const areas = filters.area ? [filters.area] : filters.areas;
        const social =
          areas.length === SOCIAL_REPORT_AREAS.length &&
          SOCIAL_REPORT_AREAS.every((area) => areas.includes(area));
        const graduation = areas.length === 1 && areas[0] === 'Formatura';
        if (
          filters.type !== 'produtividade' &&
          !filters.search &&
          (!areas.length || social || graduation)
        ) {
          const segment = social
            ? 'CORPORATIVO_SOCIAL'
            : graduation
              ? 'FORMATURA'
              : null;
          for (const type of ['metas-mensais', 'metas-semanais'] as const) {
            const goals = await targets(tx, { ...filters, type, segment });
            report.tables.push(
              targetTable(
                goals,
                type === 'metas-mensais' ? 'Metas mensais' : 'Metas semanais',
              ),
            );
          }
        }
      }
      return report;
    }
    const pipeline = pipelineReports.includes(filters.type);
    const rows = await events(
      tx,
      filters,
      pipeline ? 'created' : 'closed',
      now,
    );
    report.metrics = pipeline
      ? [
          metric('Oportunidades', rows.length),
          metric('Valor comercial informado', valueOf(rows), 'money'),
          ...OPPORTUNITY_STAGES.map((stage) =>
            metric(
              OPPORTUNITY_STAGE_LABEL[stage],
              rows.filter((row) => row.stage === stage).length,
            ),
          ),
        ]
      : outcomes(rows);
    report.tables = [
      dealTable(rows, now, filters.type === 'sem-acompanhamento'),
    ];
    if (filters.type === 'etapas') {
      report.tables.push(
        table(
          'Por etapa',
          [
            col('Etapa', 24),
            col('Oportunidades'),
            col('Valor comercial', 22, 'money'),
          ],
          OPPORTUNITY_STAGES.map((stage) => {
            const items = rows.filter((row) => row.stage === stage);
            return [
              OPPORTUNITY_STAGE_LABEL[stage],
              items.length,
              valueOf(items),
            ];
          }),
        ),
      );
    }
    if (filters.type === 'conversao') {
      report.tables.push(
        table(
          'Conversão por responsável',
          [
            col('Responsável', 30),
            col('Ganhos'),
            col('Perdas'),
            col('Valor ganho', 22, 'money'),
            col('Conversão', 18, 'percent'),
          ],
          grouping(rows, (row) => row.owner_id)
            .map(([, items]) => [
              items[0].responsible,
              ...outcomes(items).map((item) => item.value),
            ])
            .sort((a, b) =>
              (a[0] as string).localeCompare(b[0] as string, 'pt-BR'),
            ),
        ),
      );
    }
    if (
      ['vendas-categoria', 'vendas', 'contratos'].includes(filters.type) ||
      filters.type === 'motivos'
    ) {
      const sales = ['vendas-categoria', 'vendas', 'contratos'].includes(
        filters.type,
      );
      if (sales) {
        const revenue = valueOf(rows);
        report.metrics = [
          metric('Contratos fechados', rows.length),
          metric('Valor ganho', revenue, 'money'),
          metric(
            'Ticket médio',
            rows.length ? revenue / rows.length : null,
            'money',
          ),
        ];
        report.tables[0].title =
          filters.type === 'contratos' ? 'Contratos fechados' : 'Vendas';
        report.tables.push(
          table(
            'Por mês',
            [
              col('Mês de fechamento', 26),
              col('Contratos'),
              col('Valor ganho', 22, 'money'),
            ],
            grouping(rows, (row) => row.closed_month!).map(([month, items]) => [
              month,
              items.length,
              valueOf(items),
            ]),
          ),
        );
        report.tables.push(
          table(
            'Por responsável',
            [
              col('Responsável', 30),
              col('Contratos'),
              col('Valor ganho', 22, 'money'),
            ],
            grouping(rows, (row) => row.owner_id).map(([, items]) => [
              items[0].responsible,
              items.length,
              valueOf(items),
            ]),
          ),
        );
      }
      report.tables.push(
        table(
          sales ? 'Por categoria' : 'Por motivo',
          [
            col(sales ? 'Categoria' : 'Motivo da perda', sales ? 26 : 52),
            col(sales ? 'Ganhos' : 'Perdas'),
            col(
              sales ? 'Valor ganho' : 'Valor comercial informado',
              26,
              'money',
            ),
          ],
          grouping(rows, (row) =>
            sales
              ? row.category
              : row.loss?.trim() || 'Sem justificativa registrada',
          ).map(([label, items]) => [label, items.length, valueOf(items)]),
        ),
      );
    }
    return report;
  });
}
