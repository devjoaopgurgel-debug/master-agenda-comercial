import { z } from 'zod';
import { asUser } from './db';
import { requireAdmin } from './auth';
import { HttpError } from './security';
import {
  CATEGORIES,
  opportunityStageSchema,
  dateKey,
  profileAreas,
  type Appointment,
  type CommercialSummary,
  type Profile,
  type SalesTarget,
  type TargetHistory,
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
    q: z.string().trim().max(150).optional(),
  })
  .strict();

const targetSchema = z
  .object({
    year: z.number().int().min(2020).max(2200),
    month: z.number().int().min(1).max(12),
    amount: z.number().min(0).max(999999999999.99),
    version: z.number().int().positive().nullable().optional(),
  })
  .strict();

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
  const rows = await asUser(user, async (tx) => {
    const sellers = (
      await tx.query<Profile>(
        `SELECT p.id,p.name,p.email,p.commercial_area,
         ARRAY(SELECT pa.area FROM profile_commercial_areas pa WHERE pa.profile_id=p.id ORDER BY pa.area) AS commercial_areas
         FROM profiles p WHERE p.role='VENDEDOR' AND p.active AND p.status='ATIVO' ORDER BY p.name`,
      )
    ).rows;
    const targets = (
      await tx.query<{
        id: string;
        seller_id: string;
        amount: unknown;
        version: number;
      }>(
        'SELECT id,seller_id,amount,version FROM sales_targets WHERE year=$1 AND month=$2',
        [year, month],
      )
    ).rows;
    const realized = (
      await tx.query<{
        seller_id: string;
        realized: unknown;
        won_contracts: number;
      }>(
        `SELECT a.owner_id AS seller_id,
                coalesce(sum(a.opportunity_value),0) AS realized,
                count(*)::int AS won_contracts
         FROM appointments a JOIN profiles p ON p.id=a.owner_id AND p.role='VENDEDOR'
         WHERE a.deleted_at IS NULL AND a.is_opportunity AND a.opportunity_stage='GANHO'
           AND opportunity_closed_at >= $1::date
           AND opportunity_closed_at < $2::date
         GROUP BY a.owner_id`,
        [from, to],
      )
    ).rows;
    const byTarget = new Map(
      targets.map((target) => [target.seller_id, target]),
    );
    const byRealized = new Map(
      realized.map((value) => [value.seller_id, value]),
    );
    return sellers.map((seller): SalesTarget => {
      const target = byTarget.get(seller.id);
      const result = byRealized.get(seller.id);
      const amount = money(target?.amount);
      const sold = money(result?.realized);
      return {
        id: target?.id || null,
        seller_id: seller.id,
        seller_name: seller.name,
        seller_email: seller.email,
        commercial_area: seller.commercial_area!,
        commercial_areas: profileAreas(seller),
        year,
        month,
        amount,
        has_target: !!target,
        version: target?.version || null,
        realized: sold,
        won_contracts: Number(result?.won_contracts || 0),
        attainment: target && amount > 0 ? (sold / amount) * 100 : null,
      };
    });
  });
  const summary = await commercialSummary(
    user,
    new URLSearchParams({
      mode: 'month',
      year: String(year),
      month: String(month),
    }),
  );
  return { year, month, closed: to <= today, rows, summary };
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
      await tx.query<{ id: string; version: number }>(
        'SELECT id,version FROM sales_targets WHERE seller_id=$1 AND year=$2 AND month=$3 FOR UPDATE',
        [sellerId, data.year, data.month],
      )
    ).rows[0];
    if (previous && data.version !== previous.version)
      throw new HttpError(
        409,
        'Esta meta foi atualizada por outra pessoa. Atualize a página.',
        { code: 'STALE_VERSION' },
      );
    const result = previous
      ? await tx.query(
          'UPDATE sales_targets SET amount=$1 WHERE id=$2 RETURNING id,seller_id,year,month,amount::float8 AS amount,version,updated_at',
          [data.amount, previous.id],
        )
      : await tx.query(
          'INSERT INTO sales_targets(seller_id,year,month,amount,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,seller_id,year,month,amount::float8 AS amount,version,updated_at',
          [sellerId, data.year, data.month, data.amount, user.id],
        );
    return result.rows[0];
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
          `SELECT id,actor_name,changes,created_at,year,month
           FROM sales_target_history WHERE seller_id=$1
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
      "p.role='VENDEDOR'",
      "a.opportunity_stage IN ('GANHO','PERDA')",
      'a.opportunity_closed_at >= $1::date',
      'a.opportunity_closed_at < $2::date',
    ];
    const values: unknown[] = [period.from, period.to];
    const add = (condition: string, value: unknown) => {
      values.push(value);
      conditions.push(condition.replaceAll('?', `$${values.length}`));
    };
    if (period.owner) add('a.owner_id=?', period.owner);
    if (period.category) add('a.category=?', period.category);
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
    const targets = (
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
    const targetValue = (target: (typeof targets)[number]) => {
      const monthStart = `${target.year}-${String(target.month).padStart(2, '0')}-01`;
      const monthEnd = addMonths(monthStart, 1);
      const overlapStart = period.from > monthStart ? period.from : monthStart;
      const overlapEnd = period.to < monthEnd ? period.to : monthEnd;
      const overlapDays = Math.max(0, daysBetween(overlapStart, overlapEnd));
      const monthDays = daysBetween(monthStart, monthEnd);
      return money(target.amount) * (overlapDays / monthDays);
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
