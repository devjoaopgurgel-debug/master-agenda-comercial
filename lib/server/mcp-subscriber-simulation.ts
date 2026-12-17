import { z } from 'zod';

export const subscriberCompany = 210917;
const allowedTools = ['get_subscriber'] as const;
const positiveId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const subscriberInput = z.strictObject({
  subscriber_id: positiveId,
  company_id: z.literal(subscriberCompany),
});
const subscriberOutput = z
  .object({
    id: positiveId,
    assigned_to: z
      .object({ id: positiveId, full_name: z.string() })
      .nullable()
      .optional(),
    is_case_opened: z.boolean(),
    case_close_reason_id: z.number().int().nullable().optional(),
  })
  .transform(({ id, assigned_to, is_case_opened, case_close_reason_id }) => ({
    id,
    assigned_to: assigned_to ? { id: assigned_to.id } : assigned_to,
    is_case_opened,
    case_close_reason_id,
  }));

export type SimulatedSubscriberFixtures = ReadonlyMap<
  number,
  () => unknown
>;

export function requireIsolatedMcpSimulation() {
  if (
    process.env.NODE_ENV !== 'test' ||
    process.env.PGLITE_PATH !== ':memory:' ||
    process.env.DATABASE_URL ||
    process.env.DATABASE_PROVIDER === 'netlify' ||
    process.env.NETLIFY === 'true'
  ) {
    throw new Error('Simulação MCP exige banco de testes isolado em memória.');
  }
}

export function subscriberIdFromDemand(value: string) {
  if (!/^[1-9][0-9]{0,15}$/.test(value)) return null;
  const id = positiveId.safeParse(Number(value));
  return id.success ? id.data : null;
}

// A fixture lookup is the only transport in this module. No raw response escapes it.
export async function simulateSubscriber(
  tool: (typeof allowedTools)[number],
  subscriberId: number,
  fixtures: SimulatedSubscriberFixtures,
) {
  requireIsolatedMcpSimulation();
  const input = subscriberInput.safeParse({
    subscriber_id: subscriberId,
    company_id: subscriberCompany,
  });
  if (!allowedTools.includes(tool) || !input.success)
    return { kind: 'INCOMPATIVEL' } as const;
  const fixture = fixtures.get(input.data.subscriber_id);
  if (!fixture) return { kind: 'INDISPONIVEL' } as const;
  try {
    const result = subscriberOutput.safeParse(await fixture());
    if (!result.success || result.data.id !== input.data.subscriber_id)
      return { kind: 'INCOMPATIVEL' } as const;
    if (result.data.assigned_to === undefined)
      return { kind: 'RESPONSAVEL_OMITIDO' } as const;
    return { kind: 'OBSERVADO', snapshot: result.data } as const;
  } catch {
    return { kind: 'INDISPONIVEL' } as const;
  }
}
