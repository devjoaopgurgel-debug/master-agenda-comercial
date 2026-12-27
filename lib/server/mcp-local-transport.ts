import { z } from 'zod';
import { createHash } from 'node:crypto';
import { mcpCandidateTools, type McpCandidateTool } from '../mcp-preparation';
import {
  candidateCatalogCompatible,
  type McpCatalogEntry,
} from './mcp-historic-contract';
import {
  CommercialSource,
  SimulatedCommercialSource,
} from './mcp-commercial-simulation';
import {
  requireIsolatedMcpSimulation,
  subscriberCompany,
} from './mcp-subscriber-simulation';

export function localEndpoint(value: string) {
  const url = new URL(value);
  if (
    process.env.NODE_ENV !== 'test' ||
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Transporte restrito ao simulador local.');
  return url;
}

async function* readLimitedChunks(response: Response) {
  if (!response.body) throw new Error('Resposta ausente.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        yield decoder.decode();
        return;
      }
      bytes += value.byteLength;
      if (bytes > 512 * 1024) throw new Error('Resposta excede o limite.');
      yield decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readLimited(response: Response) {
  let text = '';
  for await (const chunk of readLimitedChunks(response)) text += chunk;
  return text;
}

async function* sseMessages(response: Response) {
  let pending = '';
  for await (const chunk of readLimitedChunks(response)) {
    pending += chunk;
    const frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop() ?? '';
    for (const frame of frames) {
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data) yield data;
    }
  }
}

const versions = ['2025-11-25', '2025-06-18'] as const;
const handshake = z.object({
  protocolVersion: z.enum(versions),
  capabilities: z.object({ tools: z.object({}).optional() }),
  serverInfo: z.object({ name: z.string().min(1), version: z.string().min(1) }),
});
const page = z.object({
  tools: z
    .array(
      z.object({
        name: z.string().regex(/^[\w.-]{1,128}$/),
        inputSchema: z.looseObject({ type: z.literal('object') }),
        outputSchema: z.looseObject({ type: z.literal('object') }).optional(),
        annotations: z
          .object({ readOnlyHint: z.boolean().optional() })
          .optional(),
      }),
    )
    .max(256),
  nextCursor: z.string().min(1).max(1024).optional(),
});

const recognized = new Set([
  'list_chats',
  'get_chat_messages',
  'list_managers',
  'list_departments',
  'list_chat_close_reasons',
]);
const authorized: ReadonlySet<string> = new Set<string>();

export async function listLocalMcpCatalog(
  endpoint: string,
  accessToken: string,
  signal?: AbortSignal,
) {
  const url = localEndpoint(endpoint);
  const result = await collectMcpCatalog(
    (init) => fetch(url, { ...init, redirect: 'error' }),
    accessToken,
    5000,
    signal,
  );
  return {
    version: result.version,
    discovered: result.tools.map((tool) => tool.name),
    recognized: result.tools
      .map((tool) => tool.name)
      .filter((name) => recognized.has(name)),
    authorized: result.tools
      .map((tool) => tool.name)
      .filter((name) => authorized.has(name)),
  };
}

export function schemaFingerprint(input: unknown) {
  function normalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, item]) => [key, normalize(item)]),
      );
    return value;
  }
  return createHash('sha256')
    .update(JSON.stringify(normalize(input)) ?? 'null')
    .digest('hex');
}

type Catalog = { version: string; tools: McpCatalogEntry[] };
type ToolCall = (name: McpCandidateTool, args: object) => Promise<unknown>;

export class McpAuthorizationRejected extends Error {
  constructor() {
    super('Autorização MCP recusada.');
  }
}
export class McpSecurityRejected extends Error {
  constructor() {
    super('Contexto ou contrato MCP incompatível.');
  }
}
class RehearsalFailure extends Error {
  constructor(
    readonly category:
      | 'CATALOGO_DIVERGENTE'
      | 'COMPANHIA_DIVERGENTE'
      | 'ACESSO_DIVERGENTE'
      | 'DIRETORIO_INCOMPLETO'
      | 'RESPONSAVEL_NAO_ELEGIVEL'
      | 'BUSCA_INCOMPLETA'
      | 'CONTATO_NAO_ENCONTRADO'
      | 'DETALHE_DIVERGENTE'
      | 'RESPOSTA_INCOMPATIVEL'
      | 'FERRAMENTA_BLOQUEADA',
  ) {
    super(category);
  }
}

