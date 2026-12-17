import { z } from 'zod';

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
  const timeout = AbortSignal.timeout(5000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: 'Bearer ' + accessToken,
  });
  let id = 0;
  async function rpc(
    method: 'initialize' | 'notifications/initialized' | 'tools/list',
    params?: object,
  ) {
    const notification = method === 'notifications/initialized';
    const requestId = notification ? undefined : ++id;
    const response = await fetch(url, {
      method: 'POST',
      headers,
      redirect: 'error',
      signal: deadline,
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
    });
    try {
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
  try {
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
    const tools = new Set<string>();
    let cursor: string | undefined;
    do {
      const result = page.parse(
        await rpc('tools/list', cursor ? { cursor } : {}),
      );
      for (const tool of result.tools) {
        if (tools.has(tool.name)) throw new Error();
        tools.add(tool.name);
      }
      cursor = result.nextCursor;
      if (cursor) {
        if (seen.has(cursor) || seen.size >= 19) throw new Error();
        seen.add(cursor);
      }
    } while (cursor);
    return {
      version: initialized.protocolVersion,
      discovered: [...tools],
      recognized: [...tools].filter((name) => recognized.has(name)),
      authorized: [...tools].filter((name) => authorized.has(name)),
    };
  } catch {
    throw new Error('Catálogo MCP indisponível ou incompatível.');
  } finally {
    if (headers.has('Mcp-Session-Id')) {
      await fetch(url, {
        method: 'DELETE',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(500),
      })
        .then((response) => response.body?.cancel())
        .catch(() => {});
    }
  }
}
