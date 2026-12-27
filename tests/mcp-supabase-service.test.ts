import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { before, after, test } from 'node:test';
import type { Profile } from '../lib/domain';
import { database, closeDatabase, type Db } from '../lib/server/db';
import { authenticate } from '../lib/server/auth';
import { hashPassword } from '../lib/server/security';
import { withSpecialCapability } from '../lib/server/special-access';
import { McpVault } from '../lib/server/mcp-crypto';
import {
  prepareRealService,
  approveRealService,
  stopRealService,
} from '../lib/server/mcp-automated-service';
import { currentScheduledSlot } from '../lib/server/mcp-service-runner';
import { runRealServiceTick } from '../lib/server/mcp-real-service';
import {
  readSupabaseQuota,
  quotaHasHeadroom,
} from '../lib/server/mcp-supabase-quota';
import {
  authorizedSlot,
  createSupabaseHandler,
} from '../lib/server/mcp-supabase-handler';
import { requestWorkerMcp } from '../lib/server/mcp-homologation';
import {
  withCommercialMcpSource,
  McpSecurityRejected,
} from '../lib/server/mcp-local-transport';
import { readSellerLeads } from '../lib/server/seller-leads';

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
const json = (data: unknown) =>
  new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  });
const clientId = 'fixture-corporate-client';
const password = 'FicticioMcp!123';
const vault = new McpVault(
  'test-real',
  new Map([['test-real', randomBytes(32)]]),
);
let db: Db, connectionId: string;
const actors: { user: Profile; sessionToken: string }[] = [];
let calls: string[] = [];
let mode = 'read';
const request = async (
  _destination: string,
  init: RequestInit,
): Promise<Response> => {
  if (init.method === 'DELETE') return new Response(null, { status: 204 });
  if (typeof init.body !== 'string') throw new Error('Corpo inválido');
  const rpc = JSON.parse(init.body);
  const reply = (result: unknown) =>
    json({ jsonrpc: '2.0', id: rpc.id, result });
  switch (rpc.method) {
    case 'initialize':
      return reply({
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '1' },
      });
    case 'notifications/initialized':
      return new Response(null, { status: 202 });
    case 'tools/list':
      return reply({ tools });
    case 'tools/call': {
      const { name, arguments: args } = rpc.params;
      calls.push(name);
      let value: unknown;
      const row = {
        id: 901,
        full_name: 'Lead fictício',
        assigned_to: { id: 18 },
        is_case_opened: true,
        private: 'NÃO PERSISTIR',
      };
      switch (name) {
        case 'list_companies':
          value = { result: [{ company_id: 210917 }] };
          break;
        case 'get_connection_info':
          value = { company: { id: 210917 }, access_level: mode };
          break;
        case 'search_subscribers':
          value = {
            count: args.assigned_manager_id === 18 ? 1 : 0,
            next: null,
            results: args.assigned_manager_id === 18 ? [row] : [],
          };
          break;
        case 'get_subscriber':
          value = row;
          break;
        default:
          throw new Error('Ferramenta indevida');
      }
      return reply({ structuredContent: value });
    }
    default:
      throw new Error('Operação indevida');
  }
};
async function service<T>(sql: string, params: unknown[] = []) {
  return db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE master_mcp_service');
    return tx.query<T>(sql, params);
  });
}
async function prepare() {
  assert.equal(await prepareRealService(actors[0], connectionId), true);
  for (const [idx, id] of [
    [1, 17],
    [2, 18],
  ]) {
    await withSpecialCapability(
      actors[0].user,
      'technical:mapping',
      async (tx) => {
        await tx.query(
          'SELECT master_internal.manage_commercial_mapping($1,$2,$3,$4,$5)',
          ['CRIAR', null, String(id), actors[idx].user.id, true],
        );
      },
      actors[0].sessionToken,
    );
  }
  assert.equal(
    await approveRealService(
      actors[0],
      connectionId,
      vault,
      clientId,
      {
        access: 'fictitious-access',
        refresh: 'fictitious-refresh',
        authorization: { company: '210917', mode: 'read' },
      },
      new Date(Date.now() + 600000),
      true,
    ),
    true,
  );
}
before(async () => {
  db = await database();
  for (const file of (await readdir('db/migrations'))
    .filter((x) => x.endsWith('.sql'))
    .sort())
    await db.exec(await readFile('db/migrations/' + file, 'utf8'));
  const hash = await hashPassword(password);
  for (const [i, role] of ['ADMIN', 'ADMIN', 'VENDEDOR'].entries()) {
    const {
      rows: [user],
    } = await db.query<Profile>(
      "INSERT INTO public.profiles(name,email,password_hash,role,phone,commercial_area) VALUES($1,$2,$3,$4,'11999999999',CASE WHEN $4='VENDEDOR' THEN 'CASAMENTO' END) RETURNING id,name,email,role,active,status",
      ['Fictício ' + i, 'real-' + i + '@example.test', hash, role],
    );
    if (i === 0)
      await db.query(
        "INSERT INTO master_internal.special_access(profile_id,access_kind) VALUES($1,'TECHNICAL_OWNER')",
        [user.id],
      );
    actors.push({
      user,
      sessionToken: (await authenticate({ email: user.email, password })).raw,
    });
  }
  connectionId = (
    await db.query<{ id: string }>(
      "INSERT INTO master_internal.integration_connections(provider,company_id) VALUES('BOTCONVERSA','210917') RETURNING id",
    )
  ).rows[0].id;
});
after(async () => closeDatabase());