async function withMcpCatalog<T>(
  request: (init: RequestInit) => Promise<Response>,
  accessToken: string,
  timeoutMs: number,
  consume: (catalog: Catalog, call: ToolCall) => Promise<T>,
  signal?: AbortSignal,
  rpcTimeoutMs = timeoutMs,
) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: 'Bearer ' + accessToken,
  });
  let id = 0;
  let pages = 0;
  let closed: 'stateless' | 'closed' | 'unsupported' | 'unconfirmed' =
    'stateless';
  async function rpc(
    method:
      | 'initialize'
      | 'notifications/initialized'
      | 'tools/list'
      | 'tools/call',
    params?: object,
  ) {
    const notification = method === 'notifications/initialized';
    const requestId = notification ? undefined : ++id;
    const response = await request({
      method: 'POST',
      headers,
      redirect: 'error',
      signal: AbortSignal.any([deadline, AbortSignal.timeout(rpcTimeoutMs)]),
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
    });
    try {
      if (response.status === 401 || response.status === 403)
        throw new McpAuthorizationRejected();
      if (notification && response.status === 202) return;
      if (notification || !response.ok) throw new Error();
      const type = response.headers.get('content-type')?.split(';')[0];
      const session = response.headers.get('mcp-session-id');
      if (method === 'initialize' && session !== null) {
        if (!/^[\x21-\x7e]{1,256}$/.test(session)) throw new Error();
        headers.set('Mcp-Session-Id', session);
      }
      if (type !== 'application/json' && type !== 'text/event-stream')
        throw new Error();
      const messages =
        type === 'application/json'
          ? [await readLimited(response)]
          : sseMessages(response);
      const envelope = z.object({
        jsonrpc: z.literal('2.0'),
        id: z.number(),
        result: z.unknown(),
        error: z.unknown().optional(),
      });
      for await (const message of messages) {
        const candidate = envelope.safeParse(JSON.parse(message));
        if (
          candidate.success &&
          candidate.data.id === requestId &&
          candidate.data.error === undefined &&
          candidate.data.result !== undefined
        )
          return candidate.data.result;
      }
      throw new Error();
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }
  const run = async () => {
    const initialized = handshake.parse(
      await rpc('initialize', {
        protocolVersion: versions[0],
        capabilities: {},
        clientInfo: { name: 'master-agenda-lab', version: '0.1.0' },
      }),
    );
    if (!initialized.capabilities.tools) throw new Error();
    headers.set('MCP-Protocol-Version', initialized.protocolVersion);
    await rpc('notifications/initialized');
    const seen = new Set<string>();
    const tools = new Map<
      string,
      { name: string; schema: string; readOnly: boolean | null }
    >();
    let cursor: string | undefined;
    do {
      const result = page.parse(
        await rpc('tools/list', cursor ? { cursor } : {}),
      );
      pages++;
      for (const tool of result.tools) {
        if (tools.has(tool.name)) throw new Error();
        tools.set(tool.name, {
          name: tool.name,
          schema: schemaFingerprint({
            input: tool.inputSchema,
            output: tool.outputSchema ?? null,
          }),
          readOnly: tool.annotations?.readOnlyHint ?? null,
        });
      }
      cursor = result.nextCursor;
      if (cursor) {
        if (seen.has(cursor) || seen.size >= 19) throw new Error();
        seen.add(cursor);
      }
    } while (cursor);
    const catalog = {
      version: initialized.protocolVersion,
      tools: [...tools.values()],
    };
    return consume(catalog, (name, args) =>
      rpc('tools/call', { name, arguments: args }),
    );
  };
  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run();
  } catch (error) {
    if (
      error instanceof McpAuthorizationRejected ||
      error instanceof McpSecurityRejected ||
      error instanceof RehearsalFailure
    )
      throw error;
    throw new Error('Catálogo MCP indisponível ou incompatível.');
  } finally {
    if (headers.has('Mcp-Session-Id')) {
      closed = 'unconfirmed';
      await request({
        method: 'DELETE',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(500),
      })
        .then(async (response) => {
          closed = response.ok
            ? 'closed'
            : response.status === 405
              ? 'unsupported'
              : 'unconfirmed';
          await response.body?.cancel();
        })
        .catch(() => {});
    }
  }
  return { result, pages, closed };
}

// The corporate runner receives only the catalog. It cannot invoke any tool.
export async function collectMcpCatalog(
  request: (init: RequestInit) => Promise<Response>,
  accessToken: string,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  const { result, pages, closed } = await withMcpCatalog(
    request,
    accessToken,
    timeoutMs,
    async (catalog) => catalog,
    signal,
  );
  return { ...result, pages, closed };
}

