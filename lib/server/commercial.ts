import { z } from 'zod';
import { asUser, type Db } from './db';
import { requireAdmin } from './auth';
import { HttpError } from './security';
import {
  CATEGORIES,
  opportunityStageSchema,
  dateKey,
  formatCurrency,
  profileAreas,
  type Appointment,
  type CommercialSummary,
  type MonthlyTargetProgress,
  type Profile,
  type PerformanceAlertMetric,
  type PerformanceAlertSettings,
  type PerformanceMetricEvaluation,
  type PerformanceMetricAlert,
  type PerformanceStatus,
  type SalesTarget,
  type TargetSegment,
  type TargetHistory,
  type TargetPerformanceScope,
  type TargetPerformanceSummary,
} from '../domain';

const reportQuerySchema = z
  .object({
    mode: z.enum(['year', 'month', 'custom']).default('month'),
    year: z.coerce.number().int().min(2020).max(2200).optional(),
    month: z.coerce.number().int().min(1).max(12).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    owner: z.uuid().optional(),
    category: z.enum(CATEGORIES).optional(),
    group: z
      .enum(['GERAL', 'FORMATURA', 'CORPORATIVO_SOCIAL'])
      .optional(),
    q: z.string().trim().max(150).optional(),
  })
  .strict()
  .refine((value) => !(value.category && value.group), {
    message: 'Use área individual ou agrupamento comercial, não ambos.',
    path: ['group'],
  });