void test('real executor remains blocked without corporate approval, dispatch and quota; least privilege', async () => {
  const slot = currentScheduledSlot(new Date(), 120);
  assert.equal(
    (
      await runRealServiceTick(
        connectionId,
        clientId,
        slot,
        vault,
        db,
        performance.now(),
        request,
      )
    ).status,
    'BLOQUEADA',
  );
  await assert.rejects(prepareRealService(actors[1], connectionId), {
    status: 403,
  });
  await assert.rejects(
    service('SELECT master_automation.allocate_dispatch($1,$2)', [
      connectionId,
      slot,
    ]),
    { code: '42501' },
  );
  await assert.rejects(
    service('SELECT master_automation.reserve_run_core($1,$2,55000)', [
      connectionId,
      slot,
    ]),
    { code: '42501' },
  );
  await assert.rejects(
    service('SELECT * FROM master_internal.mcp_dispatch_days'),
    { code: '42501' },
  );
  await assert.rejects(
    service('SELECT * FROM master_internal.mcp_quota_baseline'),
    { code: '42501' },
  );
  await assert.rejects(
    service('SELECT master_automation.allocate_dispatch_core($1,$2)', [connectionId, slot]),
    { code: '42501' },
  );
  await assert.rejects(
    service('SELECT master_automation.record_quota($1,$2,0,0,0)', [connectionId, slot]),
    { code: '42501' },
  );
  await assert.rejects(
    async () =>
      requestWorkerMcp('https://mcp.botconversa.com.br/mcp/connector', {
        method: 'POST',
      }),
    /bloqueada/,
  );
  assert.deepEqual(calls, []);
});

void test('owner-approved real path with fictitious MCP, exact company, scope and dispatch deduplication', async () => {
  await prepare();
  const slot = currentScheduledSlot(new Date(), 120);
  const alloc = async () =>
    (
      await db.query<{ ok: boolean }>(
        'SELECT master_automation.allocate_dispatch($1,$2) AS ok',
        [connectionId, slot],
      )
    ).rows[0].ok;
  assert.equal(await alloc(), false);
  await db.exec(
    "INSERT INTO master_internal.mcp_quota_baseline(measured_at,cycle_ends_at,invocations,egress_bytes,logs_bytes) VALUES(clock_timestamp()-interval '8 days',clock_timestamp()+interval '20 days',100,1000,1000)",
  );
  assert.equal(await alloc(), false);
  await db.exec(
    "UPDATE master_internal.mcp_quota_baseline SET measured_at=clock_timestamp(),logs_bytes=699999999",
  );
  assert.equal(await alloc(), false);
  await db.exec('UPDATE master_internal.mcp_quota_baseline SET logs_bytes=1000');
  assert.equal(await alloc(), true);
  assert.equal(await alloc(), false);
  assert.equal(
    (await db.query<{ count: number }>('SELECT count FROM master_internal.mcp_dispatch_days')).rows[0].count,
    1,
  );
  const blocked = await service<{ result: string }>(
    'SELECT * FROM master_automation.reserve_real_run($1,$2,55000)',
    [connectionId, slot],
  );
  assert.equal(blocked.rows[0].result, 'BLOQUEADA');
  const [a, b] = await Promise.all([
    runRealServiceTick(
      connectionId,
      clientId,
      slot,
      vault,
      db,
      performance.now(),
      request,
    ),
    runRealServiceTick(
      connectionId,
      clientId,
      slot,
      vault,
      db,
      performance.now(),
      request,
    ),
  ]);
  assert.ok([a.status, b.status].includes('BLOQUEADA'));
  assert.ok(
    [a.status, b.status].some((v) => ['CONCLUIDA', 'PARCIAL'].includes(v)),
    JSON.stringify([a, b]),
  );
  assert.deepEqual(calls.slice(0, 2), [
    'list_companies',
    'get_connection_info',
  ]);
  assert.ok(calls.includes('search_subscribers'));
  assert.equal(
    (await readSellerLeads(actors[2].user, actors[2].sessionToken)).leads
      .length,
    1,
  );
  assert.ok(
    !JSON.stringify(
      (await db.query('SELECT * FROM master_leads.verified_commercial_history'))
        .rows,
    ).includes('NÃO PERSISTIR'),
  );
  const info = await service<{ result: string }>(
    'SELECT * FROM master_automation.reserve_run($1,$2,55000)',
    [connectionId, slot],
  );
  assert.equal(info.rows[0].result, 'BLOQUEADA');
});

