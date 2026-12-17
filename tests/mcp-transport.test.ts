import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { z } from 'zod';
import { McpVault } from '../lib/server/mcp-crypto';
import { listLocalMcpCatalog } from '../lib/server/mcp-local-transport';

Object.assign(process.env, { NODE_ENV: 'test' });
let origin: string;
const counts = new Map<string, number>();
const server = createServer(async (req, res) => {
  const route = req.url ?? '';
  counts.set(route, (counts.get(route) ?? 0) + 1);
  if (route === '/redirect') {
    res.writeHead(302, { location: origin + '/unexpected' }).end();
    return;
  }
  if (route === '/slow') return;
  if (req.method === 'DELETE') {
    res.writeHead(204).end();
    return;
  }
  let body = '';
  for await (const part of req) body += part;
  const message = JSON.parse(body);
  if (message.method === 'notifications/initialized') {
    res.writeHead(202).end();
    return;
  }
  let result: unknown;
  if (message.method === 'initialize') {
    result = {
      protocolVersion: route === '/old' ? '2024-11-05' : '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: 'simulado', version: '1' },
    };
    res.setHeader('Mcp-Session-Id', 'simulation');
  } else {
    assert.equal(message.method, 'tools/list');
    result = {
      tools: [],
      ...(route === '/pages'
        ? { nextCursor: 'page-' + counts.get(route) }
        : route === '/cursor'
          ? { nextCursor: 'repetido' }
          : {}),
    };
  }
  const envelope = {
    jsonrpc: '2.0',
    id: route === '/wrong-id' ? 999 : message.id,
    result,
  };
  if (route === '/sse' && message.method === 'tools/list') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': keepalive\r\n\r\ndata: \r\n\r\n');
    res.write('data: ' + JSON.stringify(envelope) + '\r\n\r\n');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    route === '/oversized'
      ? ' '.repeat(513 * 1024)
      : route === '/bad-json'
        ? '!'
        : JSON.stringify(envelope),
  );
});
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

void test('catálogo fecha SSE após a resposta, mesmo com o servidor mantendo o fluxo aberto', async () => {
  const result = await listLocalMcpCatalog(origin + '/sse', 'ficticio');
  assert.deepEqual(result.authorized, []);
  assert.equal(counts.get('/sse'), 4);
});
void test('rejeita destinos externos antes da rede e não segue redirecionamento', async () => {
  for (const destination of [
    'https://mcp.botconversa.com.br/mcp/connector',
    origin.replace('127.0.0.1', 'localhost') + '/mcp',
    origin + '/mcp?target=externo',
    origin.replace('http://', 'http://usuario@') + '/mcp',
  ])
    await assert.rejects(
      listLocalMcpCatalog(destination, 'ficticio'),
      /simulador/,
    );
  await assert.rejects(
    listLocalMcpCatalog(origin + '/redirect', 'ficticio'),
    /indisponível/,
  );
  assert.equal(counts.has('/unexpected'), false);
});
void test('catálogo rejeita dados inválidos, downgrade, limite de páginas e cursor repetido', async () => {
  for (const route of [
    '/oversized',
    '/bad-json',
    '/wrong-id',
    '/old',
    '/pages',
    '/cursor',
  ])
    await assert.rejects(
      listLocalMcpCatalog(origin + route, 'ficticio'),
      /indisponível/,
    );
  assert.equal(counts.get('/pages'), 23);
  assert.equal(counts.get('/cursor'), 5);
});
void test('cancelamento do chamador interrompe requisição sem resposta', async () => {
  await assert.rejects(
    listLocalMcpCatalog(origin + '/slow', 'ficticio', AbortSignal.timeout(100)),
    /indisponível/,
  );
});
void test('cofre autentica conexão e envelope e admite duas gerações durante rotação', () => {
  const old = randomBytes(32),
    next = randomBytes(32);
  const previous = new McpVault('old', new Map([['old', old]]));
  const rotated = new McpVault(
    'next',
    new Map([
      ['old', old],
      ['next', next],
    ]),
  );
  const payload = previous.seal('credencial fictícia', 'conexao-A');
  assert.equal(
    rotated.open(payload, 'conexao-A', z.string()),
    'credencial fictícia',
  );
  assert.equal(rotated.seal('nova', 'conexao-A').keyId, 'next');
  assert.throws(
    () => rotated.open(payload, 'conexao-B', z.string()),
    /indisponível/,
  );
  assert.throws(
    () =>
      rotated.open(
        { ...payload, tag: randomBytes(16).toString('base64url') },
        'conexao-A',
        z.string(),
      ),
    /indisponível/,
  );
  assert.throws(
    () => rotated.open({ ...payload, keyId: 'next' }, 'conexao-A', z.string()),
    /indisponível/,
  );
});
