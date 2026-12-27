import process from 'node:process';
import { Buffer } from 'node:buffer';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { BlockList } from 'node:net';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { readLimited, schemaFingerprint } from './mcp-local-transport';
import { requireCorporateMcpExecution } from '../mcp-preparation';

export const corporateMcp = 'https://mcp.botconversa.com.br/mcp/connector';
export const issuer = 'https://backend.botconversa.com.br';
export const registration = 'https://backend.botconversa.com.br/o/register/';
export const authorize = issuer + '/o/authorize/';
export const tokenEndpoint = 'https://backend.botconversa.com.br/o/token/';
export const clientName = 'Master Agenda - Homologação corporativa MCP';

type OAuthFailure =
  | 'DNS_INDISPONIVEL'
  | 'DESTINO_BLOQUEADO'
  | 'PRAZO_EXCEDIDO'
  | 'TRANSPORTE'
  | 'REDIRECIONAMENTO'
  | 'HTTP'
  | 'FORMATO'
  | 'LEITURA'
  | 'JSON'
  | 'SCHEMA_REGISTRO'
  | 'CALLBACK_DIVERGENTE';

class CorporateOAuthError extends Error {
  constructor(
    readonly category: OAuthFailure,
    readonly status?: number,
  ) {
    super(category);
  }
}

export function corporateDiagnostic(error: unknown) {
  if (!(error instanceof CorporateOAuthError)) return 'SEM_DIAGNOSTICO';
  return error.status === undefined
    ? error.category
    : error.category + ' (HTTP ' + error.status + ')';
}

const clientResponse = z.object({
  client_id: z.string().regex(/^[\x21-\x7e]{1,512}$/),
  token_endpoint_auth_method: z.literal('none'),
  redirect_uris: z.array(z.string()).length(1),
  grant_types: z.tuple([z.literal('authorization_code')]).optional(),
  response_types: z.tuple([z.literal('code')]).optional(),
  scope: z.literal('company_admin').optional(),
  client_secret: z.undefined().optional(),
});

export function registeredClientId(input: unknown, redirectUri: string) {
  const result = clientResponse.safeParse(input);
  if (!result.success) throw new CorporateOAuthError('SCHEMA_REGISTRO');
  if (result.data.redirect_uris[0] !== redirectUri)
    throw new CorporateOAuthError('CALLBACK_DIVERGENTE');
  return result.data.client_id;
}

const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(address, prefix);

export function isCorporateDestination(url: string, method: string) {
  return url === corporateMcp
    ? method === 'POST' || method === 'DELETE'
    : (url === registration || url === tokenEndpoint) && method === 'POST';
}

// Used only by the separately invoked supervised runner. No browser supplied destination.
export async function corporateRequest(
  destination: string,
  init: RequestInit,
): Promise<Response> {
  requireCorporateMcpExecution();
  return requestOfficial(destination, init);
}

// The scheduled client is restricted to the existing token and MCP endpoints.
// Registration and the supervised OAuth runner remain separately blocked.
export function requestWorkerMcp(destination: string, init: RequestInit) {
  if (
    process.env.MCP_SYNC_ENABLED !== 'true' ||
    process.env.NODE_ENV === 'test'
  )
    throw new Error('Execução externa do serviço bloqueada.');
  if (destination !== corporateMcp && destination !== tokenEndpoint)
    throw new Error('Destino de serviço bloqueado.');
  return requestOfficial(destination, init, 'Deno' in globalThis);
}

