import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import type { Profile } from '../lib/domain';
import { authenticate } from '../lib/server/auth';
import { database, closeDatabase, asUser, type Db } from '../lib/server/db';
import { hashPassword } from '../lib/server/security';
import { McpVault } from '../lib/server/mcp-crypto';
import { LocalMcpAuthorization } from '../lib/server/mcp-oauth';
import { readTechnicalView } from '../lib/server/technical-settings';
import { connectionLabels } from '../lib/technical-settings';
import { simulateMcpSafetyTransition } from '../lib/server/mcp-safety-simulation';
import { recordSimulatedCommercialObservation } from '../lib/server/simulated-commercial-history';
import {
  localEndpoint,
  listLocalMcpCatalog,
} from '../lib/server/mcp-local-transport';

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: '',
  PGLITE_PATH: ':memory:',
  NETLIFY: '',
  DATABASE_PROVIDER: '',
});
const password = 'Teste-Local-MCP-05A!';
const actors: { user: Profile; sessionToken: string }[] = [];
let db: Db,
  client: LocalMcpAuthorization,
  owner: (typeof actors)[number],
  connection: string;
let local = '',
  expectedChallenge = '',
  company = '210917',
  mode = 'read';
let rejected = false,
  refreshes = 0,
  access = 'lab-access-1',
  refresh = 'lab-refresh-1';