const targetSchema = z
  .object({
    year: z.number().int().min(2020).max(2200),
    month: z.number().int().min(1).max(12),
    formatura: z
      .object({
        adhesions_target: z.number().int().min(0).max(2147483647),
        contracts_target: z.number().int().min(0).max(2147483647),
        revenue_target: z.number().min(0).max(999999999999.99),
        version: z.number().int().positive().nullable().optional(),
      })
      .strict()
      .optional(),
    corporate_social: z
      .object({
        revenue_target: z.number().min(0).max(999999999999.99),
        version: z.number().int().positive().nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(value => Boolean(value.formatura || value.corporate_social), 'Selecione pelo menos uma área para cadastrar metas.');

const archiveTargetSchema = z
  .object({
    year: z.number().int().min(2020).max(2200),
    month: z.number().int().min(1).max(12),
    versions: z
      .object({
        formatura: z.number().int().positive().optional(),
        corporate_social: z.number().int().positive().optional(),
      })
      .strict(),
  })
  .strict();

const alertMonitorSchema = z
  .object({
    segment: z.enum(['FORMATURA', 'CORPORATIVO_SOCIAL']),
    metric: z.enum(['FATURAMENTO', 'CONTRATOS']),
    enabled: z.boolean(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const isAllowed =
      (value.segment === 'FORMATURA' &&
        ['FATURAMENTO', 'CONTRATOS'].includes(value.metric)) ||
      (value.segment === 'CORPORATIVO_SOCIAL' &&
        value.metric === 'FATURAMENTO');
    if (!isAllowed)
      ctx.addIssue({
        code: 'custom',
        message: 'Esta métrica não pode ser monitorada neste segmento.',
        path: ['metric'],
      });
  });

const alertSettingsSchema = z
  .object({
    enabled: z.boolean(),
    starts_on_day: z.number().int().min(1).max(31),
    on_track_min: z.number().min(0).max(100),
    attention_min: z.number().min(0).max(100),
    monitors: z.array(alertMonitorSchema).length(3),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.attention_min > value.on_track_min)
      ctx.addIssue({
        code: 'custom',
        message: 'Atenção não pode ser maior que No ritmo.',
        path: ['attention_min'],
      });
    const expected = new Set([
      'FORMATURA:FATURAMENTO',
      'FORMATURA:CONTRATOS',
      'CORPORATIVO_SOCIAL:FATURAMENTO',
    ]);
    const received = new Set(
      value.monitors.map((monitor) => `${monitor.segment}:${monitor.metric}`),
    );
    if (received.size !== expected.size || [...expected].some((key) => !received.has(key)))
      ctx.addIssue({
        code: 'custom',
        message: 'Informe exatamente as métricas monitoráveis.',
        path: ['monitors'],
      });
  });

type SegmentTargetRow = {
  id: string;
  seller_id: string;
  year: number;
  month: number;
  segment: TargetSegment;
  revenue_target: unknown;
  adhesions_target: number | null;
  contracts_target: number | null;
  version: number;
  archived_at: string | null;
};

type SegmentRealizedRow = {
  seller_id: string;
  segment: TargetSegment;
  revenue_realized: unknown;
  won_contracts: number;
  lost_contracts?: number;
};

type AlertSettingsRow = Omit<PerformanceAlertSettings, 'monitors'>;

function addMonths(key: string, count: number) {
  const [year, month] = key.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1 + count, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function periodFrom(params: URLSearchParams) {
  const raw = Object.fromEntries(params.entries());
  const parsed = reportQuerySchema.parse(raw);
  const today = dateKey();
  const currentYear = Number(today.slice(0, 4));
  const currentMonth = Number(today.slice(5, 7));
  let from: string;
  let to: string;
  if (parsed.mode === 'custom') {
    if (!parsed.from || !parsed.to || parsed.from > parsed.to)
      throw new HttpError(400, 'Informe um período personalizado válido.');
    from = parsed.from;
    to = addDays(parsed.to, 1);
  } else if (parsed.mode === 'year') {
    const year = parsed.year ?? currentYear;
    from = `${year}-01-01`;
    to = `${year + 1}-01-01`;
  } else {
    const year = parsed.year ?? currentYear;
    const month = parsed.month ?? currentMonth;
    from = `${year}-${String(month).padStart(2, '0')}-01`;
    to = addMonths(from, 1);
  }
  const fromDate = new Date(`${from}T12:00:00-03:00`);
  const toDate = new Date(`${addDays(to, -1)}T12:00:00-03:00`);
  const label =
    parsed.mode === 'year'
      ? from.slice(0, 4)
      : parsed.mode === 'month'
        ? new Intl.DateTimeFormat('pt-BR', {
            month: 'long',
            year: 'numeric',
            timeZone: 'America/Sao_Paulo',
          }).format(fromDate)
        : `${fromDate.toLocaleDateString('pt-BR')} a ${toDate.toLocaleDateString('pt-BR')}`;
  return {
    ...parsed,
    from,
    to,
    label,
    closed: to <= today,
  };
}

function addDays(key: string, amount: number) {
  const date = new Date(`${key}T12:00:00-03:00`);
  date.setUTCDate(date.getUTCDate() + amount);
  return dateKey(date);
}

function money(value: unknown) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function metric(target: number | null, realized: number | null) {
  return {
    target,
    realized,
    attainment:
      target !== null && realized !== null && target > 0
        ? (realized / target) * 100
        : null,
  };
}

function monthlyTargetProgress(
  year: number,
  month: number,
  targets: SegmentTargetRow[],
  realized: SegmentRealizedRow[],
  legacyTarget: unknown = null,
): MonthlyTargetProgress {
  const formatura = targets.find((row) => row.segment === 'FORMATURA');
  const corporateSocial = targets.find(
    (row) => row.segment === 'CORPORATIVO_SOCIAL',
  );
  const formaturaRealized = realized.find((row) => row.segment === 'FORMATURA');
  const corporateSocialRealized = realized.find(
    (row) => row.segment === 'CORPORATIVO_SOCIAL',
  );
  const hasSegmented = targets.length > 0;
  const legacy = legacyTarget == null ? null : money(legacyTarget);
  const totalRevenueTarget = hasSegmented
    ? targets.reduce((sum, row) => sum + money(row.revenue_target), 0)
    : (legacy ?? 0);
  const formaturaRevenue = money(formaturaRealized?.revenue_realized);
  const corporateSocialRevenue = money(
    corporateSocialRealized?.revenue_realized,
  );
  return {
    year,
    month,
    legacy_revenue_target: hasSegmented ? null : legacy,
    formatura: {
      id: formatura?.id || null,
      segment: 'FORMATURA',
      version: formatura?.version || null,
      revenue: metric(
        formatura ? money(formatura.revenue_target) : null,
        formaturaRevenue,
      ),
      // O modelo atual não possui um evento inequívoco de adesão.
      adhesions: metric(formatura?.adhesions_target ?? null, null),
      contracts: metric(
        formatura?.contracts_target ?? null,
        Number(formaturaRealized?.won_contracts || 0),
      ),
    },
    corporate_social: {
      id: corporateSocial?.id || null,
      segment: 'CORPORATIVO_SOCIAL',
      version: corporateSocial?.version || null,
      revenue: metric(
        corporateSocial ? money(corporateSocial.revenue_target) : null,
        corporateSocialRevenue,
      ),
      adhesions: null,
      contracts: null,
    },
    total_revenue_target: totalRevenueTarget,
    total_revenue_realized: formaturaRevenue + corporateSocialRevenue,
    revenue_target_defined: hasSegmented || legacy !== null,
  };
}

function segmentForCategory(category: string): TargetSegment | null {
  if (category === 'Formatura') return 'FORMATURA';
  if (
    ['Corporativo', 'Casamento', 'Batizado', 'Aniversário'].includes(category)
  )
    return 'CORPORATIVO_SOCIAL';
  return null;
}

function normalizeAppointment(row: Appointment) {
  return {
    ...row,
    opportunity_value:
      row.opportunity_value == null ? null : money(row.opportunity_value),
  };
}

export async function changeOpportunityStage(
  user: Profile,
  id: string,
  input: unknown,
) {
  z.uuid().parse(id);
  const data = opportunityStageSchema.strict().parse(input);
  return asUser(
    user,
    async (tx) => {
      const row = (
        await tx.query<Appointment>(
          'SELECT a.*,p.name AS owner_name FROM appointments a JOIN profiles p ON p.id=a.owner_id WHERE a.id=$1 AND a.deleted_at IS NULL FOR UPDATE OF a',
          [id],
        )
      ).rows[0];
      if (!row) throw new HttpError(404, 'Oportunidade não encontrada.');
      if (!row.is_opportunity)
        throw new HttpError(400, 'Este compromisso não é uma oportunidade.');
      if (
        user.role !== 'ADMIN' &&
        ['GANHO', 'PERDA'].includes(row.opportunity_stage || '')
      )
        throw new HttpError(
          403,
          'Uma oportunidade fechada só pode ser alterada pela administração.',
        );
      if (row.version !== data.version)
        throw new HttpError(
          409,
          'Esta oportunidade foi atualizada por outra pessoa. Atualize a página.',
          { code: 'STALE_VERSION' },
        );
      const isClosed = data.stage === 'GANHO' || data.stage === 'PERDA';
      const value = data.value ?? (money(row.opportunity_value) || null);
      const result = (
        await tx.query<Appointment>(
          `UPDATE appointments
             SET opportunity_stage=$1,
                 opportunity_value=$2,
                 opportunity_loss_reason=$3,
                 opportunity_closed_at=CASE
                   WHEN $4::boolean AND opportunity_stage IS DISTINCT FROM $1 THEN now()
                   WHEN $4::boolean THEN opportunity_closed_at
                   ELSE NULL
                 END,
                 version=version+1,
                 updated_at=now()
           WHERE id=$5
           RETURNING *`,
          [
            data.stage,
            value,
            data.stage === 'PERDA' ? data.reason : '',
            isClosed,
            id,
          ],
        )
      ).rows[0];
      return normalizeAppointment({ ...result, owner_name: row.owner_name });
    },
    true,
  );
}

export async function listTargets(
  user: Profile,
  yearInput: string | null,
  monthInput: string | null,
) {
  const today = dateKey();
  const year = z.coerce
    .number()
    .int()
    .min(2020)
    .max(2200)
    .parse(yearInput || today.slice(0, 4));
  const month = z.coerce
    .number()
    .int()
    .min(1)
    .max(12)
    .parse(monthInput || today.slice(5, 7));
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const to = addMonths(from, 1);
  const targetData = await asUser(user, async (tx) => {
    const sellers = (
      await tx.query<Profile>(
        `SELECT p.id,p.name,p.email,p.commercial_area,
         (SELECT photo.updated_at FROM profile_photos photo WHERE photo.profile_id=p.id) AS avatar_updated_at,
         ARRAY(SELECT pa.area FROM profile_commercial_areas pa WHERE pa.profile_id=p.id ORDER BY pa.area) AS commercial_areas
         FROM profiles p WHERE p.role='VENDEDOR' AND p.active AND p.status='ATIVO' ORDER BY p.name`,
      )
    ).rows;
    const targets = (
      await tx.query<SegmentTargetRow>(
        `SELECT id,seller_id,year,month,segment,revenue_target,
                adhesions_target,contracts_target,version,archived_at
         FROM sales_target_segments
         WHERE year=$1 AND month=$2 AND archived_at IS NULL`,
        [year, month],
      )
    ).rows;
    const archivedTargetPeriods = new Set(
      (
        await tx.query<{ seller_id: string }>(
          `SELECT DISTINCT seller_id FROM (
             SELECT DISTINCT ON (seller_id,segment)
                    seller_id,segment,action
             FROM sales_target_segment_history
             WHERE year=$1 AND month=$2 AND action IS NOT NULL
             ORDER BY seller_id,segment,created_at DESC,id DESC
           ) latest
           WHERE action='ARQUIVAMENTO'`,
          [year, month],
        )
      ).rows.map((row) => row.seller_id),
    );
    const legacyTargets = (
      await tx.query<{ seller_id: string; amount: unknown }>(
        'SELECT seller_id,amount FROM sales_targets WHERE year=$1 AND month=$2',
        [year, month],
      )
    ).rows;
    const realized = (
      await tx.query<SegmentRealizedRow>(
        `SELECT a.owner_id AS seller_id,
                CASE WHEN a.category='Formatura' THEN 'FORMATURA'
                     ELSE 'CORPORATIVO_SOCIAL' END AS segment,
                coalesce(sum(a.opportunity_value) FILTER (
                  WHERE a.opportunity_stage='GANHO'
                ),0) AS revenue_realized,
                count(*) FILTER (
                  WHERE a.opportunity_stage='GANHO'
                )::int AS won_contracts,
                count(*) FILTER (
                  WHERE a.opportunity_stage='PERDA'
                )::int AS lost_contracts
         FROM appointments a JOIN profiles p ON p.id=a.owner_id AND p.role IN ('VENDEDOR','ADMIN')
         WHERE a.deleted_at IS NULL AND a.is_opportunity
           AND a.opportunity_stage IN ('GANHO','PERDA')
           AND opportunity_closed_at >= ($1::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
           AND opportunity_closed_at < ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
           AND a.category IN ('Formatura','Corporativo','Casamento','Batizado','Aniversário')
         GROUP BY a.owner_id,
                  CASE WHEN a.category='Formatura' THEN 'FORMATURA'
                       ELSE 'CORPORATIVO_SOCIAL' END`,
        [from, to],
      )
    ).rows;
    const legacyBySeller = new Map(
      legacyTargets.map((target) => [target.seller_id, target.amount]),
    );
    const mappedRows = sellers.map((seller): SalesTarget => {
      const sellerTargets = targets.filter(
        (target) => target.seller_id === seller.id,
      );
      const sellerRealized = realized.filter(
        (value) => value.seller_id === seller.id,
      );
      const progress = monthlyTargetProgress(
        year,
        month,
        sellerTargets,
        sellerRealized,
        archivedTargetPeriods.has(seller.id)
          ? null
          : (legacyBySeller.get(seller.id) ?? null),
      );
      const wonContracts = sellerRealized.reduce(
        (sum, value) => sum + Number(value.won_contracts || 0),
        0,
      );
      return {
        id: sellerTargets[0]?.id || null,
        seller_id: seller.id,
        seller_name: seller.name,
        seller_email: seller.email,
        seller_avatar_updated_at: seller.avatar_updated_at || null,
        commercial_area: seller.commercial_area!,
        commercial_areas: profileAreas(seller),
        year,
        month,
        amount: progress.total_revenue_target,
        has_target: progress.revenue_target_defined,
        version: null,
        realized: progress.total_revenue_realized,
        won_contracts: wonContracts,
        attainment:
          progress.revenue_target_defined && progress.total_revenue_target > 0
            ? (progress.total_revenue_realized /
                progress.total_revenue_target) *
              100
            : null,
        targets: progress,
        performance: [],
      };
    });
    const summarize = (
      scope: TargetPerformanceScope,
    ): TargetPerformanceSummary => {
      const segment = scope === 'GERAL' ? null : scope;
      const realizedRows = segment
        ? realized.filter((row) => row.segment === segment)
        : realized;
      const wonContracts = realizedRows.reduce(
        (sum, row) => sum + Number(row.won_contracts || 0),
        0,
      );
      const lostContracts = realizedRows.reduce(
        (sum, row) => sum + Number(row.lost_contracts || 0),
        0,
      );
      const rowTargets = mappedRows.map((row) => {
        if (!segment)
          return { defined: row.has_target, amount: row.amount };
        const progress =
          segment === 'FORMATURA'
            ? row.targets!.formatura
            : row.targets!.corporate_social;
        return {
          defined: progress.revenue.target !== null,
          amount: progress.revenue.target || 0,
        };
      });
      return {
        team_target: rowTargets.reduce((sum, row) => sum + row.amount, 0),
        target_defined: rowTargets.some((row) => row.defined),
        total_sold: realizedRows.reduce(
          (sum, row) => sum + money(row.revenue_realized),
          0,
        ),
        won_contracts: wonContracts,
        lost_contracts: lostContracts,
        conversion_rate:
          wonContracts + lostContracts > 0
            ? (wonContracts / (wonContracts + lostContracts)) * 100
            : 0,
      };
    };
    return {
      rows: mappedRows,
      segment_summaries: {
        GERAL: summarize('GERAL'),
        FORMATURA: summarize('FORMATURA'),
        CORPORATIVO_SOCIAL: summarize('CORPORATIVO_SOCIAL'),
      },
    };
  });
  const performance = await evaluatePerformanceAlerts(
    user,
    targetData.rows,
    year,
    month,
  );
  targetData.rows.forEach((row) => {
    row.performance = performance.get(row.seller_id) || [];
  });
  const summary = await commercialSummary(
    user,
    new URLSearchParams({
      mode: 'month',
      year: String(year),
      month: String(month),
    }),
  );
  return { year, month, closed: to <= today, ...targetData, summary };
}

export async function saveTarget(
  user: Profile,
  sellerId: string,
  input: unknown,
) {
  requireAdmin(user);
  z.uuid().parse(sellerId);
  const data = targetSchema.parse(input);
  return asUser(user, async (tx) => {
    const seller = (
      await tx.query<Profile>(
        "SELECT id FROM profiles WHERE id=$1 AND role='VENDEDOR' AND active AND status='ATIVO'",
        [sellerId],
      )
    ).rows[0];
    if (!seller) throw new HttpError(400, 'Vendedor ativo não encontrado.');
    const previous = (
      await tx.query<{
        id: string;
        segment: TargetSegment;
        version: number;
        archived_at: string | null;
      }>(
        `SELECT id,segment,version,archived_at FROM sales_target_segments
         WHERE seller_id=$1 AND year=$2 AND month=$3
         ORDER BY segment FOR UPDATE`,
        [sellerId, data.year, data.month],
      )
    ).rows;
    const bySegment = new Map(previous.map((row) => [row.segment, row]));
    // Atualiza somente as áreas enviadas; nunca altera a meta da outra área.
    const submitted = [
      ...(data.formatura ? [{
        segment: 'FORMATURA' as const,
        revenueTarget: data.formatura.revenue_target,
        adhesionsTarget: data.formatura.adhesions_target,
        contractsTarget: data.formatura.contracts_target,
        version: data.formatura.version,
      }] : []),
      ...(data.corporate_social ? [{
        segment: 'CORPORATIVO_SOCIAL' as const,
        revenueTarget: data.corporate_social.revenue_target,
        adhesionsTarget: null,
        contractsTarget: null,
        version: data.corporate_social.version,
      }] : []),
    ];
    for (const target of submitted) {
      const existing = bySegment.get(target.segment);
      if (
        existing &&
        existing.archived_at === null &&
        target.version !== existing.version
      )
        throw new HttpError(
          409,
          'Estas metas foram atualizadas por outra pessoa. Atualize a página.',
          { code: 'STALE_VERSION' },
        );
    }
    const result: unknown[] = [];
    for (const target of submitted) {
      const existing = bySegment.get(target.segment);
      const saved = existing
        ? await tx.query(
            `UPDATE sales_target_segments
             SET revenue_target=$1,adhesions_target=$2,contracts_target=$3,
                 archived_at=NULL,archived_by=NULL
             WHERE id=$4
             RETURNING id,seller_id,year,month,segment,
                       revenue_target::float8 AS revenue_target,
                       adhesions_target,contracts_target,version,updated_at`,
            [
              target.revenueTarget,
              target.adhesionsTarget,
              target.contractsTarget,
              existing.id,
            ],
          )
        : await tx.query(
            `INSERT INTO sales_target_segments(
               seller_id,year,month,segment,revenue_target,
               adhesions_target,contracts_target,created_by
             ) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
             RETURNING id,seller_id,year,month,segment,
                       revenue_target::float8 AS revenue_target,
                       adhesions_target,contracts_target,version,updated_at`,
            [
              sellerId,
              data.year,
              data.month,
              target.segment,
              target.revenueTarget,
              target.adhesionsTarget,
              target.contractsTarget,
              user.id,
            ],
          );
      result.push(saved.rows[0]);
    }
    return { year: data.year, month: data.month, targets: result };
  });
}

export async function archiveTargets(
  user: Profile,
  sellerId: string,
  input: unknown,
) {
  requireAdmin(user);
  z.uuid().parse(sellerId);
  const data = archiveTargetSchema.parse(input);
  return asUser(user, async (tx) => {
    const seller = (
      await tx.query<Profile>(
        "SELECT id,name FROM profiles WHERE id=$1 AND role='VENDEDOR' AND active AND status='ATIVO'",
        [sellerId],
      )
    ).rows[0];
    if (!seller) throw new HttpError(400, 'Vendedor ativo não encontrado.');
    const rows = (
      await tx.query<{
        id: string;
        segment: TargetSegment;
        version: number;
      }>(
        `SELECT id,segment,version FROM sales_target_segments
         WHERE seller_id=$1 AND year=$2 AND month=$3 AND archived_at IS NULL
         ORDER BY segment FOR UPDATE`,
        [sellerId, data.year, data.month],
      )
    ).rows;
    if (!rows.length)
      throw new HttpError(404, 'Não há metas ativas neste período.');
    const expected = {
      FORMATURA: data.versions.formatura,
      CORPORATIVO_SOCIAL: data.versions.corporate_social,
    } as const;
    if (rows.some((row) => row.version !== expected[row.segment]))
      throw new HttpError(
        409,
        'Estas metas foram atualizadas por outra pessoa. Atualize a página.',
        { code: 'STALE_VERSION' },
      );
    const archived = await tx.query<{ id: string }>(
      `UPDATE sales_target_segments
       SET archived_at=now(),archived_by=$1
       WHERE seller_id=$2 AND year=$3 AND month=$4 AND archived_at IS NULL
       RETURNING id`,
      [user.id, sellerId, data.year, data.month],
    );
    return {
      seller_id: sellerId,
      year: data.year,
      month: data.month,
      archived: archived.rows.length,
    };
  });
}

async function readAlertSettings(tx: Db): Promise<PerformanceAlertSettings> {
  const settings = (
    await tx.query<AlertSettingsRow>(
      `SELECT enabled,starts_on_day,on_track_min::float8 AS on_track_min,
              attention_min::float8 AS attention_min,updated_at,updated_by
       FROM performance_alert_settings WHERE singleton=true`,
    )
  ).rows[0];
  if (!settings)
    throw new HttpError(500, 'A configuração de alertas não foi encontrada.');
  const monitors = (
    await tx.query<{ segment: TargetSegment; metric: PerformanceAlertMetric; enabled: boolean }>(
      `SELECT segment,metric,enabled FROM performance_alert_monitors
       ORDER BY segment,metric`,
    )
  ).rows;
  return { ...settings, monitors };
}

type AlertCandidate = {
  seller_id: string;
  target_id: string | null;
  segment: TargetSegment;
  metric: PerformanceAlertMetric;
  target: number | null;
  realized: number | null;
  attainment: number | null;
};

function alertCandidates(row: SalesTarget): AlertCandidate[] {
  const formatura = row.targets?.formatura;
  const corporateSocial = row.targets?.corporate_social;
  return [
    {
      seller_id: row.seller_id,
      target_id: formatura?.id || null,
      segment: 'FORMATURA',
      metric: 'FATURAMENTO',
      target: formatura?.revenue.target ?? null,
      realized: formatura?.revenue.realized ?? null,
      attainment: formatura?.revenue.attainment ?? null,
    },
    {
      seller_id: row.seller_id,
      target_id: formatura?.id || null,
      segment: 'FORMATURA',
      metric: 'CONTRATOS',
      target: formatura?.contracts?.target ?? null,
      realized: formatura?.contracts?.realized ?? null,
      attainment: formatura?.contracts?.attainment ?? null,
    },
    {
      seller_id: row.seller_id,
      target_id: corporateSocial?.id || null,
      segment: 'CORPORATIVO_SOCIAL',
      metric: 'FATURAMENTO',
      target: corporateSocial?.revenue.target ?? null,
      realized: corporateSocial?.revenue.realized ?? null,
      attainment: corporateSocial?.revenue.attainment ?? null,
    },
  ];
}

function alertKey(candidate: Pick<AlertCandidate, 'seller_id' | 'segment' | 'metric'>) {
  return `${candidate.seller_id}:${candidate.segment}:${candidate.metric}`;
}

function classifyPerformance(
  candidate: AlertCandidate,
  settings: PerformanceAlertSettings,
  currentPeriod: boolean,
  currentDay: number,
  expectedAttainment: number | null,
): AlertCandidate &
  Omit<PerformanceMetricEvaluation, 'active_alert' | 'released_alert'> {
  const monitored = settings.monitors.some(
    (monitor) =>
      monitor.enabled &&
      monitor.segment === candidate.segment &&
      monitor.metric === candidate.metric,
  );
  if (candidate.target === null || candidate.target <= 0)
    return {
      ...candidate,
      status: 'META_NAO_DEFINIDA',
      expected_attainment: null,
      rhythm_percent: null,
    };
  if (candidate.attainment !== null && candidate.attainment >= 100)
    return {
      ...candidate,
      status: 'META_ALCANCADA',
      expected_attainment: expectedAttainment,
      rhythm_percent: null,
    };
  if (
    !currentPeriod ||
    !settings.enabled ||
    !monitored ||
    currentDay < settings.starts_on_day ||
    expectedAttainment === null ||
    expectedAttainment <= 0 ||
    candidate.attainment === null
  )
    return {
      ...candidate,
      status: 'NAO_AVALIADO',
      expected_attainment: currentPeriod ? expectedAttainment : null,
      rhythm_percent: null,
    };
  const rhythmPercent = (candidate.attainment / expectedAttainment) * 100;
  const status: PerformanceStatus =
    rhythmPercent >= settings.on_track_min
      ? 'NO_RITMO'
      : rhythmPercent >= settings.attention_min
        ? 'ATENCAO'
        : 'CRITICO';
  return {
    ...candidate,
    status,
    expected_attainment: expectedAttainment,
    rhythm_percent: rhythmPercent,
  };
}

type PerformanceNotificationEvent =
  | 'ATENCAO'
  | 'CRITICO'
  | 'META_ALCANCADA';

function performanceNotificationContent(
  evaluation: AlertCandidate,
  event: PerformanceNotificationEvent,
) {
  const segment =
    evaluation.segment === 'FORMATURA' ? 'Formatura' : 'Corporativo / Social';
  const metric =
    evaluation.metric === 'FATURAMENTO' ? 'faturamento' : 'contratos';
  const realized = evaluation.realized ?? 0;
  const target = evaluation.target ?? 0;
  const missing = Math.max(target - realized, 0);
  const percentage = new Intl.NumberFormat('pt-BR', {
    maximumFractionDigits: 1,
  }).format(evaluation.attainment ?? 0);
  const detail =
    evaluation.metric === 'FATURAMENTO'
      ? `Realizado ${formatCurrency(realized)} de ${formatCurrency(target)} (${percentage}%). Faltam ${formatCurrency(missing)}.`
      : `Realizados ${realized} de ${target} contratos (${percentage}%). Faltam ${missing} contratos.`;
  if (event === 'META_ALCANCADA')
    return {
      title: 'Meta alcançada!',
      body: `Você atingiu sua meta de ${metric} de ${segment} neste mês. ${detail}`,
    };
  if (event === 'CRITICO')
    return {
      title: 'Sua meta precisa de atenção',
      body: `Seu desempenho em ${metric} de ${segment} está em nível crítico em relação ao ritmo esperado deste mês. ${detail}`,
    };
  return {
    title: `Atenção à sua meta de ${metric}`,
    body: `Seu ${metric} de ${segment} está abaixo do ritmo necessário para atingir a meta deste mês. ${detail}`,
  };
}

async function createPerformanceNotification(
  tx: Db,
  alertId: string,
  evaluation: AlertCandidate,
  event: PerformanceNotificationEvent,
) {
  const content = performanceNotificationContent(evaluation, event);
  await tx.query(
    `SELECT master_internal.create_performance_alert_notification($1,$2,$3,$4)`,
    [alertId, event, content.title, content.body],
  );
}

export async function evaluatePerformanceAlerts(
  user: Profile,
  rows: SalesTarget[],
  year: number,
  month: number,
  asOf = new Date(),
) {
  const currentKey = dateKey(asOf).slice(0, 7);
  const periodKey = `${year}-${String(month).padStart(2, '0')}`;
  const currentPeriod = periodKey === currentKey;
  const currentDay = Number(dateKey(asOf).slice(8, 10));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const expectedAttainment = currentPeriod
    ? (currentDay / daysInMonth) * 100
    : null;
  return asUser(user, async (tx) => {
    const settings = await readAlertSettings(tx);
    const candidates = rows.flatMap(alertCandidates);
    const existing = (
      await tx.query<PerformanceMetricAlert>(
        `SELECT id,seller_id,target_id,year,month,segment,metric,origin_status,
                origin_attainment::float8 AS origin_attainment,entered_at,active,
                released_at,released_by,resolution
         FROM performance_metric_alerts WHERE year=$1 AND month=$2`,
        [year, month],
      )
    ).rows;
    const alertsByKey = new Map<string, PerformanceMetricAlert[]>();
    for (const alert of existing) {
      const key = alertKey(alert);
      alertsByKey.set(key, [...(alertsByKey.get(key) || []), alert]);
    }
    const evaluations = candidates.map((candidate) =>
      classifyPerformance(
        candidate,
        settings,
        currentPeriod,
        currentDay,
        expectedAttainment,
      ),
    );
    for (const evaluation of evaluations) {
      const key = alertKey(evaluation);
      const history = alertsByKey.get(key) || [];
      const active = history.find((alert) => alert.active);
      if (currentPeriod && active && evaluation.status === 'META_ALCANCADA') {
        const closed = await tx.query<{ id: string }>(
          `UPDATE performance_metric_alerts
           SET active=false,released_at=now(),released_by=NULL,
               resolution='ATINGIU_META'
           WHERE id=$1 AND active
           RETURNING id`,
          [active.id],
        );
        if (closed.rows[0])
          await createPerformanceNotification(
            tx,
            active.id,
            evaluation,
            'META_ALCANCADA',
          );
      } else if (
        !active &&
        currentPeriod &&
        (evaluation.status === 'ATENCAO' || evaluation.status === 'CRITICO') &&
        !history.some(
          (alert) => alert.resolution === 'LIBERADO_MANUALMENTE',
        )
      ) {
        const created = (
          await tx.query<{ id: string }>(
            `INSERT INTO performance_metric_alerts(
               seller_id,target_id,year,month,segment,metric,origin_status,origin_attainment
             ) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT DO NOTHING
             RETURNING id`,
            [
              evaluation.seller_id,
              evaluation.target_id,
              year,
              month,
              evaluation.segment,
              evaluation.metric,
              evaluation.status,
              evaluation.attainment || 0,
            ],
          )
        ).rows[0];
        if (created)
          await createPerformanceNotification(
            tx,
            created.id,
            evaluation,
            evaluation.status,
          );
      } else if (active && evaluation.status === 'CRITICO') {
        await createPerformanceNotification(
          tx,
          active.id,
          evaluation,
          'CRITICO',
        );
      } else if (
        active &&
        active.origin_status === 'ATENCAO' &&
        evaluation.status === 'ATENCAO'
      ) {
        await createPerformanceNotification(
          tx,
          active.id,
          evaluation,
          'ATENCAO',
        );
      }
    }
    const activeAlerts = (
      await tx.query<PerformanceMetricAlert>(
        `SELECT id,seller_id,target_id,year,month,segment,metric,origin_status,
                origin_attainment::float8 AS origin_attainment,entered_at,active,
                released_at,released_by,resolution
         FROM performance_metric_alerts
         WHERE year=$1 AND month=$2 AND active`,
        [year, month],
      )
    ).rows;
    const activeByKey = new Map(activeAlerts.map((alert) => [alertKey(alert), alert]));
    const releasedByKey = new Map<string, PerformanceMetricAlert>();
    for (const alert of existing) {
      if (alert.active || alert.resolution !== 'LIBERADO_MANUALMENTE') continue;
      const key = alertKey(alert);
      const current = releasedByKey.get(key);
      if (
        !current ||
        new Date(alert.released_at || alert.entered_at).getTime() >
          new Date(current.released_at || current.entered_at).getTime()
      )
        releasedByKey.set(key, alert);
    }
    const bySeller = new Map<string, PerformanceMetricEvaluation[]>();
    for (const evaluation of evaluations) {
      const key = alertKey(evaluation);
      const value: PerformanceMetricEvaluation = {
        ...evaluation,
        active_alert: activeByKey.get(key) || null,
        released_alert: releasedByKey.get(key) || null,
      };
      bySeller.set(evaluation.seller_id, [
        ...(bySeller.get(evaluation.seller_id) || []),
        value,
      ]);
    }
    return bySeller;
  });
}

export async function getPerformanceAlertSettings(user: Profile) {
  requireAdmin(user);
  return asUser(user, readAlertSettings);
}

export async function savePerformanceAlertSettings(
  user: Profile,
  input: unknown,
) {
  requireAdmin(user);
  const data = alertSettingsSchema.parse(input);
  return asUser(user, async (tx) => {
    await tx.query(
      `UPDATE performance_alert_settings
       SET enabled=$1,starts_on_day=$2,on_track_min=$3,attention_min=$4,
           updated_by=$5,updated_at=now()
       WHERE singleton=true`,
      [
        data.enabled,
        data.starts_on_day,
        data.on_track_min,
        data.attention_min,
        user.id,
      ],
    );
    for (const monitor of data.monitors)
      await tx.query(
        `UPDATE performance_alert_monitors
         SET enabled=$1,updated_by=$2,updated_at=now()
         WHERE segment=$3 AND metric=$4`,
        [monitor.enabled, user.id, monitor.segment, monitor.metric],
      );
    return readAlertSettings(tx);
  });
}

export async function listPerformanceAlerts(
  user: Profile,
  sellerId?: string | null,
) {
  if (sellerId) z.uuid().parse(sellerId);
  if (user.role !== 'ADMIN' && sellerId && sellerId !== user.id)
    throw new HttpError(403, 'Você só pode consultar os próprios alertas.');
  return asUser(user, async (tx) =>
    (
      await tx.query<PerformanceMetricAlert>(
        `SELECT id,seller_id,target_id,year,month,segment,metric,origin_status,
                origin_attainment::float8 AS origin_attainment,entered_at,active,
                released_at,released_by,resolution
         FROM performance_metric_alerts
         WHERE ($1::uuid IS NULL OR seller_id=$1)
         ORDER BY active DESC,entered_at DESC`,
        [user.role === 'ADMIN' ? (sellerId || null) : user.id],
      )
    ).rows,
  );
}

export async function releasePerformanceAlert(user: Profile, alertId: string) {
  requireAdmin(user);
  z.uuid().parse(alertId);
  return asUser(user, async (tx) => {
    const row = (
      await tx.query<PerformanceMetricAlert>(
        `UPDATE performance_metric_alerts
         SET active=false,released_at=now(),released_by=$1,
             resolution='LIBERADO_MANUALMENTE'
         WHERE id=$2 AND active
         RETURNING id,seller_id,target_id,year,month,segment,metric,origin_status,
                   origin_attainment::float8 AS origin_attainment,entered_at,active,
                   released_at,released_by,resolution`,
        [user.id, alertId],
      )
    ).rows[0];
    if (!row) throw new HttpError(404, 'Alerta ativo não encontrado.');
    return row;
  });
}

export async function reactivatePerformanceAlert(
  user: Profile,
  alertId: string,
) {
  requireAdmin(user);
  z.uuid().parse(alertId);
  return asUser(user, async (tx) => {
    const row = (
      await tx.query<PerformanceMetricAlert>(
        `UPDATE performance_metric_alerts
         SET active=true,released_at=NULL,released_by=NULL,resolution=NULL
         WHERE id=$1 AND NOT active AND resolution='LIBERADO_MANUALMENTE'
         RETURNING id,seller_id,target_id,year,month,segment,metric,origin_status,
                   origin_attainment::float8 AS origin_attainment,entered_at,active,
                   released_at,released_by,resolution`,
        [alertId],
      )
    ).rows[0];
    if (!row)
      throw new HttpError(404, 'Alerta liberado manualmente não encontrado.');
    return row;
  });
}

export async function targetHistory(user: Profile, sellerId: string) {
  z.uuid().parse(sellerId);
  if (user.role !== 'ADMIN' && user.id !== sellerId)
    throw new HttpError(403, 'Você só pode consultar suas próprias metas.');
  return asUser(
    user,
    async (tx) =>
      (
        await tx.query<TargetHistory>(
          `SELECT * FROM (
             SELECT id,actor_name,changes,created_at,year,month,
                    segment,'SEGMENTED'::text AS source,action
             FROM sales_target_segment_history WHERE seller_id=$1
             UNION ALL
             SELECT id,actor_name,changes,created_at,year,month,
                    NULL::text AS segment,'LEGACY'::text AS source,NULL::text AS action
             FROM sales_target_history WHERE seller_id=$1
           ) history
           ORDER BY created_at DESC LIMIT 100`,
          [sellerId],
        )
      ).rows,
  );
}

export async function commercialSummary(
  user: Profile,
  params: URLSearchParams,
): Promise<CommercialSummary> {
  const period = periodFrom(params);
  if (user.role !== 'ADMIN' && period.owner && period.owner !== user.id)
    throw new HttpError(
      403,
      'Você só pode consultar seus próprios resultados.',
    );
  return asUser(user, async (tx) => {
    const conditions = [
      'a.is_opportunity',
      'a.deleted_at IS NULL',
      "p.role IN ('VENDEDOR','ADMIN')",
      "a.opportunity_stage IN ('GANHO','PERDA')",
      "a.opportunity_closed_at >= ($1::date::timestamp AT TIME ZONE 'America/Sao_Paulo')",
      "a.opportunity_closed_at < ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')",
    ];
    const values: unknown[] = [period.from, period.to];
    const add = (condition: string, value: unknown) => {
      values.push(value);
      conditions.push(condition.replaceAll('?', `$${values.length}`));
    };
    if (period.owner) add('a.owner_id=?', period.owner);
    if (period.category) add('a.category=?', period.category);
    if (period.group === 'FORMATURA') conditions.push("a.category='Formatura'");
    if (period.group === 'CORPORATIVO_SOCIAL')
      conditions.push(
        "a.category IN ('Corporativo','Casamento','Batizado','Aniversário')",
      );
    if (period.q)
      add(
        '(a.client ILIKE ? OR a.phone ILIKE ? OR p.name ILIKE ?)',
        `%${period.q}%`,
      );
    const opportunities = (
      await tx.query<Appointment>(
        `SELECT a.*,a.opportunity_value::float8 AS opportunity_value,p.name AS owner_name
         FROM appointments a JOIN profiles p ON p.id=a.owner_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY a.opportunity_closed_at DESC,a.id`,
        values,
      )
    ).rows.map(normalizeAppointment);
    const sellers = (
      await tx.query<Profile>(
        `SELECT p.id,p.name,p.email,p.commercial_area,
         (SELECT photo.updated_at FROM profile_photos photo WHERE photo.profile_id=p.id) AS avatar_updated_at,
         ARRAY(SELECT pa.area FROM profile_commercial_areas pa WHERE pa.profile_id=p.id ORDER BY pa.area) AS commercial_areas
         FROM profiles p WHERE p.role='VENDEDOR' AND p.active AND p.status='ATIVO' ORDER BY p.name`,
      )
    ).rows.filter(
      (seller) =>
        (!period.owner || seller.id === period.owner) &&
        (!period.category ||
          profileAreas(seller).some(
            (area) =>
              (
                ({
                  FORMATURA: 'Formatura',
                  BATIZADO: 'Batizado',
                  CASAMENTO: 'Casamento',
                  CORPORATIVO: 'Corporativo',
                  ANIVERSARIO: 'Aniversário',
                }) as Record<string, string>
              )[area] === period.category,
          )),
    );
    const segmentTargets = (
      await tx.query<SegmentTargetRow>(
        `SELECT id,seller_id,year,month,segment,revenue_target,
                adhesions_target,contracts_target,version,archived_at
         FROM sales_target_segments
         WHERE archived_at IS NULL
           AND make_date(year,month,1) < $2::date
           AND (make_date(year,month,1) + interval '1 month')::date > $1::date`,
        [period.from, period.to],
      )
    ).rows.filter((target) =>
      sellers.some((seller) => seller.id === target.seller_id),
    );
    const archivedTargetPeriods = new Set(
      (
        await tx.query<{
          seller_id: string;
          year: number;
          month: number;
        }>(
          `SELECT DISTINCT seller_id,year,month FROM (
             SELECT DISTINCT ON (seller_id,year,month,segment)
                    seller_id,year,month,segment,action
             FROM sales_target_segment_history
             WHERE make_date(year,month,1) < $2::date
               AND (make_date(year,month,1) + interval '1 month')::date > $1::date
               AND action IS NOT NULL
             ORDER BY seller_id,year,month,segment,created_at DESC,id DESC
           ) latest
           WHERE action='ARQUIVAMENTO'`,
          [period.from, period.to],
        )
      ).rows.map((row) => `${row.seller_id}:${row.year}:${row.month}`),
    );
    const legacyTargets = (
      await tx.query<{
        seller_id: string;
        year: number;
        month: number;
        amount: unknown;
      }>(
        `SELECT seller_id,year,month,amount FROM sales_targets
         WHERE make_date(year,month,1) < $2::date
           AND (make_date(year,month,1) + interval '1 month')::date > $1::date`,
        [period.from, period.to],
      )
    ).rows.filter((target) =>
      sellers.some((seller) => seller.id === target.seller_id),
    );
    const targetKeys = new Set([
      ...segmentTargets.map(
        (row) => `${row.seller_id}:${row.year}:${row.month}`,
      ),
      ...legacyTargets.map(
        (row) => `${row.seller_id}:${row.year}:${row.month}`,
      ),
    ]);
    const selectedSegment =
      period.group && period.group !== 'GERAL'
        ? period.group
        : period.category
          ? segmentForCategory(period.category)
          : null;
    const targets = [...targetKeys]
      .map((key) => {
        const [sellerId, yearValue, monthValue] = key.split(':');
        const rows = segmentTargets.filter(
          (row) =>
            row.seller_id === sellerId &&
            row.year === Number(yearValue) &&
            row.month === Number(monthValue),
        );
        if (rows.length) {
          const selected = selectedSegment
            ? rows.filter((row) => row.segment === selectedSegment)
            : rows;
          return selected.length
            ? {
                seller_id: sellerId,
                year: Number(yearValue),
                month: Number(monthValue),
                amount: selected.reduce(
                  (sum, row) => sum + money(row.revenue_target),
                  0,
                ),
              }
            : null;
        }
        if (archivedTargetPeriods.has(key)) return null;
        if (period.group && period.group !== 'GERAL') return null;
        const legacy = legacyTargets.find(
          (row) =>
            row.seller_id === sellerId &&
            row.year === Number(yearValue) &&
            row.month === Number(monthValue),
        );
        return legacy
          ? {
              seller_id: sellerId,
              year: Number(yearValue),
              month: Number(monthValue),
              amount: money(legacy.amount),
            }
          : null;
      })
      .filter((target): target is NonNullable<typeof target> => !!target);
    const targetValue = (target: (typeof targets)[number]) => {
      const monthStart = `${target.year}-${String(target.month).padStart(2, '0')}-01`;
      const monthEnd = addMonths(monthStart, 1);
      const overlapStart = period.from > monthStart ? period.from : monthStart;
      const overlapEnd = period.to < monthEnd ? period.to : monthEnd;
      const overlapDays = Math.max(0, daysBetween(overlapStart, overlapEnd));
      const monthDays = daysBetween(monthStart, monthEnd);
      return target.amount * (overlapDays / monthDays);
    };
    const won = opportunities.filter(
      (row) => row.opportunity_stage === 'GANHO',
    );
    const totalSold = won.reduce(
      (sum, row) => sum + money(row.opportunity_value),
      0,
    );
    const teamTarget = targets.reduce(
      (sum, target) => sum + targetValue(target),
      0,
    );
    const ranking: SalesTarget[] = sellers
      .map((seller) => {
        const sellerTargets = targets.filter(
          (target) => target.seller_id === seller.id,
        );
        const amount = sellerTargets.reduce(
          (sum, target) => sum + targetValue(target),
          0,
        );
        const sellerSales = won.filter((row) => row.owner_id === seller.id);
        const realized = sellerSales.reduce(
          (sum, row) => sum + money(row.opportunity_value),
          0,
        );
        return {
          id: null,
          seller_id: seller.id,
          seller_name: seller.name,
          seller_email: seller.email,
          seller_avatar_updated_at: seller.avatar_updated_at || null,
          commercial_area: seller.commercial_area!,
          commercial_areas: profileAreas(seller),
          year: Number(period.from.slice(0, 4)),
          month: Number(period.from.slice(5, 7)),
          amount,
          has_target: sellerTargets.length > 0,
          version: null,
          realized,
          won_contracts: sellerSales.length,
          attainment:
            sellerTargets.length && amount > 0
              ? (realized / amount) * 100
              : null,
          targets: null,
          performance: [],
        };
      })
      .sort(
        (a, b) =>
          (b.attainment ?? -1) - (a.attainment ?? -1) ||
          b.realized - a.realized,
      );
    const today = dateKey();
    const containsToday = period.from <= today && today < period.to;
    const elapsed = containsToday
      ? daysBetween(period.from, addDays(today, 1))
      : 0;
    const duration = daysBetween(period.from, period.to);
    const projection =
      containsToday && elapsed > 0 ? (totalSold / elapsed) * duration : null;
    let monthlyTargets: MonthlyTargetProgress | null = null;
    const targetSellerId =
      period.owner || (user.role === 'VENDEDOR' ? user.id : null);
    if (targetSellerId && period.mode === 'month') {
      const personalRealized = (
        await tx.query<SegmentRealizedRow>(
          `SELECT a.owner_id AS seller_id,
                  CASE WHEN a.category='Formatura' THEN 'FORMATURA'
                       ELSE 'CORPORATIVO_SOCIAL' END AS segment,
                  coalesce(sum(a.opportunity_value),0) AS revenue_realized,
                  count(*)::int AS won_contracts
           FROM appointments a
           WHERE a.owner_id=$1 AND a.deleted_at IS NULL AND a.is_opportunity
             AND a.opportunity_stage='GANHO'
             AND a.opportunity_closed_at >= ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
             AND a.opportunity_closed_at < ($3::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
             AND a.category IN ('Formatura','Corporativo','Casamento','Batizado','Aniversário')
           GROUP BY a.owner_id,
                    CASE WHEN a.category='Formatura' THEN 'FORMATURA'
                         ELSE 'CORPORATIVO_SOCIAL' END`,
          [targetSellerId, period.from, period.to],
        )
      ).rows;
      const personalSegments = segmentTargets.filter(
        (row) => row.seller_id === targetSellerId,
      );
      const personalLegacy = legacyTargets.find(
        (row) => row.seller_id === targetSellerId,
      );
      monthlyTargets = monthlyTargetProgress(
        Number(period.from.slice(0, 4)),
        Number(period.from.slice(5, 7)),
        personalSegments,
        personalRealized,
        personalLegacy?.amount ?? null,
      );
    }
    return {
      scope: user.role === 'ADMIN' ? 'TEAM' : 'PERSONAL',
      period: {
        from: period.from,
        to: addDays(period.to, -1),
        label: period.label,
        closed: period.closed,
      },
      total_sold: totalSold,
      average_ticket: won.length ? totalSold / won.length : 0,
      won_contracts: won.length,
      team_target: teamTarget,
      target_defined: targets.length > 0,
      conversion_rate: opportunities.length
        ? (won.length / opportunities.length) * 100
        : 0,
      projection,
      active_sellers: user.role === 'ADMIN' ? sellers.length : 0,
      opportunities: opportunities.length,
      sales: won,
      ranking: user.role === 'ADMIN' ? ranking : [],
      monthly_targets: monthlyTargets,
    };
  });
}

function daysBetween(from: string, to: string) {
  return Math.round(
    (new Date(`${to}T12:00:00Z`).getTime() -
      new Date(`${from}T12:00:00Z`).getTime()) /
      86400000,
  );
}