const positiveId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const fixturePlan = z.strictObject({
  managerId: positiveId,
  subscriberId: positiveId,
});
const pageNumber = z.number().int().min(1).max(10000);
const fixedCompany = z.literal(subscriberCompany);
const fixedReadCompany = z.union([fixedCompany, z.literal('210917')]);
const workerCompany = z
  .object({
    id: fixedReadCompany.optional(),
    company_id: fixedReadCompany.optional(),
  })
  .refine(({ id, company_id }) => id !== undefined || company_id !== undefined);
const workerConnectionInfo = z.union([
  z.object({
    company: z.object({ id: fixedReadCompany }),
    access_level: z.literal('read'),
    company_id: fixedReadCompany.optional(),
    mode: z.literal('read').optional(),
  }),
  z.object({
    company_id: fixedCompany,
    mode: z.literal('read'),
    company: z.undefined().optional(),
    access_level: z.undefined().optional(),
  }),
]);
const directoryInput = z.strictObject({
  company_id: fixedCompany,
  page: pageNumber,
  page_size: z.literal(30),
});
const searchInput = directoryInput.extend({
  assigned_manager_id: positiveId,
  case: z.literal('open'),
});
const detailInput = z.strictObject({
  company_id: fixedCompany,
  subscriber_id: positiveId,
});
const toolResult = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.unknown(),
});

/**
 * The sole tools/call entry point in this phase. It accepts an isolated local
 * fixture only, uses the same bounded protocol as catalog discovery, checks
 * historical schema fingerprints, and returns no contact or manager data.
 * The metadata contracts below are deliberately synthetic until the provider
 * proves the actual response shape at an authorized homologation.
 */
export async function rehearseLocalMcpTools(
  endpoint: string,
  accessToken: string,
  input: unknown,
  signal?: AbortSignal,
) {
  requireIsolatedMcpSimulation();
  const url = localEndpoint(endpoint);
  const plan = fixturePlan.safeParse(input);
  if (!plan.success) throw new RehearsalFailure('FERRAMENTA_BLOQUEADA');
  const { managerId, subscriberId } = plan.data;
  const { result, pages, closed } = await withMcpCatalog(
    (init) => fetch(url, { ...init, redirect: 'error' }),
    accessToken,
    15_000,
    async (catalog, call) => {
      if (!candidateCatalogCompatible(catalog.tools))
        throw new RehearsalFailure('CATALOGO_DIVERGENTE');
      const executed = new Set<McpCandidateTool>();
      let denied: McpAuthorizationRejected | undefined;
      async function invoke(name: McpCandidateTool, args: object) {
        requireIsolatedMcpSimulation();
        const allowed = (() => {
          switch (name) {
            case 'list_companies':
              return z.strictObject({}).safeParse(args).success;
            case 'get_connection_info':
              return z
                .strictObject({ company_id: fixedCompany })
                .safeParse(args).success;
            case 'list_managers':
              return directoryInput.safeParse(args).success;
            case 'search_subscribers': {
              const parsed = searchInput.safeParse(args);
              return (
                parsed.success && parsed.data.assigned_manager_id === managerId
              );
            }
            case 'get_subscriber': {
              const parsed = detailInput.safeParse(args);
              return (
                parsed.success && parsed.data.subscriber_id === subscriberId
              );
            }
            default:
              return false;
          }
        })();
        if (!allowed) throw new RehearsalFailure('FERRAMENTA_BLOQUEADA');
        const reply = toolResult.safeParse(
          await call(name, args).catch((error) => {
            if (error instanceof McpAuthorizationRejected) denied = error;
            throw error;
          }),
        );
        if (
          !reply.success ||
          reply.data.isError ||
          reply.data.structuredContent === undefined
        )
          throw new RehearsalFailure('RESPOSTA_INCOMPATIVEL');
        executed.add(name);
        return reply.data.structuredContent;
      }

      const companies = z
        .object({ result: z.array(z.object({ id: fixedCompany })).length(1) })
        .safeParse(await invoke('list_companies', {}));
      if (!companies.success)
        throw new RehearsalFailure('COMPANHIA_DIVERGENTE');
      const connection = z
        .object({ company_id: fixedCompany, mode: z.literal('read') })
        .safeParse(
          await invoke('get_connection_info', {
            company_id: subscriberCompany,
          }),
        );
      if (!connection.success) throw new RehearsalFailure('ACESSO_DIVERGENTE');

      // Reuse the exact, minimized observation schemas of the sync simulator.
      const source = new SimulatedCommercialSource({
        companyId: subscriberCompany,
        access: 'read',
        invoke: (name, args) => invoke(name, args),
      });
      const seen = new Set<number>();
      let eligible = false;
      let complete = false;
      let managerPages = 0;
      for (let page = 1; page <= 20; page++) {
        const batch = await source.managers(page);
        if (denied) throw denied;
        if (!batch) throw new RehearsalFailure('DIRETORIO_INCOMPLETO');
        managerPages++;
        for (const row of batch.rows) {
          if (seen.has(row.id))
            throw new RehearsalFailure('DIRETORIO_INCOMPLETO');
          seen.add(row.id);
          if (row.id === plan.data.managerId) eligible = row.eligible;
        }
        if (!batch.hasNext) {
          complete = true;
          break;
        }
      }
      if (!complete) throw new RehearsalFailure('DIRETORIO_INCOMPLETO');
      if (!eligible) throw new RehearsalFailure('RESPONSAVEL_NAO_ELEGIVEL');

      let found = false;
      let searchPages = 0;
      const contacts = new Set<number>();
      for (let page = 1; page <= 20; page++) {
        const batch = await source.search(page, plan.data.managerId);
        if (denied) throw denied;
        if (!batch) throw new RehearsalFailure('BUSCA_INCOMPLETA');
        searchPages++;
        for (const row of batch.rows) {
          if (contacts.has(row.id))
            throw new RehearsalFailure('BUSCA_INCOMPLETA');
          contacts.add(row.id);
          if (row.id === plan.data.subscriberId) found = true;
        }
        if (found || !batch.hasNext) break;
      }
      if (!found) throw new RehearsalFailure('CONTATO_NAO_ENCONTRADO');
      const detail = await source.detail(plan.data.subscriberId);
      if (denied) throw denied;
      if (
        !detail ||
        !detail.open ||
        detail.responsibleId !== plan.data.managerId
      )
        throw new RehearsalFailure('DETALHE_DIVERGENTE');
      return {
        status: 'SIMULACAO_VALIDADA' as const,
        company: subscriberCompany,
        mode: 'read' as const,
        catalogCount: catalog.tools.length,
        version: catalog.version,
        candidates: mcpCandidateTools.filter((name) => executed.has(name)),
        managerPages,
        searchPages,
      };
    },
    signal,
  );
  return { ...result, catalogPages: pages, closed };
}

