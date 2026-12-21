import { z } from 'zod';
import type { Profile } from '../domain';
import { HttpError } from './security';
import { withSpecialCapability } from './special-access';
import { requireIsolatedMcpSimulation } from './mcp-subscriber-simulation';
import { SimulatedCommercialSource } from './mcp-commercial-simulation';

type Actor = { user: Profile; sessionToken: string };
const mappingInput = z.discriminatedUnion('operation', [
  z
    .object({
      operation: z.literal('CRIAR'),
      externalId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      profileId: z.uuid(),
      confirmExclusive: z.literal(true),
    })
    .strict(),
  z
    .object({
      operation: z.literal('CONFIRMAR'),
      mappingId: z.uuid(),
      externalId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      confirmExclusive: z.literal(true),
    })
    .strict(),
  z
    .object({
      operation: z.enum(['SUSPENDER', 'ENCERRAR']),
      mappingId: z.uuid(),
    })
    .strict(),
]);

// A directory is only fetched by the technical identity, in the fixture
// environment. An incomplete directory cannot authorize a new mapping.
export async function listSimulatedManagers(
  actor: Actor,
  source: SimulatedCommercialSource,
) {
  requireIsolatedMcpSimulation();
  await withSpecialCapability(
    actor.user,
    'technical:mapping',
    async () => undefined,
    actor.sessionToken,
  );
  const managers = new Map<
    number,
    { id: number; name: string | null; eligible: boolean }
  >();
  for (let page = 1; page <= 20; page++) {
    const result = await source.managers(page);
    if (!result) throw new HttpError(503, 'Diretório simulado incompleto.');
    for (const manager of result.rows) {
      if (managers.has(manager.id))
        throw new HttpError(409, 'Diretório simulado ambíguo.');
      managers.set(manager.id, manager);
    }
    if (!result.hasNext) return [...managers.values()];
  }
  throw new HttpError(503, 'Limite de consulta do diretório simulado.');
}

export async function manageSimulatedMapping(
  actor: Actor,
  source: SimulatedCommercialSource,
  input: unknown,
) {
  requireIsolatedMcpSimulation();
  const request = mappingInput.safeParse(input);
  if (!request.success)
    throw new HttpError(400, 'Vínculo ou confirmação inválida.');
  const item = request.data;
  if (item.operation === 'CRIAR' || item.operation === 'CONFIRMAR') {
    const directory = await listSimulatedManagers(actor, source);
    if (
      !directory.some(
        (person) => person.id === item.externalId && person.eligible,
      )
    )
      throw new HttpError(
        409,
        'Responsável não elegível no diretório simulado.',
      );
  }
  return withSpecialCapability(
    actor.user,
    'technical:mapping',
    async (tx) => {
      try {
        const {
          rows: [result],
        } = await tx.query<{ id: string }>(
          'SELECT master_internal.manage_commercial_mapping($1,$2,$3,$4,$5) AS id',
          [
            item.operation,
            'mappingId' in item ? item.mappingId : null,
            'externalId' in item ? String(item.externalId) : null,
            'profileId' in item ? item.profileId : null,
            'confirmExclusive' in item ? item.confirmExclusive : false,
          ],
        );
        return result.id;
      } catch (error) {
        switch ((error as { code?: string }).code) {
          case '42501':
            throw new HttpError(403, 'Acesso não autorizado.');
          case '23505':
            throw new HttpError(409, 'Vínculo já existente.');
          case '22023':
            throw new HttpError(400, 'Vínculo ou confirmação inválida.');
          case 'P0002':
            throw new HttpError(404, 'Vínculo não disponível.');
          case '55000':
            throw new HttpError(409, 'Estratégia indisponível.');
          default:
            throw error;
        }
      }
    },
    actor.sessionToken,
  );
}