void test('a quota change after allocation blocks the local round and invalidates current observations', async () => {
  // Use a fresh slot in the same authorized local connection without waiting
  // for the clock, by clearing previous technical dispatch state only.
  const slot = currentScheduledSlot(new Date(), 120);
  await db.query(
    'UPDATE master_internal.mcp_service_control SET last_dispatch=NULL,claimed_dispatch=NULL,quota_dispatch=NULL WHERE connection_id=$1',
    [connectionId],
  );
  assert.equal(
    (
      await db.query<{ ok: boolean }>(
        'SELECT master_automation.allocate_dispatch($1,$2) AS ok',
        [connectionId, slot],
      )
    ).rows[0].ok,
    true,
  );
  await db.exec('UPDATE master_internal.mcp_quota_baseline SET logs_bytes=700000000');
  const prior = calls.length;
  assert.equal(
    (
      await runRealServiceTick(
        connectionId,
        clientId,
        slot,
        vault,
        db,
        performance.now(),
        request,
      )
    ).status,
    'COTA_BLOQUEADA',
  );
  assert.equal(calls.length, prior);
  assert.equal(
    (await readSellerLeads(actors[2].user, actors[2].sessionToken)).leads
      .length,
    0,
  );
  assert.ok(
    (await db.query('SELECT * FROM master_leads.verified_commercial_history'))
      .rows.length > 0,
  );
  assert.equal(
    (
      await db.query<{ ok: boolean }>(
        'SELECT master_automation.allocate_dispatch($1,$2) AS ok',
        [connectionId, slot],
      )
    ).rows[0].ok,
    false,
  );
  assert.equal(await stopRealService(actors[0], connectionId, 'PAUSA'), true);
});

void test('machine signature is scoped to one slot; disabled handler opens no database', async () => {
  const slot = Math.floor(Date.now() / 120000) * 120,
    secret = randomBytes(32).toString('base64url');
  const sig = createHmac('sha256', secret).update(String(slot)).digest('hex');
  const req = new Request('https://example.test', {
    method: 'POST',
    headers: { 'x-maju-slot': String(slot), 'x-maju-signature': sig },
  });
  assert.equal(authorizedSlot(req, secret)?.valueOf(), slot * 1000);
  assert.equal(authorizedSlot(req, secret, slot * 1000 + 120000), null);
  assert.equal(
    authorizedSlot(req, randomBytes(32).toString('base64url')),
    null,
  );
  const handler = createSupabaseHandler(
    () => false,
    () => {
      throw Error('config read');
    },
    async () => {
      throw Error('DB reached');
    },
  );
  assert.equal((await handler(req)).status, 503);
});

void test('meter plan, cycle, units and thresholds fail closed', async () => {
  const at = new Date('2026-12-23T12:24:00Z'),
    start = '2026-12-12T00:00:00Z',
    end = '2027-01-12T00:00:00Z';
  const fakeFetch = async (input: RequestInfo | URL) => {
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    assert.equal(url.hostname, 'api.supabase.com');
    if (url.pathname.endsWith('/billing/subscription'))
      return json({
        data: {
          type: 'billing_subscription',
          id: 'fixture-org',
          attributes: { plan: { id: 'free' }, billing_cycle: { start, end } },
        },
      });
    if (url.pathname.endsWith('/usage-meter-catalog'))
      return json({
        data: ['function_invocations', 'egress', 'logs_ingested'].map((id) => ({
          id,
          attributes: {
            unit: id === 'function_invocations' ? 'invocation' : 'byte',
            cycle_aggregation: 'sum',
          },
        })),
      });
    const id = url.pathname.split('/').at(-1);
    return json({
      data: {
        type: 'organization_usage_meter',
        id,
        attributes: {
          start_at: start,
          end_at: '2026-12-23T13:00:00Z',
          aggregation: 'sum',
          summary: { quantity: 100 },
        },
      },
    });
  };
  assert.deepEqual(
    await readSupabaseQuota(
      'fixture-org',
      'fictional-meter-token',
      fakeFetch,
      at,
    ),
    { invocations: 100, egress: 100, logs: 100 },
  );
  assert.equal(
    quotaHasHeadroom({ invocations: 350000, egress: 0, logs: 0 }),
    false,
  );
  assert.equal(
    quotaHasHeadroom({ invocations: 0, egress: 3500000000, logs: 0 }),
    false,
  );
  assert.equal(
    quotaHasHeadroom({ invocations: 0, egress: 0, logs: 700000000 }),
    false,
  );
  await assert.rejects(
    readSupabaseQuota(
      'fixture-org',
      'fictional-meter-token',
      async () => new Response(null, { status: 403 }),
      at,
    ),
  );
});

void test('the real tool adapter refuses broad access before subscriber calls', async () => {
  calls = [];
  mode = 'write';
  try {
    await assert.rejects(
      withCommercialMcpSource(
        (init) => request('fictitious', init),
        'fictional-token',
        10000,
        async (source) => source.detail(901),
        () => {},
      ),
      McpSecurityRejected,
    );
    assert.deepEqual(calls, ['list_companies', 'get_connection_info']);
  } finally {
    mode = 'read';
  }
});