// The actual wire transport is supplied by the dedicated, fenced worker. The
// same handshake, schema fingerprints and minimized projection as rehearsal are
// used; a mismatch cannot authorize subscriber queries.
export async function withCommercialMcpSource<T>(
  request: (init: RequestInit) => Promise<Response>,
  token: string,
  timeoutMs: number,
  consume: (source: CommercialSource) => Promise<T>,
  onRejected: () => void,
) {
  const { result } = await withMcpCatalog(
    request,
    token,
    timeoutMs,
    async (catalog, call) => {
      if (!candidateCatalogCompatible(catalog.tools))
        throw new McpSecurityRejected();
      async function invoke(name: McpCandidateTool, args: object) {
        const allowed =
          name === 'list_companies'
            ? z.strictObject({}).safeParse(args).success
            : name === 'get_connection_info'
              ? z.strictObject({ company_id: fixedCompany }).safeParse(args)
                  .success
              : name === 'list_managers'
                ? directoryInput.safeParse(args).success
                : name === 'search_subscribers'
                  ? searchInput.safeParse(args).success
                  : name === 'get_subscriber'
                    ? detailInput.safeParse(args).success
                    : false;
        if (!allowed) throw new McpSecurityRejected();
        try {
          const parsed = toolResult.safeParse(await call(name, args));
          if (
            !parsed.success ||
            parsed.data.isError ||
            parsed.data.structuredContent === undefined
          )
            throw new Error('Resposta MCP indisponível.');
          return parsed.data.structuredContent;
        } catch (error) {
          if (error instanceof McpAuthorizationRejected) onRejected();
          throw error;
        }
      }
      const companies = z
        .object({ result: z.array(workerCompany).length(1) })
        .safeParse(await invoke('list_companies', {}));
      if (!companies.success) throw new McpSecurityRejected();
      const connection = workerConnectionInfo.safeParse(
        await invoke('get_connection_info', { company_id: subscriberCompany }),
      );
      if (!connection.success) throw new McpSecurityRejected();
      let active = true;
      const source = new CommercialSource(
        {
          companyId: subscriberCompany,
          access: 'read',
          invoke: (name, args) => invoke(name, args),
        },
        4500,
        () => {
          if (!active) throw new McpSecurityRejected();
        },
      );
      try {
        return await consume(source);
      } finally {
        active = false;
      }
    },
    undefined,
    4500,
  );
  return result;
}
