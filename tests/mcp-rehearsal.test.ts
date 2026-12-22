import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import {
  rehearseLocalMcpTools,
  McpAuthorizationRejected,
} from '../lib/server/mcp-local-transport';
import { corporateRequest } from '../lib/server/mcp-homologation';
import { mcpCandidateTools } from '../lib/mcp-preparation';

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: '',
  PGLITE_PATH: ':memory:',
  NETLIFY: '',
  DATABASE_PROVIDER: '',
});
const tools = JSON.parse(
  await readFile('tests/fixtures/mcp-historic-candidates.json', 'utf8'),
);
const input = { managerId: 17, subscriberId: 901 };
let url = '',
  scenario = '';
const calls: { name: string; arguments: Record<string, unknown> }[] = [];
const manager = {
  id: 17,
  full_name: 'FICTICIO PRIVADO',
  is_active: true,
  can_receive_chats: true,
  permissions: { live_chat: true },
};
const subscriber = {
  id: 901,
  full_name: 'FICTICIO PRIVADO',
  is_case_opened: true,
  assigned_to: { id: 17 },
  message: 'FICTICIO PRIVADO',
};
const server = createServer(async (req, res) => {
  if (req.method === 'DELETE') {
    res.writeHead(204).end();
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const msg = JSON.parse(raw);
  const reply = (result: unknown) =>
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
  switch (msg.method) {
    case 'initialize':
      res.setHeader('Mcp-Session-Id', 'lab');
      reply({
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1' },
      });
      return;
    case 'notifications/initialized':
      res.writeHead(202).end();
      return;
    case 'tools/list': {
      const catalog = structuredClone(tools);
      if (scenario === 'schema')
        catalog[0].inputSchema.properties.changed = { type: 'string' };
      if (scenario === 'write') catalog[0].annotations.readOnlyHint = false;
      if (msg.params.cursor) reply({ tools: catalog.slice(2) });
      else reply({ tools: catalog.slice(0, 2), nextCursor: 'page-2' });
      return;
    }
    case 'tools/call': {
      const { name, arguments: args } = msg.params;
      calls.push({ name, arguments: args });
      let value: unknown;
      switch (name) {
        case 'list_companies':
          value = {
            result: [
              { id: scenario === 'company' ? 999 : 210917 },
              ...(scenario === 'multiple' ? [{ id: 999 }] : []),
            ],
          };
          break;
        case 'get_connection_info':
          value = {
            company_id: 210917,
            mode: scenario === 'mode' ? 'write' : 'read',
          };
          break;
        case 'list_managers':
          if (scenario === 'denied') {
            res.writeHead(401).end();
            return;
          }
          value =
            args.page === 1
              ? {
                  count: 2,
                  next: 'fixture-page-2',
                  results: [{ ...manager, id: 16 }],
                }
              : {
                  count: 2,
                  next: null,
                  results: [
                    {
                      ...manager,
                      is_active: scenario !== 'inactive',
                      id: scenario === 'duplicate' ? 16 : 17,
                    },
                  ],
                };
          break;
        case 'search_subscribers':
          value = {
            count: 1,
            next: null,
            results: [
              {
                ...subscriber,
                assigned_to: { id: scenario === 'filter' ? 99 : 17 },
              },
            ],
          };
          break;
        case 'get_subscriber':
          value = { ...subscriber, is_case_opened: scenario !== 'closed' };
          break;
        default:
          res.writeHead(400).end();
          return;
      }
      reply({
        structuredContent: value,
        content: [{ type: 'text', text: 'FICTICIO PRIVADO' }],
      });
      return;
    }
    default:
      res.writeHead(404).end();
  }
});
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url =
    'http://127.0.0.1:' + (server.address() as { port: number }).port + '/mcp';
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

void test('cinco ferramentas em protocolo local, páginas e projeção sem dados sensíveis', async () => {
  calls.length = 0;
  scenario = '';
  const result = await rehearseLocalMcpTools(url, 'fictional-token', input);
  assert.deepEqual(result.candidates, mcpCandidateTools);
  assert.equal(result.catalogPages, 2);
  assert.equal(result.managerPages, 2);
  assert.equal(result.closed, 'closed');
  assert.ok(!JSON.stringify(result).includes('PRIVADO'));
  assert.deepEqual(
    calls.map((c) => c.name),
    [
      'list_companies',
      'get_connection_info',
      'list_managers',
      'list_managers',
      'search_subscribers',
      'get_subscriber',
    ],
  );
  assert.ok(calls.slice(1).every((c) => c.arguments.company_id === 210917));
  assert.deepEqual(calls[4].arguments, {
    company_id: 210917,
    page: 1,
    page_size: 30,
    assigned_manager_id: 17,
    case: 'open',
  });
  assert.deepEqual(calls[5].arguments, {
    company_id: 210917,
    subscriber_id: 901,
  });
});

void test('catálogo alterado ou sem indicação de leitura impede todas as chamadas', async () => {
  for (scenario of ['schema', 'write']) {
    calls.length = 0;
    await assert.rejects(
      rehearseLocalMcpTools(url, 'fictional-token', input),
      /CATALOGO_DIVERGENTE/,
    );
    assert.equal(calls.length, 0);
  }
});

void test('companhia, modo, elegibilidade, duplicidade, filtro e detalhe divergentes interrompem ensaio', async () => {
  for (const [fault, error, max] of [
    ['company', 'COMPANHIA_DIVERGENTE', 1],
    ['multiple', 'COMPANHIA_DIVERGENTE', 1],
    ['mode', 'ACESSO_DIVERGENTE', 2],
    ['inactive', 'RESPONSAVEL_NAO_ELEGIVEL', 4],
    ['duplicate', 'DIRETORIO_INCOMPLETO', 4],
    ['filter', 'BUSCA_INCOMPLETA', 5],
    ['closed', 'DETALHE_DIVERGENTE', 6],
  ] as const) {
    scenario = fault;
    calls.length = 0;
    await assert.rejects(
      rehearseLocalMcpTools(url, 'fictional-token', input),
      new RegExp(error),
    );
    assert.equal(calls.length, max);
  }
});

void test('recusa de autorização propagada e execução corporativa bloqueada antes da rede', async () => {
  scenario = 'denied';
  calls.length = 0;
  await assert.rejects(
    rehearseLocalMcpTools(url, 'fictional-token', input),
    McpAuthorizationRejected,
  );
  assert.equal(calls.length, 3);
  await assert.rejects(
    rehearseLocalMcpTools(
      'https://mcp.botconversa.com.br/mcp/connector',
      'fictional-token',
      input,
    ),
    /simulador local/,
  );
  await assert.rejects(
    corporateRequest('https://mcp.botconversa.com.br/mcp/connector', {}),
    /bloqueada/,
  );
  await assert.rejects(
    rehearseLocalMcpTools(url, 'fictional-token', {
      ...input,
      extra: 'message',
    }),
    /FERRAMENTA_BLOQUEADA/,
  );
});
