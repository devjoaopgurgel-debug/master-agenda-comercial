import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
  appendFile,
  unlink,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import pg from 'pg';
import { authenticate, forgot, sessionUser } from '../lib/server/auth';
import { closeDatabase } from '../lib/server/db';
import { hashPassword, digest, token } from '../lib/server/security';
import { randomUUID, randomBytes } from 'node:crypto';
import { McpVault } from '../lib/server/mcp-crypto';
import { changeLeadClassification, readLeadDetail, readLeadHistoryDetail, readLeadView } from '../lib/server/commercial-leads';
import { getSpecialCapabilities } from '../lib/server/special-access';
import { archiveMember, revokeSessions, saveMember } from '../lib/server/team';
import type { Profile } from '../lib/domain';

const binaries = process.argv[2];
if (!binaries)
  throw new Error(
    'Informe o diretório bin de uma instalação PostgreSQL local.',
  );
const root = path.resolve('data');
await mkdir(root, { recursive: true });
const folder = await mkdtemp(path.join(root, 'security-pg-'));
const data = path.join(folder, 'cluster');
const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const address = socket.address();
assert.ok(address && typeof address !== 'string');
const port = address.port;
await new Promise<void>((resolve) => {
  socket.close(() => resolve());
});

const binary = (name: string, args: string[], env?: NodeJS.ProcessEnv) =>
  execFileSync(
    path.join(binaries, name + (process.platform === 'win32' ? '.exe' : '')),
    args,
    {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 90000,
      env,
      stdio: name === 'pg_ctl' ? 'inherit' : 'pipe',
    },
  );
const bootstrapPassword = token();
const runtimePassword = token();
const ownerPassword = token();
const passwordFile = path.join(folder, 'bootstrap.pw');
await writeFile(passwordFile, bootstrapPassword, { mode: 0o600 });
try {
  binary('initdb', [
    '-D',
    data,
    '-U',
    'lab_bootstrap',
    '-A',
    'scram-sha-256',
    '--no-locale',
    '-E',
    'UTF8',
    '--pwfile=' + passwordFile,
  ]);
} finally {
  await unlink(passwordFile);
}
await appendFile(
  path.join(data, 'postgresql.conf'),
  `\nlisten_addresses = '127.0.0.1'\nport = ${port}\nmax_connections = 18\n`,
);
binary('pg_ctl', [
  'start',
  '-D',
  data,
  '-l',
  path.join(folder, 'server.log'),
  '-w',
  '-t',
  '25',
]);

