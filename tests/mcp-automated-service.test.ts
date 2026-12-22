import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { before, after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Profile } from '../lib/domain';
import { authenticate } from '../lib/server/auth';
import { database, closeDatabase, type Db } from '../lib/server/db';
import { hashPassword } from '../lib/server/security';
import { McpVault } from '../lib/server/mcp-crypto';
import {
  runSimulatedServiceTick,
  currentScheduledSlot,
  approveSimulatedService,
  stopSimulatedService,
  sealSimulatedServiceGrant,
} from '../lib/server/mcp-automated-service';
import { McpAuthorizationRejected } from '../lib/server/mcp-local-transport';
import { readTechnicalView } from '../lib/server/technical-settings';
import { readSellerLeads } from '../lib/server/seller-leads';
import type { CommercialMcpFixture } from '../lib/server/mcp-commercial-simulation';

Object.assign(process.env, {
  NODE_ENV: 'test',
  PGLITE_PATH: ':memory:',
  DATABASE_URL: '',
  NETLIFY: '',
  DATABASE_PROVIDER: '',
});
const password = 'Teste-ficticio-22!';
const vault = new McpVault('lab', new Map([['lab', randomBytes(32)]]));
const authorization = { company: '210917', mode: 'read' } as const;
let db: Db, connectionId: string, otherId: string;
const actors: { user: Profile; sessionToken: string }[] = [];
type Contact = { manager: number | null; open: boolean; name: string };
const contacts = new Map<number, Contact>();
let anchor = currentScheduledSlot(new Date());
let fixtureHook: (() => Promise<void>) | undefined;
let refreshHook: (() => Promise<void>) | undefined;
let renewals = 0,
  calls = 0,
  access = 'fixture-access',
  refresh = 'fixture-refresh';
let renewalFault: 'unchanged' | 'denied' | null = null;
let refused = false,
  invalidSource = false;
const fixture = {
  async refresh(previous: string) {
    renewals++;
    await refreshHook?.();
    if (renewalFault === 'denied' || previous !== refresh)
      throw new Error('refused');
    access = 'fixture-a-' + renewals;
    if (renewalFault !== 'unchanged') refresh = 'fixture-r-' + renewals;
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: 'Bearer',
      expires_in: 600,
      authorization,
    };
  },
  source(token: string): CommercialMcpFixture {
    assert.equal(token, access);
    function row(id: number, c: Contact) {
      return {
        id,
        full_name: c.name,
        assigned_to: c.manager === null ? null : { id: c.manager },
        is_case_opened: c.open,
        message: 'DADO FICTICIO PRIVADO',
      };
    }
    return {
      companyId: invalidSource ? 999 : 210917,
      access: 'read',
      async invoke(tool, input) {
        calls++;
        await fixtureHook?.();
        if (refused) throw new McpAuthorizationRejected();
        if (tool === 'get_subscriber' && 'subscriber_id' in input) {
          const c = contacts.get(input.subscriber_id);
          return c ? row(input.subscriber_id, c) : {};
        }
        if (tool === 'search_subscribers' && 'assigned_manager_id' in input) {
          const matching = [...contacts]
            .filter(
              ([, c]) => c.open && c.manager === input.assigned_manager_id,
            )
            .map(([id, c]) => row(id, c));
          return { count: matching.length, next: null, results: matching };
        }
        throw new Error('Ferramenta indevida.');
      },
    };
  },
};
const tick = (previous = false, override?: Db) =>
  runSimulatedServiceTick(
    connectionId,
    vault,
    fixture,
    { slot: new Date(anchor.valueOf() - (previous ? 60000 : 0)) },
    override,
  );
async function prepare(expires = 600) {
  await stopSimulatedService(actors[0], connectionId, 'PAUSA');
  await db.query(
    "UPDATE master_internal.integration_connections SET enabled=true,connection_status='OPERACIONAL',source_approved_at=clock_timestamp(),source_approved_by=$2,responsibility_scope_mode='SIMULACAO' WHERE id=$1",
    [connectionId, actors[0].user.id],
  );
  access = 'fixture-access';
  refresh = 'fixture-refresh';
  await db.query(
    `INSERT INTO master_internal.mcp_credentials(connection_id,ciphertext,expires_at,status) VALUES($1,$2,clock_timestamp()+make_interval(secs=>$3),'AUTORIZADA') ON CONFLICT(connection_id) DO UPDATE SET ciphertext=excluded.ciphertext,expires_at=excluded.expires_at,status='AUTORIZADA',refresh_id=NULL,refresh_until=NULL`,
    [
      connectionId,
      sealSimulatedServiceGrant(vault, connectionId, {
        access,
        refresh,
        authorization,
      }),
      expires,
    ],
  );
  assert.equal(await approveSimulatedService(actors[0], connectionId), true);
  assert.ok(
    (
      await db.query<{ total: number }>(
        "SELECT count(*)::int AS total FROM master_internal.integration_audit_log WHERE connection_id=$1 AND actor_id=$2 AND action='CONFIGURACAO_ALTERADA'",
        [connectionId, actors[0].user.id],
      )
    ).rows[0].total > 0,
  );
  anchor = currentScheduledSlot(new Date());
}
async function service<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
) {
  return db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE master_mcp_service');
    return tx.query<T>(sql, params);
  });
}

