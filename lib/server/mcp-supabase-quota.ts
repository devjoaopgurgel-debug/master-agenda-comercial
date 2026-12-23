import { z } from 'zod';
import { readLimited } from './mcp-local-transport';

export const freeQuotaThresholds = {
  invocations: 350_000,
  egress: 3_500_000_000,
  logs: 700_000_000,
  database: 350_000_000,
} as const;
export type QuotaReading = {
  invocations: number;
  egress: number;
  logs: number;
};

const measures = ['function_invocations', 'egress', 'logs_ingested'] as const;
const quantity = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
const subscription = z.object({
  data: z.object({
    type: z.literal('billing_subscription'),
    id: z.string(),
    attributes: z.object({
      plan: z.object({ id: z.literal('free') }),
      billing_cycle: z.object({
        start: z.iso.datetime({ offset: true }),
        end: z.iso.datetime({ offset: true }),
      }),
    }),
  }),
});
const catalog = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({ unit: z.string(), cycle_aggregation: z.string() }),
    }),
  ),
});
const meterResponse = z.object({
  data: z.object({
    type: z.literal('organization_usage_meter'),
    id: z.string(),
    attributes: z.object({
      start_at: z.iso.datetime({ offset: true }),
      end_at: z.iso.datetime({ offset: true }),
      aggregation: z.literal('sum'),
      summary: z.object({ quantity }),
    }),
  }),
});
export function quotaHasHeadroom(reading: QuotaReading) {
  return (
    Number.isSafeInteger(reading.invocations) &&
    reading.invocations >= 0 &&
    reading.invocations < freeQuotaThresholds.invocations &&
    Number.isSafeInteger(reading.egress) &&
    reading.egress >= 0 &&
    reading.egress < freeQuotaThresholds.egress &&
    Number.isSafeInteger(reading.logs) &&
    reading.logs >= 0 &&
    reading.logs < freeQuotaThresholds.logs
  );
}

// Organization-wide billing read only. The experimental meters fail closed on
// missing data, unit/plan/schema changes, error responses or an invalid cycle.
export async function readSupabaseQuota(
  org: string,
  readToken: string,
  request: typeof fetch = fetch,
  now = new Date(),
): Promise<QuotaReading> {
  if (
    !/^[a-z0-9_-]{1,80}$/.test(org) ||
    !/^[\x21-\x7e]{16,512}$/.test(readToken)
  )
    throw new Error('Configuração de consumo indisponível.');
  const base = 'https://api.supabase.com/v2/organizations/' + org;
  const signal = AbortSignal.timeout(7000);
  async function get(url: string) {
    const response = await request(url, {
      method: 'GET',
      redirect: 'error',
      signal,
      headers: {
        Authorization: 'Bearer ' + readToken,
        Accept: 'application/json',
      },
    });
    try {
      if (
        !response.ok ||
        response.headers.get('content-type')?.split(';')[0] !==
          'application/json'
      )
        throw new Error('Consumo indisponível.');
      return JSON.parse(await readLimited(response)) as unknown;
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }
  const [bill, definitions] = await Promise.all([
    get(base + '/billing/subscription').then((value) =>
      subscription.parse(value),
    ),
    get('https://api.supabase.com/v2/public/usage-meter-catalog').then(
      (value) => catalog.parse(value),
    ),
  ]);
  if (bill.data.id !== org) throw new Error('Organização incompatível.');
  const cycle = bill.data.attributes.billing_cycle;
  const start = Date.parse(cycle.start),
    end = Date.parse(cycle.end),
    at = now.valueOf();
  if (start > at || end <= at || end - start > 32 * 86400000)
    throw new Error('Ciclo incompatível.');
  for (const name of measures) {
    const definition = definitions.data.filter((item) => item.id === name);
    if (
      definition.length !== 1 ||
      definition[0].attributes.cycle_aggregation !== 'sum' ||
      definition[0].attributes.unit !==
        (name === 'function_invocations' ? 'invocation' : 'byte')
    )
      throw new Error('Unidade de consumo incompatível.');
  }
  const query = new URLSearchParams({
    start_at: cycle.start,
    end_at: now.toISOString(),
  });
  const totals = await Promise.all(
    measures.map(async (meter) => {
      const value = meterResponse.parse(
        await get(base + '/usage/meters/' + meter + '?' + query),
      );
      const { attributes } = value.data;
      if (
        value.data.id !== meter ||
        Date.parse(attributes.start_at) !==
          Math.floor(start / 3600000) * 3600000 ||
        Date.parse(attributes.end_at) !== Math.ceil(at / 3600000) * 3600000 ||
        !Number.isSafeInteger(attributes.summary.quantity)
      )
        throw new Error('Consumo incompatível.');
      return attributes.summary.quantity;
    }),
  );
  return { invocations: totals[0], egress: totals[1], logs: totals[2] };
}