const clients: pg.Client[] = [];
async function connect(
  user: string,
  password: string,
  database = 'foundation_lab',
) {
  const client = new pg.Client({
    host: '127.0.0.1',
    port,
    user,
    password,
    database,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  clients.push(client);
  return client;
}

async function existingRecords(client: pg.Client) {
  const tables = [
    'profiles', 'profile_commercial_areas', 'sessions', 'password_resets',
    'appointments', 'appointment_history', 'sales_targets', 'sales_target_history',
    'sales_target_segments', 'sales_target_segment_history',
    'sales_target_weeks', 'sales_target_week_history',
  ];
  const records: Record<string, unknown[]> = {};
  for (const table of tables) {
    records[table] = (await client.query(
      `SELECT to_jsonb(record) AS value FROM public.${table} record ORDER BY 1`,
    )).rows;
  }
  return records;
}

async function seedPreReleaseBackup(source: pg.Client) {
  const profile = randomUUID();
  const seller = randomUUID();
  await source.query(
    `INSERT INTO profiles(id,name,email,password_hash,role,commercial_area)
     VALUES($1,'Conta fictícia do backup','restore-fixture@lab.test',$3,'ADMIN',NULL),
       ($2,'Venda fictícia','restore-seller@lab.test',$3,'VENDEDOR','FORMATURA')`,
    [profile, seller, await hashPassword(token())],
  );
  await source.query(
    `INSERT INTO appointments(client,category,type,starts_at,ends_at,owner_id)
     VALUES('Agenda fictícia do backup','Formatura','Reunião',now(),now() + interval '1 hour',$1)`,
    [seller],
  );
  await source.query(
    `INSERT INTO appointments(client,category,type,owner_id,record_kind,reminder_minutes,
       is_opportunity,opportunity_stage,opportunity_value,opportunity_closed_at)
     VALUES('Venda fictícia do backup','Formatura','Reunião',$1,'OPPORTUNITY','{}',true,'GANHO',18500,now())`,
    [seller],
  );
  await source.query(
    `INSERT INTO appointment_history(appointment_id, actor_id, actor_name, action)
     SELECT id, $1, 'Operador fictício', 'CRIACAO' FROM appointments WHERE owner_id = $2`,
    [profile, seller],
  );
  await source.query("SELECT set_config('app.user_id',$1,false)", [profile]);
  await source.query('INSERT INTO sales_targets(seller_id,year,month,amount,created_by) VALUES($1,2026,9,1000,$2)', [seller, profile]);
  await source.query(`INSERT INTO sales_target_segments
    (seller_id,year,month,segment,revenue_target,adhesions_target,contracts_target,created_by)
    VALUES($1,2026,9,'FORMATURA',1500,10,4,$2)`, [seller, profile]);
  await source.query(`INSERT INTO sales_target_weeks
    (seller_id,week_start,segment,revenue_target,adhesions_target,contracts_target,created_by)
    VALUES($1,'2026-09-07','FORMATURA',250,1,1,$2)`, [seller, profile]);
  await source.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [digest(token()), profile]);
  await source.query("INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [digest(token()), profile]);
}

async function rehearsePreReleaseRestore(bootstrap: pg.Client, priorMigrations: string[]) {
  const source = await connect('lab_bootstrap', bootstrapPassword);
  await bootstrap.query('ALTER ROLE lab_owner BYPASSRLS');
  try {
    await seedPreReleaseBackup(source);
  } finally {
    await bootstrap.query('ALTER ROLE lab_owner NOBYPASSRLS');
  }
  const expected = await existingRecords(source);
  const archive = path.join(folder, 'before-018.dump');
  const target = ['--host=127.0.0.1', '--port=' + port, '--username=lab_bootstrap', '--no-password'];
  const auth = { ...process.env, PGPASSWORD: bootstrapPassword };
  try {
    binary('pg_dump', [...target, '--format=custom', '--file=' + archive, 'foundation_lab'], auth);
    await bootstrap.query('CREATE DATABASE foundation_restore OWNER lab_owner');
    binary('pg_restore', [...target, '--single-transaction', '--exit-on-error', '--dbname=foundation_restore', archive], auth);
    const restored = await connect('lab_bootstrap', bootstrapPassword, 'foundation_restore');
    assert.deepEqual(await existingRecords(restored), expected);
    const migrations = (await restored.query('SELECT name FROM schema_migrations ORDER BY name')).rows.map(row => row.name);
    assert.deepEqual(migrations, priorMigrations);
    assert.deepEqual((await restored.query("SELECT to_regclass('master_internal.special_access') IS NULL AS before_release")).rows, [{ before_release: true }]);
    console.log('PostgreSQL · backup anterior à 018 restaurado em banco separado e registros conferidos');
  } finally {
    await unlink(archive).catch(() => {});
  }
  return { source, expected };
}

try {
  const bootstrap = await connect(
    'lab_bootstrap',
    bootstrapPassword,
    'postgres',
  );
  // Passwords are generated base64url in this process. No existing environment is used.
  await bootstrap.query(`CREATE ROLE lab_owner LOGIN CREATEROLE PASSWORD '${ownerPassword}';
    CREATE ROLE lab_runtime LOGIN BYPASSRLS PASSWORD '${runtimePassword}';
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN`);
  await bootstrap.query('CREATE DATABASE foundation_lab OWNER lab_owner');
  const owner = await connect('lab_owner', ownerPassword);
  const runtime = await connect('lab_runtime', runtimePassword);
  const migrations = (await readdir('db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const releaseStart = migrations.indexOf('018_technical_access_foundation.sql');
  assert.ok(releaseStart > 0, 'Limite da pré-release ausente.');
  let rehearsal: Awaited<ReturnType<typeof rehearsePreReleaseRestore>> | undefined;
  for (const name of migrations) {
    if (name === migrations[releaseStart])
      rehearsal = await rehearsePreReleaseRestore(bootstrap, migrations.slice(0, releaseStart));
    await owner.query('BEGIN');
    try {
      await owner.query(
        await readFile(path.join('db/migrations', name), 'utf8'),
      );
      await owner.query('INSERT INTO schema_migrations(name) VALUES($1)', [
        name,
      ]);
      await owner.query('COMMIT');
    } catch (cause) {
      await owner.query('ROLLBACK');
      throw cause;
    }
  }
  assert.ok(rehearsal);
  assert.deepEqual(await existingRecords(rehearsal.source), rehearsal.expected);
  console.log('PostgreSQL · registros anteriores preservados depois das migrations 018 a 033');
  assert.deepEqual(
    (
      await owner.query('SELECT name FROM schema_migrations ORDER BY name')
    ).rows.map((row) => row.name),
    migrations,
  );
  // Legacy queries run with their own guarded runtime; scoped queries still SET ROLE master_app.
  await owner.query(`GRANT USAGE ON SCHEMA public TO lab_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO lab_runtime;
    REVOKE ALL ON public.schema_migrations FROM lab_runtime;
    GRANT master_app TO lab_runtime WITH INHERIT FALSE;
    GRANT master_identity_runtime TO lab_runtime;
    GRANT master_mcp_runtime TO lab_runtime WITH INHERIT FALSE`);
  assert.equal(
    (await owner.query('SELECT version() AS value')).rows[0].value.includes(
      'PostgreSQL',
    ),
    true,
  );
  assert.equal(
    (
      await owner.query(
        'SELECT count(*)::int AS total FROM master_internal.special_access',
      )
    ).rows[0].total,
    0,
  );

  const definer =
    await owner.query(`SELECT p.proname, p.prosecdef, p.proconfig, r.rolname, r.rolsuper
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles r ON r.oid=p.proowner
    WHERE n.nspname='master_internal' AND p.proname IN
    ('current_special_access','is_protected_identity','is_technical_identity','validate_special_access','protect_special_identity')`);
  assert.equal(definer.rows.length, 5);
  for (const entry of definer.rows) {
    assert.equal(entry.rolname, 'lab_owner');
    assert.equal(entry.rolsuper, false);
    assert.equal(entry.prosecdef, true);
    assert.deepEqual(entry.proconfig, ['search_path=pg_catalog, pg_temp']);
  }
  assert.equal(
    (
      await owner.query(
        "SELECT relrowsecurity FROM pg_class WHERE oid='master_internal.special_access'::regclass",
      )
    ).rows[0].relrowsecurity,
    true,
  );
  const access =
    await owner.query(`SELECT name, has_schema_privilege(name,'master_internal','USAGE') AS schema_ok,
    has_table_privilege(name,'master_internal.special_access','SELECT,INSERT,UPDATE,DELETE') AS table_ok,
    has_function_privilege(name,'master_internal.current_special_access()','EXECUTE') AS own_scope,
    has_function_privilege(name,'master_internal.is_protected_identity(uuid)','EXECUTE') AS guard
    FROM unnest(ARRAY['anon','authenticated','service_role','master_app','lab_runtime']) n(name)`);
  assert.deepEqual(access.rows.map(Object.values), [
    ['anon', false, false, false, false],
    ['authenticated', false, false, false, false],
    ['service_role', false, false, false, false],
    ['master_app', true, false, true, false],
    ['lab_runtime', true, false, false, true],
  ]);
  await assert.rejects(
    runtime.query('SELECT * FROM master_internal.special_access'),
    { code: '42501' },
  );
  console.log(
    'PostgreSQL · sequência, proprietários, schema, RLS, ACLs e runtime separado confirmados',
  );

  Object.assign(process.env, {
    DATABASE_URL: `postgresql://lab_runtime:${runtimePassword}@127.0.0.1:${port}/foundation_lab`,
    PGLITE_PATH: '',
    DATABASE_PROVIDER: '',
    NETLIFY: '',
    SMTP_HOST: '',
    APP_URL: 'http://127.0.0.1:3100',
  });
  const userPassword = token();
  const hash = await hashPassword(userPassword);
  const profiles: Profile[] = [];
  // The legacy area trigger writes to a FORCE RLS table. Use the lab bootstrap
  // privilege during the synthetic seed only, then restore the migration role.
  await bootstrap.query('ALTER ROLE lab_owner BYPASSRLS');
  try {
    for (const [email, role] of [
      ['joao', 'ADMIN'],
      ['georgianna', 'ADMIN'],
      ['vendedor', 'VENDEDOR'],
      ['admin', 'ADMIN'],
    ]) {
      const { rows } = await owner.query<Profile>(
        `INSERT INTO profiles(name,email,password_hash,role,commercial_area,phone)
       VALUES ($1,$2,$3,$4,$5,'11999999999') RETURNING id,name,email,role,active,status,commercial_area,phone`,
        [
          email,
          email + '@lab.test',
          hash,
          role,
          role === 'VENDEDOR' ? 'CASAMENTO' : null,
        ],
      );
      profiles.push(rows[0]);
    }
  } finally {
    await bootstrap.query('ALTER ROLE lab_owner NOBYPASSRLS');
  }
  const [technical, supervisor, seller, admin] = profiles;
  const clockedSession = (
    await authenticate({ email: technical.email, password: userPassword })
  ).raw;
  await owner.query(
    "INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
    [digest(token()), technical.id],
  );
  await owner.query(
    "INSERT INTO master_internal.special_access(profile_id,access_kind) VALUES($1,'TECHNICAL_OWNER'),($2,'LEAD_SUPERVISOR')",
    [technical.id, supervisor.id],
  );
  assert.equal(await sessionUser(clockedSession), null);
  assert.deepEqual(await getSpecialCapabilities(technical, clockedSession), []);
  assert.equal(
    (
      await owner.query('SELECT 1 FROM password_resets WHERE user_id=$1', [
        technical.id,
      ])
    ).rowCount,
    0,
  );
  const signedIn = await Promise.all(
    profiles.map(
      async (profile) =>
        (await authenticate({ email: profile.email, password: userPassword }))
          .raw,
    ),
  );
  assert.ok(
    (await getSpecialCapabilities(technical, signedIn[0])).includes(
      'technical:settings',
    ),
  );
  assert.deepEqual(await getSpecialCapabilities(supervisor, signedIn[1]), [
    'leads:read',
    'leads:self-service',
  ]);
  assert.deepEqual(await getSpecialCapabilities(seller, signedIn[2]), []);
  assert.deepEqual(await getSpecialCapabilities(admin, signedIn[3]), ['leads:read', 'leads:self-service']);
  await saveMember(admin,{name:supervisor.name,email:supervisor.email,phone:supervisor.phone,role:'ADMIN',status:'ATIVO',confirmed:true},supervisor.id);
  await assert.rejects(
    archiveMember(admin, technical.id, {
      reason: 'Ensaio fictício',
      confirmed: true,
    }),
    { status: 403 },
  );
  await assert.rejects(revokeSessions(admin, technical.id), { status: 403 });
  await forgot({ email: technical.email });
  assert.equal(
    (
      await owner.query('SELECT 1 FROM mail_outbox WHERE recipient=$1', [
        technical.email,
      ])
    ).rowCount,
    0,
  );
  console.log(
    'PostgreSQL · quatro identidades, edição, arquivamento, revogação e recuperação comum validados',
  );

  await owner.query('BEGIN');
  await owner.query('LOCK TABLE profiles IN SHARE ROW EXCLUSIVE MODE');
  const waiting = authenticate({
    email: admin.email,
    password: userPassword,
  }).then(
    () => false,
    (cause) => cause.status === 401,
  );
  try {
    let blocked = false;
    for (let attempt = 0; attempt < 80 && !blocked; attempt++) {
      await pause(35);
      blocked =
        (
          await bootstrap.query(`SELECT 1 FROM pg_stat_activity WHERE datname='foundation_lab'
        AND usename='lab_runtime' AND wait_event_type='Lock' AND query='LOCK TABLE profiles IN ROW EXCLUSIVE MODE'`)
        ).rowCount === 1;
    }
    assert.ok(blocked, 'O login deve aguardar enquanto a identidade é editada');
    await owner.query(
      "UPDATE profiles SET email='admin-atualizado@lab.test' WHERE id=$1",
      [admin.id],
    );
    await owner.query('COMMIT');
  } catch (cause) {
    await owner.query('ROLLBACK');
    await waiting;
    throw cause;
  }
  assert.equal(await waiting, true);
  console.log(
    'PostgreSQL · corrida entre login e alteração de e-mail validada',
  );

  // Rehearsal only. The database owner is the isolated stand-in for a corporate operator.
  await owner.query(`CREATE TABLE master_internal.lab_recovery_audit(
    operator_role name NOT NULL DEFAULT session_user, profile_id uuid NOT NULL,
    reason text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now())`);
  const recoveredPassword = token();
  const nextHash = await hashPassword(recoveredPassword);
  await owner.query('BEGIN');
  try {
    await owner.query('LOCK TABLE profiles IN ACCESS EXCLUSIVE MODE');
    await owner.query(
      'UPDATE master_internal.special_access SET revoked_at=now() WHERE profile_id=$1',
      [technical.id],
    );
    await owner.query(
      'ALTER TABLE profiles DISABLE TRIGGER protect_special_identity',
    );
    await owner.query(
      "UPDATE profiles SET email='joao-recuperado@lab.test',password_hash=$2 WHERE id=$1",
      [technical.id, nextHash],
    );
    await owner.query('DELETE FROM sessions WHERE user_id=$1', [technical.id]);
    await owner.query('DELETE FROM password_resets WHERE user_id=$1', [
      technical.id,
    ]);
    await owner.query(
      'ALTER TABLE profiles ENABLE TRIGGER protect_special_identity',
    );
    await owner.query(
      'INSERT INTO master_internal.lab_recovery_audit(profile_id,reason) VALUES($1,$2)',
      [technical.id, 'Ensaio de perda de acesso e suspeita de comprometimento'],
    );
    await owner.query('COMMIT');
  } catch (cause) {
    await owner.query('ROLLBACK');
    throw cause;
  }
  assert.equal(await sessionUser(signedIn[0]), null);
  assert.equal(
    (
      await owner.query('SELECT 1 FROM password_resets WHERE user_id=$1', [
        technical.id,
      ])
    ).rowCount,
    0,
  );
  await assert.rejects(
    authenticate({ email: technical.email, password: userPassword }),
    { status: 401 },
  );
  const recovered = await authenticate({
    email: 'joao-recuperado@lab.test',
    password: recoveredPassword,
  });
  assert.deepEqual(await getSpecialCapabilities(technical, recovered.raw), ['leads:read', 'leads:self-service']);
  await owner.query(
    'UPDATE master_internal.special_access SET revoked_at=NULL WHERE profile_id=$1',
    [technical.id],
  );
  assert.equal(await sessionUser(recovered.raw), null);
  const authorized = await authenticate({
    email: 'joao-recuperado@lab.test',
    password: recoveredPassword,
  });
  assert.ok(
    (await getSpecialCapabilities(technical, authorized.raw)).includes(
      'technical:settings',
    ),
  );
  const audit = (
    await owner.query(
      'SELECT operator_role,profile_id,reason,recorded_at FROM master_internal.lab_recovery_audit',
    )
  ).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].operator_role, 'lab_owner');
  assert.equal(audit[0].profile_id, technical.id);
  assert.ok(audit[0].reason && audit[0].recorded_at instanceof Date);
  await assert.rejects(
    runtime.query("UPDATE profiles SET name='Indevido' WHERE id=$1", [
      technical.id,
    ]),
    { code: '42501' },
  );
  console.log(
    'PostgreSQL · recuperação fictícia, revogação, auditoria e proteção após reativação confirmadas',
  );

  const connection = (
    await owner.query(
      "INSERT INTO master_internal.integration_connections(provider,company_id) VALUES('BOTCONVERSA','903') RETURNING id,enabled,authorization_mode",
    )
  ).rows[0];
  assert.equal(connection.enabled, false);
  assert.equal(connection.authorization_mode, 'SOMENTE_LEITURA');
  await assert.rejects(
    owner.query(
      'UPDATE master_internal.integration_connections SET enabled=true WHERE id=$1',
      [connection.id],
    ),
    { code: '23514' },
  );
  const mapping = `INSERT INTO master_internal.integration_user_mappings(connection_id,external_responsible_id,profile_id,linked_by)
    VALUES($1,'atendente-ficticio',$2,$3) RETURNING id`;
  const mapId = (
    await owner.query(mapping, [connection.id, seller.id, technical.id])
  ).rows[0].id;
  await assert.rejects(
    owner.query(mapping, [connection.id, supervisor.id, technical.id]),
    { code: '23505' },
  );
  await owner.query(
    'UPDATE master_internal.integration_user_mappings SET ended_at=now() WHERE id=$1',
    [mapId],
  );
  await owner.query(mapping, [connection.id, supervisor.id, technical.id]);

  const insertLead = `INSERT INTO master_leads.commercial_leads(connection_id,company_id,demand_key,external_contact_id,external_chat_id)
    VALUES($1,$2,$3,'contato-ficticio','chat-ficticio') RETURNING id`;
  const first = (
    await owner.query(insertLead, [connection.id, '903', 'demanda-a'])
  ).rows[0].id;
  await owner.query(insertLead, [connection.id, '903', 'demanda-b']);
  await assert.rejects(
    owner.query(insertLead, [connection.id, '903', 'demanda-a']),
    { code: '23505' },
  );
  await assert.rejects(
    owner.query(insertLead, [connection.id, '904', 'demanda-c']),
    { code: '23503' },
  );
  const event =
    "INSERT INTO master_leads.lead_events(lead_id,source,event_key,event_type) VALUES($1,'OBSERVACAO','observacao-1','DISTRIBUIDO')";
  await owner.query(event, [first]);
  await assert.rejects(owner.query(event, [first]), { code: '23505' });
  await assert.rejects(
    owner.query(
      'UPDATE master_leads.lead_events SET occurred_at=now() WHERE lead_id=$1',
      [first],
    ),
    { code: '23514' },
  );
  await assert.rejects(
    runtime.query('SELECT id FROM master_internal.integration_connections'),
    { code: '42501' },
  );
  await assert.rejects(
    runtime.query('SELECT id FROM master_leads.commercial_leads'),
    { code: '42501' },
  );
  const initialScope = await readLeadView(technical,'pendencias',new URLSearchParams(),authorized.raw);
  assert.equal(initialScope.tab,'pendencias');
  assert.equal(initialScope.leads.rows.length,0);
  await owner.query(
    'UPDATE master_internal.integration_connections SET source_approved_at=now(),source_approved_by=$2 WHERE id=$1',
    [connection.id,technical.id],
  );
  for (const [profile, raw] of [
    [technical, authorized.raw],
    [supervisor, signedIn[1]],
    [seller, signedIn[2]],
    [admin, signedIn[3]],
    [technical, recovered.raw],
  ] as const) {
    await runtime.query('BEGIN');
    try {
      await runtime.query('SET LOCAL ROLE master_app');
      await runtime.query(
        "SELECT set_config('app.user_id',$1,true),set_config('app.session_token_hash',$2,true)",
        [profile.id, digest(raw)],
      );
      assert.equal(
        (await runtime.query('SELECT id FROM master_leads.commercial_leads'))
          .rowCount,
        0,
      );
      assert.equal(
        (await runtime.query('SELECT id FROM master_leads.lead_events'))
          .rowCount,
        0,
      );
      await assert.rejects(
        runtime.query(
          'UPDATE master_leads.commercial_leads SET self_service=true',
        ),
        { code: '42501' },
      );
    } finally {
      await runtime.query('ROLLBACK');
    }
  }
  assert.equal(
    (await rehearsal.source.query('SELECT count(*)::int AS total FROM appointments'))
      .rows[0].total,
    rehearsal.expected.appointments.length,
  );
  console.log(
    'PostgreSQL · integração desativada, FKs, duplicidade, histórico, RLS e independência da Agenda confirmados',
  );

  const planned = (await owner.query(
    "INSERT INTO master_internal.integration_connections(provider,company_id) VALUES('BOTCONVERSA','210917') RETURNING id",
  )).rows[0].id;
  await owner.query(mapping, [planned, seller.id, technical.id]);
  await owner.query(
    "INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action) VALUES($1,$3,'MAPEAMENTO_CRIADO'),($2,$4,'MAPEAMENTO_CRIADO')",
    [planned, connection.id, technical.id, admin.id],
  );
  const technicalQueries = [
    ['technical_integration_status()', 1],
    ['technical_user_mappings(0)', 1],
    ['technical_access_directory()', 4],
    ['technical_audit_events(NULL,0)', 1],
  ] as const;
  const consoleGrants = await owner.query(
    "SELECT p.prosecdef, p.proconfig, has_function_privilege('master_app',p.oid,'EXECUTE') AS app," +
    " has_function_privilege('anon',p.oid,'EXECUTE') AS anon," +
    " has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated," +
    " has_function_privilege('service_role',p.oid,'EXECUTE') AS service_role," +
    " has_function_privilege('master_identity_runtime',p.oid,'EXECUTE') AS identity_runtime" +
    " FROM pg_proc p WHERE p.pronamespace='master_internal'::regnamespace AND left(p.proname,10)='technical_'",
  );
  assert.equal(consoleGrants.rowCount, 4);
  for (const grant of consoleGrants.rows) assert.deepEqual(grant, {
    prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'],
    app: true, anon: false, authenticated: false, service_role: false, identity_runtime: false,
  });
  for (const [profile, raw, allowed] of [
    [technical, authorized.raw, true],
    [supervisor, signedIn[1], false],
    [seller, signedIn[2], false],
    [admin, signedIn[3], false],
    [technical, signedIn[1], false],
    [technical, recovered.raw, false],
  ] as const) {
    await runtime.query('BEGIN');
    try {
      await runtime.query('SET LOCAL ROLE master_app');
      await runtime.query(
        "SELECT set_config('app.user_id',$1,true),set_config('app.session_token_hash',$2,true)",
        [profile.id, digest(raw)],
      );
      for (const [query, expected] of technicalQueries) {
        const result = await runtime.query('SELECT * FROM master_internal.' + query);
        assert.equal(result.rowCount, allowed ? expected : 0, query);
        if (allowed && query.startsWith('technical_audit_events'))
          assert.equal(result.rows[0].actor_name, technical.name);
      }
      await assert.rejects(runtime.query('SELECT * FROM master_internal.integration_audit_log'), { code: '42501' });
    } finally {
      await runtime.query('ROLLBACK');
    }
  }
  assert.equal((await owner.query('SELECT count(*)::int AS total FROM master_internal.integration_audit_log')).rows[0].total, 2);
  console.log('PostgreSQL · consultas técnicas restritas por sessão, companhia e projeção; tabelas privadas intactas');

  // The previous source is deliberately ineligible. Set up a distinct,
  // authorized synthetic commercial demand for company 210917.
  await owner.query(`UPDATE master_internal.integration_connections
    SET source_approved_at=now(),source_approved_by=$2,enabled=true,connection_status='OPERACIONAL'
    WHERE id=$1`,[planned,technical.id]);
  await owner.query(`INSERT INTO master_internal.integration_user_mappings
    (connection_id,external_responsible_id,profile_id,linked_by)
    VALUES($1,'supervisao-ficticia',$2,$3)`,[planned,supervisor.id,technical.id]);
  const active=(await owner.query(insertLead,[planned,'210917','demanda-comercial'])).rows[0].id;
  await owner.query(
    "UPDATE master_leads.commercial_leads SET case_status='ABERTO',responsibility='SUPERVISAO',responsible_user_id=$2,information_status='CONFIRMADA',last_observed_at=now() WHERE id=$1",
    [active, supervisor.id],
  );
  await owner.query('UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=last_observed_at WHERE id=$1',[active]);
  const initial = await readLeadDetail(supervisor,active,new URLSearchParams(),signedIn[1]);
  assert.equal(initial.lead.state,'PENDENCIA');
  const commands = [randomUUID(),randomUUID()];
  const results = await Promise.allSettled(commands.map((requestId) =>
    changeLeadClassification(supervisor,active,'assumir',{ version:initial.lead.classification_version,requestId },signedIn[1]),
  ));
  assert.equal(results.filter((result)=>result.status==='fulfilled').length,1);
  const rejected = results.find((result)=>result.status==='rejected');
  assert.equal(rejected?.reason.status,409);
  await changeLeadClassification(supervisor,active,'assumir',
    { version:initial.lead.classification_version,requestId:commands[results.findIndex((result)=>result.status==='fulfilled')] },signedIn[1]);
  const claimed = await readLeadDetail(supervisor,active,new URLSearchParams(),signedIn[1]);
  assert.equal(claimed.lead.state,'ATENDIMENTO_PROPRIO');
  assert.equal(claimed.events.rows.filter((row)=>row.event_type==='ATENDIMENTO_PROPRIO').length,1);
  await assert.rejects(changeLeadClassification(technical,active,'retornar',
    { version:claimed.lead.classification_version,requestId:randomUUID() },authorized.raw),{status:409});
  await assert.rejects(readLeadDetail(seller,active,new URLSearchParams(),signedIn[2]),{status:403});
  await changeLeadClassification(supervisor,active,'retornar',
    { version:claimed.lead.classification_version,requestId:randomUUID() },signedIn[1]);
  assert.equal((await readLeadDetail(supervisor,active,new URLSearchParams(),signedIn[1])).lead.state,'PENDENCIA');
  const leadPrivileges = await owner.query(
    "SELECT p.prosecdef, p.proconfig, has_function_privilege('master_app',p.oid,'EXECUTE') AS app, " +
    "has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE') " +
    "OR has_function_privilege('service_role',p.oid,'EXECUTE') AS exposed " +
    "FROM pg_proc p WHERE p.oid='master_internal.set_lead_self_service(uuid,boolean,integer,uuid)'::regprocedure",
  );
  assert.deepEqual(leadPrivileges.rows,[{prosecdef:true,proconfig:['search_path=pg_catalog, pg_temp'],app:true,exposed:false}]);
  assert.equal((await owner.query("SELECT has_column_privilege('master_app','master_leads.commercial_leads','external_contact_id','SELECT') AS allowed")).rows[0].allowed,false);
  // Hold a mapping update open while a new command attempts to claim.
  // It must wait for or observe the invalidation and never create a third event.
  const afterReturn=await readLeadDetail(supervisor,active,new URLSearchParams(),signedIn[1]);
  await owner.query('BEGIN');
  let replacementRace: Promise<PromiseSettledResult<unknown>[]> | undefined;
  try {
    await owner.query(`UPDATE master_internal.integration_user_mappings
      SET ended_at=clock_timestamp() WHERE connection_id=$1 AND profile_id=$2 AND ended_at IS NULL`,
      [planned,supervisor.id]);
    replacementRace=Promise.allSettled([changeLeadClassification(supervisor,active,'assumir',
      {version:afterReturn.lead.classification_version,requestId:randomUUID()},signedIn[1])]);
    let blocked=false;
    for(let attempt=0; attempt<50; attempt++) {
      const result=await bootstrap.query(`SELECT 1 FROM pg_stat_activity
        WHERE datname='foundation_lab' AND wait_event_type='Lock'
          AND query LIKE '%set_lead_self_service%' LIMIT 1`);
      if(result.rowCount){blocked=true;break;}
      await pause(20);
    }
    assert.ok(blocked,'A ação deve aguardar a vinculação em alteração.');
    await owner.query('COMMIT');
  } catch(error) {
    await owner.query('ROLLBACK');
    await replacementRace;
    throw error;
  }
  const [mappingResult]=await replacementRace!;
  assert.equal(mappingResult.status,'rejected');
  if(mappingResult.status==='rejected') assert.ok([404,409].includes(mappingResult.reason.status));
  console.log('PostgreSQL · alteração concorrente de vinculação bloqueia a ação local');
  const protectedHistory = () => readLeadHistoryDetail(technical,active,new URLSearchParams(),authorized.raw);
  assert.equal((await protectedHistory()).events.rows.length,2);
  await owner.query(`UPDATE master_leads.commercial_leads
    SET responsibility='OUTRO_SETOR',responsible_user_id=NULL WHERE id=$1`,[active]);
  await assert.rejects(readLeadDetail(supervisor,active,new URLSearchParams(),signedIn[1]),{status:404});
  assert.equal((await protectedHistory()).events.rows.length,2);
  await assert.rejects(owner.query('TRUNCATE master_leads.verified_commercial_history'),{code:'42501'});
  await owner.query("UPDATE master_internal.integration_connections SET enabled=false,connection_status='PAUSADA' WHERE id=$1",[planned]);
  assert.equal((await protectedHistory()).events.rows.length,2);
  console.log('PostgreSQL · fila da supervisão, transição concorrente, idempotência, ACLs e histórico validados');

  for (const [profile, raw, allowed] of [
    [technical, authorized.raw, true], [supervisor, signedIn[1], false],
    [seller, signedIn[2], false], [admin, signedIn[3], false],
  ] as const) {
    await runtime.query('BEGIN');
    try {
      await runtime.query("SELECT set_config('app.user_id',$1,true),set_config('app.session_token_hash',$2,true)",
        [profile.id,digest(raw)]);
      await runtime.query('SET LOCAL ROLE master_mcp_runtime');
      assert.equal((await runtime.query('SELECT id FROM master_internal.integration_connections WHERE id=$1',[planned])).rowCount, allowed?1:0);
      if (allowed) await runtime.query(
        "INSERT INTO master_internal.mcp_authorization_audit(connection_id,actor_id,event) VALUES($1,$2,'CONFIGURACAO_PREPARADA')",
        [planned,technical.id],
      );
      await assert.rejects(runtime.query('SELECT event FROM master_internal.mcp_authorization_audit'),{code:'42501'});
    } finally { await runtime.query('ROLLBACK'); }
  }
  const vaultAcl = await owner.query(
    "SELECT role,has_table_privilege(role,'master_internal.mcp_credentials','SELECT') AS vault FROM unnest(ARRAY['master_app','anon','authenticated','service_role','lab_runtime','master_mcp_runtime']) role",
  );
  assert.deepEqual(vaultAcl.rows.map(row=>row.vault),[false,false,false,false,false,true]);
  console.log('PostgreSQL · isolamento do cofre MCP, papéis e auditoria append-only confirmados');
  // Exercise the 029 SQL protections in the disposable PostgreSQL cluster.
  // The provider simulator itself deliberately refuses PostgreSQL and any remote DB.
  await owner.query("UPDATE master_internal.integration_connections SET responsibility_scope_mode='SIMULACAO',enabled=true,connection_status='OPERACIONAL' WHERE id=$1",[planned]);
  async function mappingCommand(profile:Profile,raw:string,operation:string,target:string|null,external:string|null,internal:string|null,confirm=false) {
    await runtime.query('BEGIN');
    try {
      await runtime.query("SELECT set_config('app.user_id',$1,true),set_config('app.session_token_hash',$2,true)",[profile.id,digest(raw)]);
      await runtime.query('SET LOCAL ROLE master_app');
      const result=await runtime.query('SELECT master_internal.manage_commercial_mapping($1,$2,$3,$4,$5) AS id',[operation,target,external,internal,confirm]);
      await runtime.query('COMMIT');
      return result.rows[0].id as string;
    } catch(error) {
      await runtime.query('ROLLBACK');
      throw error;
    }
  }
  await assert.rejects(mappingCommand(supervisor,signedIn[1],'CRIAR',null,'201',supervisor.id,true),{code:'42501'});
  const exclusive=await mappingCommand(technical,authorized.raw,'CRIAR',null,'201',supervisor.id,true);
  await assert.rejects(mappingCommand(technical,authorized.raw,'CRIAR',null,'201',seller.id,true),{code:'23505'});
  const {rows:[exclusiveLead]}=await owner.query(`INSERT INTO master_leads.commercial_leads
    (connection_id,company_id,demand_key,external_contact_id,case_status,responsibility,responsible_user_id,information_status,last_observed_at)
    VALUES($1,'210917','fase-20-4','201001','ABERTO','SUPERVISAO',$2,'CONFIRMADA',clock_timestamp()) RETURNING id`,[planned,supervisor.id]);
  await owner.query(`UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=last_observed_at,commercial_scope_mapping_id=$2 WHERE id=$1`,[exclusiveLead.id,exclusive]);
  const exclusiveDetail=await readLeadDetail(supervisor,exclusiveLead.id,new URLSearchParams(),signedIn[1]);
  assert.equal(exclusiveDetail.lead.state,'PENDENCIA');
  await changeLeadClassification(supervisor,exclusiveLead.id,'assumir',{version:exclusiveDetail.lead.classification_version,requestId:randomUUID()},signedIn[1]);
  assert.equal((await owner.query('SELECT scope_mapping_id FROM master_leads.verified_commercial_history WHERE lead_id=$1',[exclusiveLead.id])).rows[0].scope_mapping_id,exclusive);
  await mappingCommand(technical,authorized.raw,'SUSPENDER',exclusive,null,null);
  await assert.rejects(readLeadDetail(supervisor,exclusiveLead.id,new URLSearchParams(),signedIn[1]),{status:404});
  assert.equal((await readLeadHistoryDetail(technical,exclusiveLead.id,new URLSearchParams(),authorized.raw)).events.rows.length,1);
  await mappingCommand(technical,authorized.raw,'ENCERRAR',exclusive,null,null);
  const replacement=await mappingCommand(technical,authorized.raw,'CRIAR',null,'201',supervisor.id,true);
  assert.notEqual(replacement,exclusive);
  await assert.rejects(readLeadDetail(supervisor,exclusiveLead.id,new URLSearchParams(),signedIn[1]),{status:404});
  const lease=(await owner.query(`INSERT INTO master_internal.commercial_sync_runs(connection_id,expires_at,status)
    VALUES($1,clock_timestamp()+interval '1 minute','EXECUTANDO') RETURNING id`,[planned])).rows[0].id;
  await assert.rejects(owner.query(`INSERT INTO master_internal.commercial_sync_runs(connection_id,expires_at,status)
    VALUES($1,clock_timestamp()+interval '1 minute','EXECUTANDO')`,[planned]),{code:'23505'});
  await owner.query("UPDATE master_internal.commercial_sync_runs SET status='CONCLUIDA',finished_at=clock_timestamp() WHERE id=$1",[lease]);
  await owner.query("UPDATE master_internal.integration_connections SET responsibility_scope_mode='DESABILITADA',enabled=false,connection_status='PAUSADA' WHERE id=$1",[planned]);
  await assert.rejects(mappingCommand(technical,authorized.raw,'CRIAR',null,'202',supervisor.id,true),{code:'55000'});
  assert.equal((await owner.query("SELECT has_table_privilege('master_app','master_internal.commercial_sync_runs','SELECT') AS allowed")).rows[0].allowed,false);
  console.log('PostgreSQL · exclusividade explícita, suspensão, histórico com prova, ACLs e reserva única validados');
  // A real, independent login exists only in this disposable cluster. It has
  // no bypass, personal session, application role or direct table grants.
  const servicePassword=token();
  await bootstrap.query(`CREATE ROLE lab_mcp_service LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${servicePassword}'; GRANT master_mcp_service TO lab_mcp_service WITH INHERIT FALSE`);
  const service=await connect('lab_mcp_service',servicePassword);
  await service.query('SET ROLE master_mcp_service');
  for(const statement of ['SELECT * FROM public.profiles','UPDATE public.profiles SET name=\'ficticio\'','SELECT * FROM public.appointments','SELECT * FROM master_internal.mcp_credentials','SELECT * FROM master_internal.integration_user_mappings','SELECT * FROM master_leads.verified_commercial_history','SELECT master_automation.approve_simulation(NULL,60)','SELECT master_automation.owner_stop(NULL,\'SEGURANCA\')','SELECT master_automation.apply_owner_observation(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)']) await assert.rejects(service.query(statement),{code:'42501'});
  const slot=new Date(Math.floor(Date.now()/60000)*60000);
  assert.equal((await service.query('SELECT result FROM master_automation.reserve_run($1,$2,55000)',[planned,slot])).rows[0].result,'BLOQUEADA');
  await owner.query("UPDATE master_internal.integration_connections SET responsibility_scope_mode='SIMULACAO',enabled=true,connection_status='OPERACIONAL',source_approved_at=clock_timestamp(),source_approved_by=$2 WHERE id=$1",[planned,technical.id]);
  const serviceVault=new McpVault('lab',new Map([['lab',randomBytes(32)]]));
  await owner.query(`INSERT INTO master_internal.mcp_credentials(connection_id,ciphertext,expires_at,status) VALUES($1,$2,now()+interval '30 seconds','AUTORIZADA') ON CONFLICT(connection_id) DO UPDATE SET ciphertext=excluded.ciphertext,expires_at=excluded.expires_at,status='AUTORIZADA',refresh_id=NULL,refresh_until=NULL`,[planned,serviceVault.seal({fixture:true},'isolated-pg')]);
  async function authorizeService(profile:Profile,raw:string){
    await runtime.query('BEGIN');try{
      await runtime.query("SELECT set_config('app.user_id',$1,true),set_config('app.session_token_hash',$2,true)",[profile.id,digest(raw)]);
      await runtime.query('SET LOCAL ROLE master_app');
      const result=await runtime.query('SELECT master_automation.approve_simulation($1,60) AS approved',[planned]);
      await runtime.query('COMMIT');return result.rows[0].approved;
    }catch(error){await runtime.query('ROLLBACK');throw error;}
  }
  await assert.rejects(authorizeService(supervisor,signedIn[1]),{code:'42501'});
  assert.equal(await authorizeService(technical,authorized.raw),true);
  const {rows:[automated]}=await service.query('SELECT * FROM master_automation.reserve_run($1,$2,55000)',[planned,slot]);
  assert.equal(automated.result,'RESERVADA');
  const rotation=(await service.query('SELECT result,generation,refresh_id FROM master_automation.take_credential($1,90)',[automated.run_id])).rows[0];
  assert.equal(rotation.result,'RENOVAR');
  const renewed=serviceVault.seal({fixture:true,rotated:true},'isolated-pg');
  assert.equal((await service.query('SELECT master_automation.finish_refresh($1,$2,$3,$4,600) AS ok',[automated.run_id,rotation.refresh_id,rotation.generation,{fixture:'not-an-envelope'}])).rows[0].ok,false);
  assert.equal((await service.query('SELECT master_automation.finish_refresh($1,$2,$3,$4,600) AS ok',[automated.run_id,rotation.refresh_id,rotation.generation,renewed])).rows[0].ok,true);
  assert.equal((await service.query('SELECT master_automation.finish_refresh($1,$2,$3,$4,600) AS ok',[automated.run_id,rotation.refresh_id,rotation.generation,renewed])).rows[0].ok,false);
  const grant=(await service.query('SELECT result,generation FROM master_automation.take_credential($1,90)',[automated.run_id])).rows[0];
  assert.notEqual(grant.generation,rotation.generation);
  assert.equal(grant.result,'AUTORIZADA');
  assert.equal((await service.query('SELECT master_automation.observe($1,$2,$3,$4,$5,true,$6) AS outcome',[automated.run_id,randomUUID(),'299001',new Date(),'201','Demanda de teste 031'])).rows[0].outcome,'COMERCIAL_CONFIRMADA');
  assert.equal((await service.query('SELECT master_automation.checkpoint($1,NULL,NULL,\'{}\',1,0,0,1,5,NULL) AS ok',[automated.run_id])).rows[0].ok,true);
  assert.equal((await service.query('SELECT result FROM master_automation.reserve_run($1,$2,55000)',[planned,slot])).rows[0].result,'REPETIDA');
  assert.equal((await service.query("SELECT master_automation.stop_service_run($1,'SEGURANCA',$2) AS ok",[automated.run_id,grant.generation])).rows[0].ok,true);
  assert.equal((await service.query('SELECT master_automation.check_run($1) AS ok',[automated.run_id])).rows[0].ok,false);
  assert.equal((await owner.query("SELECT count(*)::int AS total FROM master_leads.verified_commercial_history h JOIN master_leads.commercial_leads l ON l.id=h.lead_id WHERE l.external_contact_id='299001'")).rows[0].total,2);
  assert.equal((await owner.query("SELECT enabled FROM master_internal.integration_connections WHERE id=$1",[planned])).rows[0].enabled,false);
  console.log('PostgreSQL · 031: login de serviço independente, ACLs, consentimento de fixture, reserva, observação, idempotência e desligamento validados');

  // 032: the real-mode slot is separately fenced by owner approval, a trusted
  // dispatch and a validated quota reading. All credentials/data here are fake.
  await owner.query("UPDATE master_internal.integration_connections SET connection_status='PAUSADA' WHERE id=$1",[planned]);
  await runtime.query('BEGIN');
  try {
    await runtime.query("SELECT set_config('app.user_id',$1,true),set_config('app.session_token_hash',$2,true)",[technical.id,digest(authorized.raw)]);
    await runtime.query('SET LOCAL ROLE master_app');
    assert.equal((await runtime.query('SELECT master_automation.prepare_real($1) AS ok',[planned])).rows[0].ok,true);
    await runtime.query('SELECT master_internal.manage_commercial_mapping($1,$2,$3,$4,$5)',['ENCERRAR',replacement,null,null,false]);
    await runtime.query('SELECT master_internal.manage_commercial_mapping($1,$2,$3,$4,$5)',['CRIAR',null,'201',supervisor.id,true]);
    assert.equal((await runtime.query('SELECT master_automation.approve_real($1,$2,600) AS ok',[planned,serviceVault.seal({fixture:true},'isolated-real-pg')])).rows[0].ok,true);
    await runtime.query('COMMIT');
  } catch(error) { await runtime.query('ROLLBACK'); throw error; }
  const realSlot=new Date(Math.floor(Date.now()/120000)*120000);
  await assert.rejects(service.query('SELECT master_automation.allocate_dispatch($1,$2)',[planned,realSlot]),{code:'42501'});
  await assert.rejects(service.query('SELECT master_automation.reserve_run_core($1,$2,55000)',[planned,realSlot]),{code:'42501'});
  await assert.rejects(service.query('SELECT * FROM master_internal.mcp_quota_baseline'),{code:'42501'});
  assert.equal((await owner.query('SELECT master_automation.allocate_dispatch($1,$2) AS ok',[planned,realSlot])).rows[0].ok,false);
  await owner.query("INSERT INTO master_internal.mcp_quota_baseline(measured_at,cycle_ends_at,invocations,egress_bytes,logs_bytes) VALUES(clock_timestamp(),clock_timestamp()+interval '20 days',100,1000,1000)");
  assert.equal((await owner.query('SELECT master_automation.allocate_dispatch($1,$2) AS ok',[planned,realSlot])).rows[0].ok,true);
  assert.equal((await owner.query('SELECT master_automation.allocate_dispatch($1,$2) AS ok',[planned,realSlot])).rows[0].ok,false);
  assert.equal((await service.query('SELECT result FROM master_automation.reserve_real_run($1,$2,55000)',[planned,realSlot])).rows[0].result,'BLOQUEADA');
  assert.equal((await service.query('SELECT master_automation.claim_dispatch($1,$2) AS ok',[planned,realSlot])).rows[0].ok,true);
  await owner.query('UPDATE master_internal.mcp_quota_baseline SET logs_bytes=700000000');
  assert.equal((await service.query('SELECT master_automation.record_local_quota($1,$2) AS ok',[planned,realSlot])).rows[0].ok,false);
  assert.equal((await service.query('SELECT result FROM master_automation.reserve_real_run($1,$2,55000)',[planned,realSlot])).rows[0].result,'BLOQUEADA');
  assert.equal((await owner.query('SELECT quota_blocked FROM master_internal.mcp_service_control WHERE connection_id=$1',[planned])).rows[0].quota_blocked,true);
  console.log('PostgreSQL · 032–033: preparação real fictícia, ACLs, despacho único e bloqueio local de franquia validados');


} finally {
  await closeDatabase();
  await Promise.allSettled(clients.map((client) => client.end()));
  binary('pg_ctl', ['stop', '-D', data, '-m', 'fast', '-w', '-t', '25']);
}