before(async () => {
  db = await database();
  for (const file of (await readdir('db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort())
    await db.exec(await readFile('db/migrations/' + file, 'utf8'));
  const hash = await hashPassword(password);
  for (const [index, role] of [
    'ADMIN',
    'ADMIN',
    'VENDEDOR',
    'VENDEDOR',
  ].entries()) {
    const {
      rows: [user],
    } = await db.query<Profile>(
      `INSERT INTO public.profiles(name,email,password_hash,role,phone,commercial_area) VALUES($1,$2,$3,$4,'11999999999',CASE WHEN $4='VENDEDOR' THEN 'CASAMENTO' END) RETURNING id,name,email,role,active,status`,
      ['Fictício ' + index, `service-${index}@example.test`, hash, role],
    );
    if (index === 0)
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
  otherId = (
    await db.query<{ id: string }>(
      "INSERT INTO master_internal.integration_connections(provider,company_id) VALUES('BOTCONVERSA','999') RETURNING id",
    )
  ).rows[0].id;
  for (let index = 1; index < actors.length; index++)
    await db.query(
      `INSERT INTO master_internal.integration_user_mappings(connection_id,external_responsible_id,profile_id,linked_by,linked_at,exclusive_confirmed_at,exclusive_confirmed_by) VALUES($1,$2,$3,$4,now()-interval '2 minutes',now()-interval '1 minute',$4)`,
      [
        connectionId,
        String(16 + index),
        actors[index].user.id,
        actors[0].user.id,
      ],
    );
});
after(async () => {
  await closeDatabase();
});

void test('serviço separado, desabilitado por padrão, sem privilégios de usuário, cofre ou escrita direta', async () => {
  assert.equal((await tick()).status, 'BLOQUEADA');
  assert.equal(
    (await runSimulatedServiceTick(otherId, vault, fixture)).status,
    'BLOQUEADA',
  );
  const {
    rows: [role],
  } = await db.query<{
    rolcanlogin: boolean;
    rolbypassrls: boolean;
    rolsuper: boolean;
  }>(
    'SELECT rolcanlogin,rolbypassrls,rolsuper FROM pg_roles WHERE rolname=$1',
    ['master_mcp_service'],
  );
  assert.deepEqual(role, {
    rolcanlogin: false,
    rolbypassrls: false,
    rolsuper: false,
  });
  for (const sql of [
    'SELECT * FROM public.profiles',
    "UPDATE public.profiles SET name='alterado'",
    'SELECT * FROM public.appointments',
    'SELECT * FROM public.sales_targets',
    'SELECT * FROM master_internal.mcp_credentials',
    'SELECT * FROM master_internal.integration_user_mappings',
    'SELECT * FROM master_leads.verified_commercial_history',
    'SELECT master_automation.approve_simulation(NULL,60)',
    "SELECT master_automation.owner_stop(NULL,'SEGURANCA')",
    'SELECT master_automation.apply_owner_observation(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)',
  ])
    await assert.rejects(service(sql), { code: '42501' });
  for (const actor of actors.slice(1))
    await assert.rejects(approveSimulatedService(actor, connectionId), {
      status: 403,
    });
  await assert.rejects(
    approveSimulatedService(
      { ...actors[0], sessionToken: actors[1].sessionToken },
      connectionId,
    ),
    { status: 403 },
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE master_app');
      await tx.query('SELECT master_automation.reserve_run(NULL,NULL,55000)');
    }),
    { code: '42501' },
  );
  assert.equal(calls, 0);
});

void test('agendamento independente de sessão, idempotência e isolamento comercial', async () => {
  await prepare();
  await db.query('DELETE FROM public.sessions WHERE user_id=$1', [
    actors[0].user.id,
  ]);
  contacts.set(901, { manager: 18, open: true, name: 'Lead fictício A' });
  contacts.set(902, { manager: 19, open: true, name: 'Lead fictício B' });
  contacts.set(903, { manager: 99, open: true, name: 'DADO FICTICIO PRIVADO' });
  const first = await tick(true);
  assert.ok(['CONCLUIDA', 'PARCIAL'].includes(first.status));
  const prior = calls;
  assert.equal((await tick(true)).status, 'REPETIDA');
  assert.equal(calls, prior);
  const { rows } = await db.query<{ id: string; external_contact_id: string }>(
    'SELECT id,external_contact_id FROM master_leads.commercial_leads ORDER BY external_contact_id',
  );
  assert.deepEqual(
    rows.map((row) => row.external_contact_id),
    ['901', '902'],
  );
  const sellerA = await readSellerLeads(actors[2].user, actors[2].sessionToken);
  const sellerB = await readSellerLeads(actors[3].user, actors[3].sessionToken);
  assert.deepEqual(
    sellerA.leads.map((l) => l.id),
    [rows[0].id],
  );
  assert.deepEqual(
    sellerB.leads.map((l) => l.id),
    [rows[1].id],
  );
  contacts.set(901, { manager: 99, open: true, name: 'DADO FICTICIO PRIVADO' });
  await delay(5);
  await tick();
  assert.equal(
    (await readSellerLeads(actors[2].user, actors[2].sessionToken)).leads
      .length,
    0,
  );
  const history = await db.query(
    'SELECT display_name FROM master_leads.verified_commercial_history',
  );
  assert.ok(history.rows.length > 0);
  assert.ok(!JSON.stringify(history.rows).includes('PRIVADO'));
  actors[0].sessionToken = (
    await authenticate({ email: actors[0].user.email, password })
  ).raw;
  const view = await readTechnicalView(
    actors[0].user,
    'diagnostico',
    new URLSearchParams(),
    actors[0].sessionToken,
  );
  assert.equal(view.tab, 'diagnostico');
  assert.ok(view.automation?.last_started);
  assert.equal(view.mcp.realToolsAuthorized, 0);
  assert.ok(!JSON.stringify(view).includes('fixture-refresh'));
  assert.ok(!JSON.stringify(view).includes('ciphertext'));
});

void test('duas chamadas concorrentes e resposta tardia após desligamento não gravam', async () => {
  await prepare();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  fixtureHook = () => {
    entered();
    return waiting;
  };
  const pending = tick(true);
  await started;
  try {
    assert.equal((await tick()).status, 'OCUPADA');
    const before = (
      await db.query(
        'SELECT * FROM master_leads.verified_commercial_history ORDER BY id',
      )
    ).rows;
    assert.equal(
      await stopSimulatedService(actors[0], connectionId, 'PAUSA'),
      true,
    );
    release();
    assert.equal((await pending).status, 'EXPIRADA');
    assert.deepEqual(
      (
        await db.query(
          'SELECT * FROM master_leads.verified_commercial_history ORDER BY id',
        )
      ).rows,
      before,
    );
    assert.equal((await tick()).status, 'BLOQUEADA');
  } finally {
    release();
    fixtureHook = undefined;
  }
});

void test('renovação rotacionada exclusivamente e recusada sem replay', async () => {
  await prepare(10);
  const before = renewals;
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  refreshHook = () => {
    entered();
    return waiting;
  };
  const pending = tick(true);
  await started;
  try {
    assert.equal((await tick()).status, 'OCUPADA');
    release();
    const result = await pending;
    assert.ok(['CONCLUIDA', 'PARCIAL'].includes(result.status), result.status);
  } finally {
    release();
    refreshHook = undefined;
  }
  await tick();
  assert.equal(renewals, before + 1);
  const {
    rows: [cred],
  } = await db.query<{ ciphertext: unknown; refresh_id: string | null }>(
    'SELECT ciphertext,refresh_id FROM master_internal.mcp_credentials WHERE connection_id=$1',
    [connectionId],
  );
  assert.equal(cred.refresh_id, null);
  assert.ok(!JSON.stringify(cred).includes('fixture-r-'));
  await prepare(10);
  renewalFault = 'unchanged';
  const old = renewals;
  try {
    assert.equal((await tick(true)).status, 'REAUTENTICACAO');
    assert.equal((await tick()).status, 'BLOQUEADA');
    assert.equal(renewals, old + 1);
  } finally {
    renewalFault = null;
  }
});

void test('reserva expirada recupera checkpoint; geração substituída bloqueia resposta antiga', async () => {
  await prepare();
  const {
    rows: [run],
  } = await service<{ run_id: string; result: string }>(
    'SELECT * FROM master_automation.reserve_run($1,$2,55000)',
    [connectionId, new Date(anchor.valueOf() - 60000)],
  );
  assert.equal(run.result, 'RESERVADA');
  assert.equal(
    (
      await service(
        'SELECT result FROM master_automation.take_credential($1,90)',
        [run.run_id],
      )
    ).rows[0].result,
    'AUTORIZADA',
  );
  const manager = (
    await db.query<{ id: string }>(
      'SELECT id FROM master_internal.integration_user_mappings WHERE connection_id=$1 AND external_responsible_id=$2',
      [connectionId, '17'],
    )
  ).rows[0].id;
  const pages = JSON.stringify({ [manager]: 2 });
  assert.equal(
    (
      await service(
        'SELECT master_automation.checkpoint($1,NULL,$2,$3,0,0,0,1,4,NULL) AS ok',
        [run.run_id, manager, pages],
      )
    ).rows[0].ok,
    true,
  );
  await db.query(
    "UPDATE master_internal.commercial_sync_runs SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
    [run.run_id],
  );
  const {
    rows: [resumed],
  } = await service<{
    run_id: string;
    result: string;
    discovery_pages: unknown;
  }>('SELECT * FROM master_automation.reserve_run($1,$2,55000)', [
    connectionId,
    anchor,
  ]);
  assert.equal(resumed.result, 'RESERVADA');
  assert.deepEqual(resumed.discovery_pages, { [manager]: 2 });
  assert.equal(
    (
      await service('SELECT master_automation.check_run($1) AS ok', [
        run.run_id,
      ])
    ).rows[0].ok,
    false,
  );
  assert.equal(
    (
      await db.query(
        'SELECT status FROM master_internal.commercial_sync_runs WHERE id=$1',
        [run.run_id],
      )
    ).rows[0].status,
    'EXPIRADA',
  );
  await prepare();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  fixtureHook = () => {
    entered();
    return waiting;
  };
  const pending = tick(true);
  await started;
  try {
    const before = (
      await db.query(
        'SELECT * FROM master_leads.verified_commercial_history ORDER BY id',
      )
    ).rows;
    await db.query(
      'UPDATE master_internal.mcp_credentials SET ciphertext=$2 WHERE connection_id=$1',
      [
        connectionId,
        sealSimulatedServiceGrant(vault, connectionId, {
          access,
          refresh,
          authorization,
        }),
      ],
    );
    release();
    assert.equal((await pending).status, 'EXPIRADA');
    assert.deepEqual(
      (
        await db.query(
          'SELECT * FROM master_leads.verified_commercial_history ORDER BY id',
        )
      ).rows,
      before,
    );
  } finally {
    release();
    fixtureHook = undefined;
  }
});

void test('perda de persistência da rotação deixa reserva ambígua e exige reautenticação', async () => {
  await prepare(10);
  const before = renewals;
  const intercepted: Db = {
    ...db,
    transaction: (fn) =>
      db.transaction((tx) =>
        fn({
          ...tx,
          query: async <T>(sql: string, params?: unknown[]) => {
            if (sql.includes('finish_refresh'))
              throw new Error('Falha fictícia');
            return tx.query<T>(sql, params);
          },
        }),
      ),
  };
  assert.equal((await tick(true, intercepted)).status, 'FALHA');
  assert.equal(renewals, before + 1);
  assert.ok(
    (
      await db.query(
        'SELECT refresh_id FROM master_internal.mcp_credentials WHERE connection_id=$1',
        [connectionId],
      )
    ).rows[0].refresh_id,
  );
  await db.query(
    "UPDATE master_internal.mcp_credentials SET refresh_until=clock_timestamp()-interval '1 second' WHERE connection_id=$1",
    [connectionId],
  );
  assert.equal((await tick()).status, 'REAUTENTICACAO');
  assert.equal(renewals, before + 1);
});

void test('credencial substituída logo após rotação não autoriza a rodada anterior', async () => {
  await prepare(10);
  const before = calls;
  const intercepted: Db = {
    ...db,
    transaction: async (fn) => {
      let rotated = false;
      const result = await db.transaction((tx) =>
        fn({
          ...tx,
          query: async <T>(sql: string, params?: unknown[]) => {
            const response = await tx.query<T>(sql, params);
            if (sql.includes('finish_refresh')) rotated = true;
            return response;
          },
        }),
      );
      if (rotated)
        await db.query(
          'UPDATE master_internal.mcp_credentials SET ciphertext=$2 WHERE connection_id=$1',
          [
            connectionId,
            sealSimulatedServiceGrant(vault, connectionId, {
              access,
              refresh,
              authorization,
            }),
          ],
        );
      return result;
    },
  };
  assert.equal((await tick(true, intercepted)).status, 'EXPIRADA');
  assert.equal(calls, before);
  assert.equal(
    (
      await db.query(
        'SELECT status FROM master_internal.mcp_credentials WHERE connection_id=$1',
        [connectionId],
      )
    ).rows[0].status,
    'AUTORIZADA',
  );
});

void test('revogação da concessão do proprietário invalida a aprovação e as provas, sem depender do seu login', async () => {
  await prepare();
  await tick(true);
  await db.query(
    'UPDATE master_internal.special_access SET revoked_at=clock_timestamp() WHERE profile_id=$1',
    [actors[0].user.id],
  );
  assert.equal((await tick()).status, 'BLOQUEADA');
  assert.equal(
    (
      await db.query(
        'SELECT connection_status FROM master_internal.integration_connections WHERE id=$1',
        [connectionId],
      )
    ).rows[0].connection_status,
    'DESABILITADA_SEGURANCA',
  );
  assert.equal(
    (
      await db.query(
        'SELECT count(*)::int AS count FROM master_leads.commercial_leads WHERE commercial_scope_confirmed_at IS NOT NULL',
      )
    ).rows[0].count,
    0,
  );
  // Restore only the fictitious identity for the independent emergency test.
  await db.query(
    'UPDATE master_internal.special_access SET revoked_at=NULL WHERE profile_id=$1',
    [actors[0].user.id],
  );
  actors[0].sessionToken = (
    await authenticate({ email: actors[0].user.email, password })
  ).raw;
  assert.equal((await tick()).status, 'BLOQUEADA');
});

void test('falha transitória da origem não confirma dados vencidos e próxima rodada reconcilia', async () => {
  await prepare();
  const before = calls;
  const future = new Date(anchor.valueOf() + 180000);
  assert.equal(
    (
      await runSimulatedServiceTick(connectionId, vault, fixture, {
        slot: future,
      })
    ).status,
    'ATRASADA',
  );
  assert.equal(calls, before);
  contacts.set(902, { manager: 19, open: true, name: 'Lead fictício B' });
  fixtureHook = async () => {
    throw new Error('Falha fictícia de rede');
  };
  try {
    const failed = await tick(true);
    assert.ok(['PARCIAL', 'FALHA'].includes(failed.status));
  } finally {
    fixtureHook = undefined;
  }
  assert.equal(
    (await readSellerLeads(actors[3].user, actors[3].sessionToken)).leads
      .length,
    0,
  );
  await tick();
  assert.equal(
    (await readSellerLeads(actors[3].user, actors[3].sessionToken)).leads
      .length,
    1,
  );
});

void test('recusa MCP, contexto inválido e emergência removem provas e conservam histórico', async () => {
  await prepare();
  refused = true;
  try {
    assert.equal((await tick(true)).status, 'REAUTENTICACAO');
    assert.equal((await tick()).status, 'BLOQUEADA');
  } finally {
    refused = false;
  }
  await prepare();
  invalidSource = true;
  try {
    assert.equal((await tick()).status, 'SEGURANCA');
  } finally {
    invalidSource = false;
  }
  assert.equal(await approveSimulatedService(actors[0], connectionId), false);
  assert.equal(
    (
      await db.query(
        'SELECT enabled FROM master_internal.integration_connections WHERE id=$1',
        [connectionId],
      )
    ).rows[0].enabled,
    false,
  );
  assert.equal(
    (
      await db.query(
        'SELECT count(*)::int AS count FROM master_leads.commercial_leads WHERE commercial_scope_confirmed_at IS NOT NULL',
      )
    ).rows[0].count,
    0,
  );
  assert.ok(
    (
      await db.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM master_leads.verified_commercial_history',
      )
    ).rows[0].count > 0,
  );
  Object.assign(process.env, { NODE_ENV: 'production' });
  try {
    await assert.rejects(tick(), /isolado/);
  } finally {
    Object.assign(process.env, { NODE_ENV: 'test' });
  }
});