const calls: string[] = [];
let beforeRefreshResponse: (() => Promise<void>) | undefined;
let rotationFault: 'missing' | 'unchanged' | null = null;
let mcpDenied = false;
let beforeCatalogResponse: (() => Promise<void>) | undefined;
const server = createServer(async (request, response) => {
  const reply = (data: unknown, status = 200) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(data));
  };
  let raw = '';
  for await (const chunk of request) raw += chunk;
  if (request.url === '/token') {
    const input = new URLSearchParams(raw);
    if (
      input.get('client_id') !== 'lab-client' ||
      input.get('client_secret') !== 'lab-client-secret'
    )
      return reply({}, 400);
    const renewing = input.get('grant_type') === 'refresh_token';
    const previousRefresh = refresh;
    if (renewing) {
      refreshes++;
      await pause(110);
      if (rejected || input.get('refresh_token') !== refresh)
        return reply({ error: 'invalid_grant' }, 400);
      access = 'lab-access-' + (refreshes + 1);
      refresh = 'lab-refresh-' + (refreshes + 1);
      await beforeRefreshResponse?.();
    } else if (
      input.get('code') !== 'lab-code' ||
      input.get('redirect_uri') !== local + '/callback' ||
      createHash('sha256')
        .update(input.get('code_verifier') ?? '')
        .digest('base64url') !== expectedChallenge
    )
      return reply({}, 400);
    return reply({
      access_token: access,
      refresh_token:
        renewing && rotationFault === 'missing'
          ? undefined
          : renewing && rotationFault === 'unchanged'
            ? previousRefresh
            : refresh,
      token_type: 'Bearer',
      expires_in: 3600,
      authorization: { company, mode },
    });
  }
  if (request.url === '/mcp') {
    if (mcpDenied || request.headers.authorization !== 'Bearer ' + access)
      return reply({}, 401);
    if (request.method === 'DELETE') {
      calls.push('DELETE');
      response.writeHead(204).end();
      return;
    }
    const msg = JSON.parse(raw);
    calls.push(msg.method);
    if (msg.method === 'initialize') {
      response.setHeader('mcp-session-id', 'lab-session');
      return reply({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'lab', version: '1' },
        },
      });
    }
    if (
      request.headers['mcp-session-id'] !== 'lab-session' ||
      request.headers['mcp-protocol-version'] !== '2025-11-25'
    )
      return reply({}, 400);
    if (msg.method === 'notifications/initialized') {
      response.writeHead(202).end();
      return;
    }
    if (msg.method === 'tools/list') {
      await beforeCatalogResponse?.();
      const result = {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            {
              name: msg.params.cursor ? 'outro' : 'list_chats',
              inputSchema: { type: 'object' },
            },
          ],
          ...(msg.params.cursor ? {} : { nextCursor: 'next' }),
        },
      };
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify(result) + '\n\n');
      return;
    }
  }
  reply({}, 404);
});
function config() {
  return {
    issuer: local,
    authorizationEndpoint: local + '/authorize',
    tokenEndpoint: local + '/token',
    redirectUri: local + '/callback',
    resource: local + '/mcp',
    clientId: 'lab-client',
    clientSecret: 'lab-client-secret',
  };
}
const vault = new McpVault('lab-key', new Map([['lab-key', randomBytes(32)]]));
function callback(url: URL, extra: Record<string, string> = {}) {
  expectedChallenge = url.searchParams.get('code_challenge')!;
  return (
    local +
    '/callback?' +
    new URLSearchParams({
      state: url.searchParams.get('state')!,
      iss: local,
      code: 'lab-code',
      ...extra,
    })
  );
}
async function authorize() {
  const url = await client.begin(owner);
  return client.complete(owner, callback(url));
}
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  local = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  db = await database();
  for (const file of (await readdir('db/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort())
    await db.exec(await readFile('db/migrations/' + file, 'utf8'));
  const hash = await hashPassword(password);
  for (const [index, role] of [
    'ADMIN',
    'ADMIN',
    'VENDEDOR',
    'ADMIN',
  ].entries()) {
    const {
      rows: [user],
    } = await db.query<Profile>(
      `INSERT INTO profiles(name,email,password_hash,role,phone,commercial_area)
      VALUES($1,$2,$3,$4,'11999999999',CASE WHEN $4='VENDEDOR' THEN 'CASAMENTO' END)
      RETURNING id,name,email,role,active,status`,
      ['Pessoa fictícia ' + index, 'lab' + index + '@example.test', hash, role],
    );
    if (index < 2)
      await db.query(
        'INSERT INTO master_internal.special_access(profile_id,access_kind) VALUES($1,$2)',
        [user.id, index === 0 ? 'TECHNICAL_OWNER' : 'LEAD_SUPERVISOR'],
      );
    actors.push({
      user,
      sessionToken: (await authenticate({ email: user.email, password })).raw,
    });
  }
  owner = actors[0];
  const {
    rows: [row],
  } = await db.query<{ id: string }>(
    "INSERT INTO master_internal.integration_connections(provider,company_id) VALUES('BOTCONVERSA','210917') RETURNING id",
  );
  connection = row.id;
  client = new LocalMcpAuthorization(db, vault, connection, config());
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDatabase();
});

void test('sessão técnica exclusiva, visitante negado, cofre inacessível pelo papel normal', async () => {
  for (const actor of [
    ...actors.slice(1),
    { ...owner, sessionToken: '' },
    { ...owner, sessionToken: actors[1].sessionToken },
  ])
    await assert.rejects(client.begin(actor), { status: 403 });
  await assert.rejects(
    asUser(owner.user, (tx) =>
      tx.query('SELECT ciphertext FROM master_internal.mcp_credentials'),
    ),
    { code: '42501' },
  );
  assert.throws(
    () => localEndpoint('http://10.0.0.1:3345/mcp'),
    /simulador local/,
  );
  assert.throws(
    () =>
      new LocalMcpAuthorization(db, vault, connection, {
        ...config(),
        tokenEndpoint: local.replace(/:\d+$/, ':32') + '/token',
      }),
    /fora do emissor/,
  );
});
void test('PKCE, callback, issuer, sessão, expiração, cancelamento e estado de uso único', async () => {
  const attempt = await client.begin(owner);
  const response = callback(attempt);
  assert.equal(attempt.searchParams.get('code_challenge_method'), 'S256');
  await assert.rejects(client.complete(owner, response + '&state=repetido'), {
    status: 400,
  });
  await assert.rejects(
    client.complete(owner, callback(attempt, { iss: 'http://127.0.0.1:32' })),
    { status: 400 },
  );
  await assert.rejects(
    client.complete(owner, response.replace('/callback?', '/outro?')),
    { status: 400 },
  );
  await assert.rejects(
    client.complete(
      owner,
      callback(attempt, { state: randomBytes(32).toString('base64url') }),
    ),
    { status: 400 },
  );
  await db.query(
    'UPDATE master_internal.mcp_oauth_attempts SET expires_at=now()',
  );
  await assert.rejects(client.complete(owner, response), { status: 400 });
  const canceled = await client.begin(owner);
  const no = new URL(callback(canceled));
  no.searchParams.delete('code');
  no.searchParams.set('error', 'access_denied');
  assert.deepEqual(await client.complete(owner, no.href), {
    status: 'CANCELADA',
  });
  await assert.rejects(client.complete(owner, no.href), { status: 400 });
  const revoked = await client.begin(owner);
  await db.query('DELETE FROM public.sessions WHERE user_id=$1', [
    owner.user.id,
  ]);
  await assert.rejects(client.complete(owner, callback(revoked)), {
    status: 403,
  });
  owner.sessionToken = (
    await authenticate({ email: owner.user.email, password })
  ).raw;
  await assert.rejects(client.complete(owner, callback(revoked)), {
    status: 400,
  });
  const one = await client.begin(owner),
    valid = callback(one);
  assert.deepEqual(await client.complete(owner, valid), {
    status: 'AUTORIZADA_SIMULACAO',
  });
  await assert.rejects(client.complete(owner, valid), { status: 400 });
});
void test('evidência vem do emissor simulado e rejeita companhia e modalidade incompatíveis', async () => {
  await client.disconnect(owner);
  company = '555';
  await assert.rejects(authorize(), { status: 400 });
  company = '210917';
  mode = 'write';
  await assert.rejects(authorize(), { status: 400 });
  mode = 'read';
  await authorize();
  const result = await client.catalog(owner);
  assert.deepEqual(result, {
    version: '2025-11-25',
    discovered: ['list_chats', 'outro'],
    recognized: ['list_chats'],
    authorized: [],
  });
  await assert.rejects(client.denyTool(owner), { status: 403 });
  assert.deepEqual(calls.slice(-5), [
    'initialize',
    'notifications/initialized',
    'tools/list',
    'tools/list',
    'DELETE',
  ]);
  assert.ok(!calls.includes('tools/call'));
  const protectedRows = await db.query(
    'SELECT ciphertext FROM master_internal.mcp_credentials',
  );
  assert.doesNotMatch(
    JSON.stringify(protectedRows.rows),
    /lab-access|lab-refresh|lab-client-secret/,
  );
});
void test('renovação concorrente usa reserva, troca atômica, falha segura e desconexão local', async () => {
  await db.query(
    'UPDATE master_internal.mcp_credentials SET expires_at=now() WHERE connection_id=$1',
    [connection],
  );
  const results = await Promise.allSettled([
    client.catalog(owner),
    client.catalog(owner),
  ]);
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(refreshes, 1);
  await client.catalog(owner);
  await db.query(
    'UPDATE master_internal.mcp_credentials SET expires_at=now() WHERE connection_id=$1',
    [connection],
  );
  rejected = true;
  await assert.rejects(client.catalog(owner), { status: 409 });
  rejected = false;
  const reauth = await db.query(
    'SELECT status,ciphertext FROM master_internal.mcp_credentials',
  );
  assert.deepEqual(reauth.rows, [
    { status: 'REAUTENTICACAO', ciphertext: null },
  ]);
  await authorize();
  await db.query(
    'UPDATE master_internal.mcp_credentials SET refresh_id=gen_random_uuid(),refresh_until=now() WHERE connection_id=$1',
    [connection],
  );
  const before = refreshes;
  await assert.rejects(client.catalog(owner), { status: 409 });
  assert.equal(refreshes, before);
  await authorize();
  const lost = new LocalMcpAuthorization(
    db,
    new McpVault('changed', new Map([['changed', randomBytes(32)]])),
    connection,
    config(),
  );
  await assert.rejects(lost.catalog(owner), { status: 409 });
  assert.deepEqual(await client.disconnect(owner), {
    status: 'DESCONECTADA_LOCAL',
    remoteRevocation: 'NAO_SOLICITADA',
  });
  assert.deepEqual(
    (
      await db.query(
        'SELECT status,ciphertext FROM master_internal.mcp_credentials',
      )
    ).rows,
    [{ status: 'DESCONECTADA_LOCAL', ciphertext: null }],
  );
  const audit = JSON.stringify(
    (
      await db.query(
        'SELECT event FROM master_internal.mcp_authorization_audit',
      )
    ).rows,
  );
  for (const event of [
    'FERRAMENTA_BLOQUEADA',
    'FALHA_RENOVACAO',
    'RENOVADA_SIMULACAO',
    'CALLBACK_INVALIDO',
    'ACESSO_NEGADO',
  ])
    assert.ok(audit.includes(event));
  assert.doesNotMatch(
    audit,
    /lab-access|lab-refresh|lab-code|lab-client-secret/,
  );
  assert.deepEqual(
    (
      await db.query(
        'SELECT enabled,source_approved_at FROM master_internal.integration_connections',
      )
    ).rows,
    [{ enabled: false, source_approved_at: null }],
  );
  assert.deepEqual(
    (
      await db.query(
        'SELECT count(*)::int AS total FROM master_leads.commercial_leads',
      )
    ).rows,
    [{ total: 0 }],
  );
});
void test('transporte falha sem vazar resposta inválida e é bloqueado fora de teste', async () => {
  await assert.rejects(
    listLocalMcpCatalog(local + '/unknown', 'lab-access'),
    /indisponível/,
  );
  const saved = process.env.NODE_ENV;
  Object.assign(process.env, { NODE_ENV: 'production' });
  try {
    assert.throws(() => localEndpoint(local + '/token'), /simulador local/);
  } finally {
    Object.assign(process.env, { NODE_ENV: saved });
  }
});

void test('renovação em trânsito não restaura credenciais desconectadas, substituídas ou com sessão revogada', async () => {
  for (const change of ['desconectar', 'substituir', 'revogar'] as const) {
    await authorize();
    await db.query(
      'UPDATE master_internal.mcp_credentials SET expires_at=now() WHERE connection_id=$1',
      [connection],
    );
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    beforeRefreshResponse = () => {
      entered();
      return waiting;
    };
    const pending = client.catalog(owner);
    const denied = assert.rejects(pending, {
      status: change === 'revogar' ? 403 : 409,
    });
    await started;
    try {
      if (change === 'desconectar') await client.disconnect(owner);
      if (change === 'substituir') await authorize();
      if (change === 'revogar')
        await db.query('DELETE FROM public.sessions WHERE user_id=$1', [
          owner.user.id,
        ]);
      const before = (
        await db.query(
          'SELECT ciphertext,status,refresh_id FROM master_internal.mcp_credentials',
        )
      ).rows;
      release();
      await denied;
      assert.deepEqual(
        (
          await db.query(
            'SELECT ciphertext,status,refresh_id FROM master_internal.mcp_credentials',
          )
        ).rows,
        before,
      );
      if (change === 'revogar') {
        owner.sessionToken = (
          await authenticate({ email: owner.user.email, password })
        ).raw;
        await db.query(
          'UPDATE master_internal.mcp_credentials SET refresh_until=now() WHERE connection_id=$1',
          [connection],
        );
        await assert.rejects(client.catalog(owner), { status: 409 });
      }
    } finally {
      release();
      beforeRefreshResponse = undefined;
    }
  }
});

void test('refresh omitido ou reutilizado após rotação exige novo consentimento e nunca é repetido', async () => {
  for (const fault of ['missing', 'unchanged'] as const) {
    await authorize();
    await db.query(
      'UPDATE master_internal.mcp_credentials SET expires_at=now() WHERE connection_id=$1',
      [connection],
    );
    rotationFault = fault;
    const prior = refreshes;
    try {
      await assert.rejects(client.catalog(owner), { status: 409 });
      assert.equal(refreshes, prior + 1);
      await assert.rejects(client.catalog(owner), { status: 409 });
      assert.equal(refreshes, prior + 1);
      assert.deepEqual(
        (
          await db.query(
            'SELECT status,ciphertext FROM master_internal.mcp_credentials',
          )
        ).rows,
        [{ status: 'REAUTENTICACAO', ciphertext: null }],
      );
    } finally {
      rotationFault = null;
    }
  }
});

void test('diagnóstico mínimo e recusa MCP invalidam somente a autorização atual', async () => {
  await authorize();
  assert.deepEqual(await client.diagnostics(owner), {
    status: 'AUTORIZADA',
    expired: false,
    reserved: false,
    reservationExpired: false,
  });
  for (const actor of actors.slice(1))
    await assert.rejects(client.diagnostics(actor), { status: 403 });
  mcpDenied = true;
  const previous = refreshes;
  try {
    await assert.rejects(client.catalog(owner), { status: 409 });
  } finally {
    mcpDenied = false;
  }
  assert.equal((await client.diagnostics(owner)).status, 'REAUTENTICACAO');
  await assert.rejects(client.catalog(owner), { status: 409 });
  assert.equal(refreshes, previous);
});

void test('perda após rotação antes da persistência mantém reserva e não repete token anterior', async () => {
  await authorize();
  await db.query(
    'UPDATE master_internal.mcp_credentials SET expires_at=now() WHERE connection_id=$1',
    [connection],
  );
  let fail = true;
  const intercepted: Db = {
    ...db,
    transaction: (fn) =>
      db.transaction((tx) =>
        fn({
          ...tx,
          query: async <T>(sql: string, params?: unknown[]) => {
            if (fail && sql.includes('SET ciphertext=$2,expires_at=')) {
              fail = false;
              throw new Error('Falha fictícia de persistência');
            }
            return tx.query<T>(sql, params);
          },
        }),
      ),
  };
  const faultClient = new LocalMcpAuthorization(
    intercepted,
    vault,
    connection,
    config(),
  );
  const previous = refreshes;
  await assert.rejects(faultClient.catalog(owner), { status: 409 });
  assert.equal(refreshes, previous + 1);
  assert.equal((await client.diagnostics(owner)).reserved, true);
  await assert.rejects(client.catalog(owner), { status: 409 });
  await db.query(
    'UPDATE master_internal.mcp_credentials SET refresh_until=now() WHERE connection_id=$1',
    [connection],
  );
  await assert.rejects(client.catalog(owner), { status: 409 });
  assert.equal(refreshes, previous + 1);
  assert.equal((await client.diagnostics(owner)).status, 'REAUTENTICACAO');
});

void test('resposta de catálogo em trânsito é descartada após substituição da autorização', async () => {
  await authorize();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  beforeCatalogResponse = () => {
    entered();
    return waiting;
  };
  const pending = assert.rejects(client.catalog(owner), { status: 409 });
  await started;
  try {
    await authorize();
    release();
    await pending;
  } finally {
    release();
    beforeCatalogResponse = undefined;
  }
  assert.equal((await client.diagnostics(owner)).status, 'AUTORIZADA');
});

void test('pausa invalida prova e rodada, preserva histórico; preparação é desabilitada; emergência não reabre', async () => {
  await authorize();
  const transition = (action: string) =>
    simulateMcpSafetyTransition(owner, { connectionId: connection, action });
  for (const actor of actors.slice(1))
    await assert.rejects(
      simulateMcpSafetyTransition(actor, {
        connectionId: connection,
        action: 'PAUSAR',
      }),
      { status: 403 },
    );
  await assert.rejects(
    simulateMcpSafetyTransition(
      { ...owner, sessionToken: actors[1].sessionToken },
      { connectionId: connection, action: 'PAUSAR' },
    ),
    { status: 403 },
  );
  await db.query(
    `UPDATE master_internal.integration_connections SET enabled=true,connection_status='OPERACIONAL',source_approved_at=now(),source_approved_by=$2,responsibility_scope_mode='SIMULACAO' WHERE id=$1`,
    [connection, owner.user.id],
  );
  const diagnostic = await readTechnicalView(
    owner.user,
    'diagnostico',
    new URLSearchParams(),
    owner.sessionToken,
  );
  assert.equal(diagnostic.tab, 'diagnostico');
  assert.equal(diagnostic.integration?.connection_status, 'OPERACIONAL');
  assert.equal(diagnostic.integration?.enabled, true);
  assert.equal(diagnostic.mcp.external, 'BLOQUEADA');
  assert.equal(diagnostic.mcp.realToolsAuthorized, 0);
  assert.equal(diagnostic.mcp.lifecycle, 'SOMENTE_SIMULACAO');
  assert.equal(
    connectionLabels.OPERACIONAL,
    'Operacional · execução real bloqueada',
  );
  await assert.rejects(client.catalog(owner), { status: 403 });
  await db.query(
    'INSERT INTO master_internal.integration_user_mappings(connection_id,external_responsible_id,profile_id,linked_by) VALUES($1,$2,$3,$4)',
    [connection, '17', actors[1].user.id, owner.user.id],
  );
  const {
    rows: [lead],
  } = await db.query<{ id: string }>(
    `INSERT INTO master_leads.commercial_leads(connection_id,company_id,demand_key,external_contact_id,captured_at) VALUES($1,'210917','901','901',now()-interval '1 minute') RETURNING id`,
    [connection],
  );
  await recordSimulatedCommercialObservation({
    id: randomUUID(),
    leadId: lead.id,
    companyId: '210917',
    contactId: '901',
    observedAt: new Date(),
    scope: 'COMERCIAL',
    caseStatus: 'ABERTO',
    externalResponsibleId: '17',
    snapshot: {
      displayName: 'Contato fictício',
      segment: null,
      services: [],
      eventDate: null,
    },
  });
  const beforeHistory = (
    await db.query(
      'SELECT * FROM master_leads.verified_commercial_history WHERE lead_id=$1',
      [lead.id],
    )
  ).rows;
  assert.ok(beforeHistory.length > 0);
  await db.query(
    `INSERT INTO master_internal.commercial_sync_runs(connection_id,expires_at,status) VALUES($1,now()+interval '1 minute','EXECUTANDO')`,
    [connection],
  );
  assert.equal((await transition('PAUSAR')).status, 'PAUSADA');
  assert.deepEqual(
    (
      await db.query(
        'SELECT information_status,commercial_scope_confirmed_at FROM master_leads.commercial_leads WHERE id=$1',
        [lead.id],
      )
    ).rows,
    [
      {
        information_status: 'DESATUALIZADA',
        commercial_scope_confirmed_at: null,
      },
    ],
  );
  assert.deepEqual(
    (
      await db.query(
        'SELECT * FROM master_leads.verified_commercial_history WHERE lead_id=$1',
        [lead.id],
      )
    ).rows,
    beforeHistory,
  );
  assert.deepEqual(
    (
      await db.query(
        'SELECT status FROM master_internal.commercial_sync_runs WHERE connection_id=$1',
        [connection],
      )
    ).rows,
    [{ status: 'PARCIAL' }],
  );
  await assert.rejects(client.begin(owner), { status: 409 });
  assert.equal((await client.diagnostics(owner)).status, 'REAUTENTICACAO');
  assert.equal((await transition('PREPARAR_HOMOLOGACAO')).enabled, false);
  await authorize();
  assert.equal(
    (await transition('REQUERER_REAUTENTICACAO')).status,
    'REAUTENTICACAO_NECESSARIA',
  );
  await assert.rejects(client.catalog(owner), { status: 409 });
  await transition('PREPARAR_HOMOLOGACAO');
  await authorize();
  assert.equal((await transition('DESCONECTAR')).status, 'DESCONECTADA');
  await transition('PREPARAR_HOMOLOGACAO');
  await authorize();
  assert.equal(
    (await transition('DESLIGAR_SEGURANCA')).status,
    'DESABILITADA_SEGURANCA',
  );
  await assert.rejects(transition('PREPARAR_HOMOLOGACAO'), { status: 409 });
  assert.deepEqual(
    (
      await db.query(
        'SELECT enabled,responsibility_scope_mode,responsibility_scope_valid_from FROM master_internal.integration_connections WHERE id=$1',
        [connection],
      )
    ).rows,
    [
      {
        enabled: false,
        responsibility_scope_mode: 'DESABILITADA',
        responsibility_scope_valid_from: null,
      },
    ],
  );
  assert.equal((await client.diagnostics(owner)).status, 'DESCONECTADA_LOCAL');
  await assert.rejects(client.begin(owner), { status: 409 });
});