async function requestOfficial(
  destination: string,
  init: RequestInit,
  usePlatformFetch = false,
): Promise<Response> {
  const method = init.method ?? 'GET';
  if (
    !isCorporateDestination(destination, method) ||
    (init.body !== undefined && typeof init.body !== 'string')
  )
    throw new Error('Operação fora da lista autorizada.');
  const url = new URL(destination);
  const headers = new Headers(init.headers);
  for (const key of headers.keys())
    if (
      ![
        'accept',
        'content-type',
        'authorization',
        'mcp-session-id',
        'mcp-protocol-version',
      ].includes(key)
    )
      throw new Error('Cabeçalho fora da lista autorizada.');
  if (destination !== corporateMcp && headers.has('authorization'))
    throw new Error('Cabeçalho de autorização incompatível.');
  const signal = AbortSignal.any([
    AbortSignal.timeout(10000),
    ...(init.signal ? [init.signal] : []),
  ]);
  if (signal.aborted) throw new CorporateOAuthError('PRAZO_EXCEDIDO');
  const answer = await Promise.race([
    lookup(url.hostname, { family: 4 }),
    new Promise<never>((_, reject) =>
      signal.addEventListener(
        'abort',
        () => reject(new CorporateOAuthError('PRAZO_EXCEDIDO')),
        { once: true },
      ),
    ),
  ]).catch(() => {
    throw new CorporateOAuthError(
      signal.aborted ? 'PRAZO_EXCEDIDO' : 'DNS_INDISPONIVEL',
    );
  });
  if (signal.aborted) throw new CorporateOAuthError('PRAZO_EXCEDIDO');
  if (blocked.check(answer.address))
    throw new CorporateOAuthError('DESTINO_BLOQUEADO');
  // The Edge runtime only supports this outbound HTTPS path via Fetch.
  // Keep the official hostname for TLS validation and never follow redirects.
  if (usePlatformFetch) {
    const response = await fetch(destination, {
      method,
      headers,
      body: init.body,
      redirect: 'manual',
      signal,
    }).catch(() => {
      throw new CorporateOAuthError(
        signal.aborted ? 'PRAZO_EXCEDIDO' : 'TRANSPORTE',
      );
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new CorporateOAuthError('REDIRECIONAMENTO', response.status);
    }
    return response;
  }
  const pinned = new URL(url);
  pinned.hostname = answer.address;
  headers.set('Host', url.hostname);
  return new Promise((resolve, reject) => {
    const outbound = request(
      pinned,
      {
        method,
        headers: Object.fromEntries(headers.entries()),
        family: 4,
        agent: false,
        rejectUnauthorized: true,
        signal,
        // Connect to the validated IP even on runtimes that resolve URL hosts
        // differently; SNI and certificate identity remain the official host.
        servername: url.hostname,
        checkServerIdentity: (_host, certificate) =>
          checkServerIdentity(url.hostname, certificate),
      },
      (response) => {
        const status = response.statusCode ?? 502;
        if (status >= 300 && status < 400) {
          response.destroy();
          reject(new CorporateOAuthError('REDIRECIONAMENTO', status));
          return;
        }
        const parsed = new Headers();
        for (const [key, value] of Object.entries(response.headers))
          if (typeof value === 'string') parsed.set(key, value);
        if (status === 204 || status === 205 || status === 304) {
          response.resume();
          resolve(new Response(null, { status, headers: parsed }));
          return;
        }
        resolve(
          new Response(Readable.toWeb(response) as ReadableStream, {
            status,
            headers: parsed,
          }),
        );
      },
    );
    outbound.on('error', () =>
      reject(
        new CorporateOAuthError(
          signal.aborted ? 'PRAZO_EXCEDIDO' : 'TRANSPORTE',
        ),
      ),
    );
    outbound.end(init.body);
  });
}

export async function corporateJson(
  url: typeof registration | typeof tokenEndpoint,
  body: string,
  type: string,
) {
  return readCorporateOAuthResponse(
    await corporateRequest(url, {
      method: 'POST',
      headers: { 'Content-Type': type, Accept: 'application/json' },
      body,
    }),
  );
}

export async function readCorporateOAuthResponse(response: Response) {
  try {
    if (!response.ok) throw new CorporateOAuthError('HTTP', response.status);
    if (
      response.headers
        .get('content-type')
        ?.split(';')[0]
        .trim()
        .toLowerCase() !== 'application/json'
    )
      throw new CorporateOAuthError('FORMATO', response.status);
    const raw = await readLimited(response).catch(() => {
      throw new CorporateOAuthError('LEITURA', response.status);
    });
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new CorporateOAuthError('JSON', response.status);
    }
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

export function makeAttempt(now = Date.now()) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  return {
    state,
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    expires: now + 300_000,
    used: false,
  };
}

export function acceptCallback(
  attempt: ReturnType<typeof makeAttempt>,
  href: string,
  redirectUri: string,
  now = Date.now(),
) {
  if (now >= attempt.expires || attempt.used || href.length > 12000)
    throw new Error('Tentativa indisponível.');
  const url = new URL(href);
  const query = url.searchParams;
  const chars = /^[\x21-\x7e]{1,8192}$/;
  if (
    url.origin + url.pathname !== redirectUri ||
    url.hash ||
    url.username ||
    url.password ||
    [...query.keys()].some(
      (key) =>
        !['state', 'code', 'iss', 'error', 'error_description'].includes(key) ||
        query.getAll(key).length !== 1,
    )
  )
    throw new Error('Callback incompatível.');
  const state = query.get('state') ?? '';
  if (
    !/^[\w-]{43}$/.test(state) ||
    !timingSafeEqual(Buffer.from(state), Buffer.from(attempt.state)) ||
    (query.has('iss') && query.get('iss') !== issuer)
  )
    throw new Error('Estado ou emissor inválido.');
  attempt.used = true;
  if (query.has('error') || !chars.test(query.get('code') ?? ''))
    throw new Error('Autorização recusada ou inválida.');
  return { code: query.get('code')!, issuerReturned: query.has('iss') };
}

const suppliedMetadata = z.object({
  tools: z
    .array(
      z.object({
        name: z.string().regex(/^[\w.-]{1,128}$/),
        inputSchema: z.unknown().optional(),
        outputSchema: z.unknown().optional(),
        annotations: z
          .object({ readOnlyHint: z.boolean().optional() })
          .optional(),
      }),
    )
    .max(5120),
});
export function compareHistoricCatalog(
  input: unknown,
  current: { name: string; schema: string; readOnly: boolean | null }[],
) {
  const previous = suppliedMetadata.parse(input).tools;
  const old = new Map(previous.map((tool) => [tool.name, tool]));
  if (old.size !== previous.length)
    throw new Error('Catálogo de referência duplicado.');
  const now = new Set(current.map((tool) => tool.name));
  return {
    previousCount: old.size,
    count: current.length,
    added: current
      .filter((tool) => !old.has(tool.name))
      .map((tool) => tool.name),
    removed: previous
      .filter((tool) => !now.has(tool.name))
      .map((tool) => tool.name),
    changedSchemas: current
      .filter((tool) => {
        const oldTool = old.get(tool.name);
        return (
          oldTool &&
          schemaFingerprint({
            input: oldTool.inputSchema,
            output: oldTool.outputSchema ?? null,
          }) !== tool.schema
        );
      })
      .map((tool) => tool.name),
    changedReadOnlyHints: current
      .filter((tool) => {
        const oldTool = old.get(tool.name);
        return (
          oldTool &&
          (oldTool.annotations?.readOnlyHint ?? null) !== tool.readOnly
        );
      })
      .map((tool) => tool.name),
  };
}
