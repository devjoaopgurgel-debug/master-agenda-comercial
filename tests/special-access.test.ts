import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { Profile } from '../lib/domain';
import {
  authenticate,
  forgot,
  resetPassword,
  sessionUser,
} from '../lib/server/auth';
import { asUser, closeDatabase, database } from '../lib/server/db';
import {
  activateInvitation,
  changeInvitation,
  createInvitation,
  validateInvitation,
} from '../lib/server/invitations';
import { digest, hashPassword, token } from '../lib/server/security';
import {
  getSpecialCapabilities,
  requireSpecialCapability,
} from '../lib/server/special-access';
import {
  archiveMember,
  listTeam,
  revokeSessions,
  saveMember,
} from '../lib/server/team';
import { readTechnicalView } from '../lib/server/technical-settings';
import { technicalTabs, type TechnicalTab } from '../lib/technical-settings';

Object.assign(process.env, {
  NODE_ENV: 'test',
  PGLITE_PATH: ':memory:',
  APP_URL: 'http://127.0.0.1:3100',
});
delete process.env.DATABASE_URL;
delete process.env.DATABASE_PROVIDER;
delete process.env.NETLIFY;
delete process.env.SMTP_HOST;

const password = 'Fase1-ContaFicticia!';
let owner: Profile;
let supervisor: Profile;
let seller: Profile;
let admin: Profile;
let ownerInvitation: string;
let oldSession: string;
let oldReset: string;

before(async () => {
  const db = await database();
  await db.exec(
    'CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN',
  );
  for (const name of (await readdir('db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort())
    await db.exec(await readFile('db/migrations/' + name, 'utf8'));

  const hash = await hashPassword(password);
  const profiles: Profile[] = [];
  for (const [name, email, role] of [
    ['João de teste', 'joao@fixture.test', 'ADMIN'],
    ['Georgianna de teste', 'georgianna@fixture.test', 'ADMIN'],
    ['Vendedor de teste', 'vendedor@fixture.test', 'VENDEDOR'],
    ['Admin de teste', 'admin@fixture.test', 'ADMIN'],
  ]) {
    const { rows } = await db.query<Profile>(
      `INSERT INTO profiles (name,email,password_hash,role,phone,commercial_area)
       VALUES ($1,$2,$3,$4,'11999999999',CASE WHEN $4='VENDEDOR' THEN 'CASAMENTO' END)
       RETURNING id,name,email,role,active,status,phone,commercial_area`,
      [name, email, hash, role],
    );
    profiles.push(rows[0]);
  }
  [owner, supervisor, seller, admin] = profiles;
  ownerInvitation = (
    await db.query<{ id: string }>(
      "INSERT INTO invitations(user_id,created_by,expires_at,state) VALUES($1,$2,now(),'ACEITO') RETURNING id",
      [owner.id, admin.id],
    )
  ).rows[0].id;
  oldSession = (await authenticate({ email: owner.email, password })).raw;
  oldReset = token();
  await db.query(
    "INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '15 minutes')",
    [digest(oldReset), owner.id],
  );
  await db.query(
    "INSERT INTO master_internal.special_access(profile_id,access_kind) VALUES($1,'TECHNICAL_OWNER'),($2,'LEAD_SUPERVISOR')",
    [owner.id, supervisor.id],
  );
});

after(closeDatabase);

void test('somente as identidades autorizadas recebem as capacidades de cada módulo', async () => {
  const ownerSession = (await authenticate({ email: owner.email, password }))
    .raw;
  const supervisorSession = (
    await authenticate({ email: supervisor.email, password })
  ).raw;
  const adminSession = (await authenticate({ email: admin.email, password }))
    .raw;
  const technical = await getSpecialCapabilities(owner, ownerSession);
  assert.deepEqual(technical, [
    'leads:read',
    'leads:self-service',
    'technical:settings',
    'technical:integrations',
    'technical:sync',
    'technical:security',
    'technical:permissions',
    'technical:logs',
    'technical:audit',
    'technical:diagnostics',
    'technical:mapping',
  ]);
  assert.deepEqual(
    await getSpecialCapabilities(supervisor, supervisorSession),
    ['leads:read', 'leads:self-service'],
  );
  assert.deepEqual(await getSpecialCapabilities(seller), []);
  assert.deepEqual(await getSpecialCapabilities(admin, adminSession), ['leads:read', 'leads:self-service']);
  assert.deepEqual(await getSpecialCapabilities(owner, supervisorSession), []);
  assert.deepEqual(await getSpecialCapabilities(owner, oldSession), []);
  assert.deepEqual(await getSpecialCapabilities(owner, ''), []);
  await requireSpecialCapability(owner, 'leads:self-service', ownerSession);
  await assert.rejects(
    requireSpecialCapability(
      supervisor,
      'technical:settings',
      supervisorSession,
    ),
    { status: 403 },
  );
  await assert.rejects(requireSpecialCapability(seller, 'leads:read'), {
    status: 403,
  });
  await assert.rejects(
    requireSpecialCapability(admin, 'technical:settings', adminSession),
    {
      status: 403,
    },
  );
});

void test('consultas técnicas exigem a capacidade específica e a sessão da mesma identidade', async () => {
  const profiles = [owner, supervisor, seller, admin];
  const sessions = await Promise.all(profiles.map(
    (profile) => authenticate({ email: profile.email, password }),
  ));
  const tabs = Object.keys(technicalTabs) as TechnicalTab[];
  for (const tab of tabs) {
    assert.equal((await readTechnicalView(owner, tab, new URLSearchParams(), sessions[0].raw)).tab, tab);
    for (const [index, profile] of profiles.entries()) {
      if (index === 0) continue;
      await assert.rejects(readTechnicalView(profile, tab, new URLSearchParams(), sessions[index].raw), { status: 403 });
    }
    await assert.rejects(readTechnicalView(owner, tab, new URLSearchParams('user_id=' + owner.id), sessions[1].raw), { status: 403 });
  }
});

void test('console técnico consulta somente a companhia prevista e valida paginação e filtros', async () => {
  const raw = (await authenticate({ email: owner.email, password })).raw;
  const view = (tab: TechnicalTab, input = '') => readTechnicalView(owner, tab, new URLSearchParams(input), raw);
  assert.deepEqual(await view('visao-geral'), { tab: 'visao-geral', integration: null });
  assert.deepEqual(await view('auditoria'), { tab: 'auditoria', audit: { rows: [], page: 1, hasNext: false } });
  const db = await database();
  for (const company of ['210917', '999999']) {
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO master_internal.integration_connections(provider,company_id) VALUES('BOTCONVERSA',$1) RETURNING id",
      [company],
    );
    await db.query(
      'INSERT INTO master_internal.integration_user_mappings(connection_id,external_responsible_id,profile_id,linked_by) VALUES ($1,$2,$3,$4),($1,$5,$6,$4),($1,$7,$8,$4)',
      [rows[0].id, 'ficticio-vendas-' + company, seller.id, owner.id, 'ficticio-supervisao-' + company, supervisor.id,
        'ficticio-outro-' + company, admin.id],
    );
    await db.query(
      "INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action,recorded_at)" +
      " SELECT $1,$2,CASE WHEN i = 16 THEN 'MAPEAMENTO_ENCERRADO' ELSE 'MAPEAMENTO_CRIADO' END," +
      " now() + i * interval '1 second' FROM generate_series(1,16) i",
      [rows[0].id, company === '210917' ? owner.id : admin.id],
    );
  }
  const overview = await view('visao-geral');
  assert.equal(overview.tab, 'visao-geral');
  assert.equal(overview.integration?.enabled, false);
  assert.equal(overview.integration?.source_approved, false);
  assert.ok(overview.integration?.last_operation_at);
  const diagnostics = await view('diagnostico');
  assert.equal(diagnostics.tab,'diagnostico');
  assert.equal(diagnostics.mcp.external,'BLOQUEADA');
  assert.equal(diagnostics.mcp.historicalCount,64);
  assert.equal(diagnostics.mcp.candidateTools.length,5);
  assert.equal(diagnostics.mcp.realToolsAuthorized,0);
  assert.equal(diagnostics.mcp.credentialStatus,'NAO_INSPECIONADA');

  const directory = await view('permissoes');
  assert.equal(directory.tab, 'permissoes');
  assert.deepEqual(directory.permissions.map((row) => row.access_kind).sort(), ['ADMIN', 'ADMIN', 'TECHNICAL_OWNER']);
  assert.ok(directory.permissions.every((row) => !('email' in row) && !('password_hash' in row)));
  assert.ok(directory.permissions.filter(row => row.access_kind === 'ADMIN').every(row => row.granted_at === null));
  const mappings = await view('vinculos');
  assert.equal(mappings.tab, 'vinculos');
  assert.equal(mappings.mappings.rows.length, 3);
  assert.ok(mappings.mappings.rows.every((row) => row.company_id === '210917'));
  assert.deepEqual(mappings.mappings.rows.map((row) => row.classification).sort(), ['SUPERVISAO', 'SUPERVISAO', 'VENDEDOR']);

  const first = await view('auditoria');
  const second = await view('auditoria', 'page=2');
  const filtered = await view('auditoria', 'action=MAPEAMENTO_ENCERRADO');
  assert.equal(first.tab, 'auditoria');
  assert.equal(second.tab, 'auditoria');
  assert.equal(filtered.tab, 'auditoria');
  assert.equal(first.audit.hasNext, true);
  assert.equal(first.audit.rows.length, 15);
  assert.equal(second.audit.rows.length, 1);
  assert.equal(second.audit.hasNext, false);
  assert.ok(!first.audit.rows.some((row) => row.id === second.audit.rows[0].id));
  assert.ok([...first.audit.rows, ...second.audit.rows].every((row) => row.actor_name === owner.name));
  assert.deepEqual(filtered.audit.rows.map((row) => row.action), ['MAPEAMENTO_ENCERRADO']);

  for (const invalid of ['page=0', 'page=10001', 'page=1&page=2', 'action=DESCONHECIDA', 'company_id=999999', 'actor_id=' + admin.id])
    await assert.rejects(view('auditoria', invalid), { status: 400 });
  await assert.rejects(view('permissoes', 'profile_id=' + admin.id), { status: 400 });
});

void test('papéis da aplicação não leem a tabela privada nem alteram concessões', async () => {
  const db = await database();
  const checks = [
    ['master_app', true],
    ['anon', false],
    ['authenticated', false],
    ['service_role', false],
  ] as const;
  for (const [role, ownScope] of checks) {
    const { rows } = await db.query<{
      readable: boolean;
      writable: boolean;
      scope: boolean;
      identity: boolean;
    }>(
      `SELECT has_table_privilege($1,'master_internal.special_access','SELECT') AS readable,
              has_table_privilege($1,'master_internal.special_access','INSERT,UPDATE,DELETE') AS writable,
              has_function_privilege($1,'master_internal.current_special_access()','EXECUTE') AS scope,
              has_function_privilege($1,'master_internal.is_technical_identity(uuid)','EXECUTE') AS identity`,
      [role],
    );
    assert.deepEqual(rows[0], {
      readable: false,
      writable: false,
      scope: ownScope,
      identity: false,
    });
  }
  await assert.rejects(db.query("INSERT INTO master_internal.special_access(profile_id,access_kind) VALUES($1,'TECHNICAL_OWNER')",[admin.id]),{code:'23505'});
  const { rows } = await asUser(admin, (tx) =>
    tx.query<{ access: null }>(
      'SELECT master_internal.current_special_access() AS access',
    ),
  );
  assert.equal(rows[0].access, null);
  await assert.rejects(
    db.query(
      "INSERT INTO master_internal.special_access(profile_id,access_kind) VALUES($1,'TECHNICAL_OWNER')",
      [seller.id],
    ),
    { code: '23514' },
  );
});

void test('gestão comercial não altera a conta técnica, seus convites ou sessões', async () => {
  for (const actor of [supervisor, admin, owner]) {
    await assert.rejects(
      saveMember(
        actor,
        {
          name: owner.name,
          email: 'alterado@fixture.test',
          phone: owner.phone,
          role: 'ADMIN',
          status: 'ATIVO',
          confirmed: true,
        },
        owner.id,
      ),
      { status: 403 },
    );
    await assert.rejects(
      archiveMember(actor, owner.id, {
        reason: 'Teste isolado',
        confirmed: true,
      }),
      { status: 403 },
    );
    await assert.rejects(revokeSessions(actor, owner.id), { status: 403 });
    await assert.rejects(changeInvitation(actor, ownerInvitation, 'resend'), {
      status: 403,
    });
    await assert.rejects(changeInvitation(actor, ownerInvitation, 'cancel'), {
      status: 403,
    });
  }
  const db = await database();
  await assert.rejects(
    db.query("UPDATE profiles SET name='Alteração indevida' WHERE id=$1", [
      owner.id,
    ]),
    { code: '42501' },
  );
  await assert.rejects(
    db.query('DELETE FROM profiles WHERE id=$1', [owner.id]),
    { code: '42501' },
  );
  const profile = (await listTeam(supervisor)).find(
    (item) => item.id === owner.id,
  )!;
  assert.equal(profile.email, owner.email);
  assert.ok(profile.active);
  assert.ok(!('access_kind' in profile || 'password_hash' in profile));
});

void test('login técnico funciona e a recuperação comum permanece indisponível para essa conta', async () => {
  assert.equal(await sessionUser(oldSession), null);
  const logged = await authenticate({ email: owner.email, password });
  assert.equal((await sessionUser(logged.raw))?.id, owner.id);
  await forgot({ email: owner.email });
  const db = await database();
  assert.equal(
    (
      await db.query('SELECT 1 FROM password_resets WHERE user_id=$1', [
        owner.id,
      ])
    ).rows.length,
    0,
  );
  assert.equal(
    (
      await db.query('SELECT 1 FROM mail_outbox WHERE recipient=$1', [
        owner.email,
      ])
    ).rows.length,
    0,
  );
  await assert.rejects(
    resetPassword({ token: oldReset, password: 'NovaSenhaSomenteTeste!' }),
    { status: 400 },
  );
  assert.equal((await sessionUser(logged.raw))?.id, owner.id);
});

void test('administradores comerciais têm a mesma gestão de conta e recuperação', async () => {
  const update = {name: supervisor.name + ' atualizado', email: supervisor.email, phone: supervisor.phone, role:'ADMIN', status:'ATIVO', confirmed:true};
  await saveMember(admin, update, supervisor.id);
  assert.equal((await listTeam(admin)).find(row => row.id === supervisor.id)?.name, update.name);
  await saveMember(admin, {...update, name:supervisor.name}, supervisor.id);
  await forgot({ email: supervisor.email });
  const mail = (
    await (
      await database()
    ).query<{ body: string }>(
      'SELECT body FROM mail_outbox WHERE recipient=$1',
      [supervisor.email],
    )
  ).rows[0];
  const resetCode = /[?]token=([^\s]+)/.exec(mail.body)![1];
  await resetPassword({ token: resetCode, password });
  const logged = await authenticate({ email: supervisor.email, password });
  assert.deepEqual(
    await getSpecialCapabilities((await sessionUser(logged.raw))!, logged.raw),
    ['leads:read', 'leads:self-service'],
  );
});

void test('convites comuns, login de vendedor, edição comercial e recuperação comum continuam funcionando', async () => {
  const entry = {
    name: 'Convidado de teste',
    email: 'convite@fixture.test',
    phone: '11999999999',
    role: 'ADMIN',
  };
  await assert.rejects(
    createInvitation(supervisor, { ...entry, access_kind: 'TECHNICAL_OWNER' }),
  );
  await assert.rejects(
    saveMember(
      supervisor,
      {
        ...entry,
        name: admin.name,
        email: admin.email,
        status: 'ATIVO',
        confirmed: true,
        access_kind: 'TECHNICAL_OWNER',
      },
      admin.id,
    ),
  );
  await assert.rejects(createInvitation(supervisor, {...entry, role:'TECHNICAL_OWNER'}));
  const invite = await createInvitation(supervisor, entry);
  const code = new URL(invite.url).hash.slice('#token='.length);
  assert.equal(
    (await validateInvitation({ email: entry.email, token: code })).role,
    'ADMIN',
  );
  await activateInvitation({
    email: entry.email,
    token: code,
    password,
    confirmation: password,
  });
  const invited = await authenticate({ email: entry.email, password });
  assert.deepEqual(
    await getSpecialCapabilities(
      (await sessionUser(invited.raw))!,
      invited.raw,
    ),
    ['leads:read', 'leads:self-service'],
  );

  await saveMember(
    supervisor,
    {
      name: 'Vendedor atualizado',
      email: seller.email,
      phone: seller.phone,
      role: 'VENDEDOR',
      commercial_area: 'CASAMENTO',
      status: 'ATIVO',
      confirmed: true,
    },
    seller.id,
  );
  await assert.rejects(listTeam(seller), { status: 403 });
  const logged = await authenticate({ email: seller.email, password });
  assert.equal(logged.redirect, '/inicio');
  await forgot({ email: seller.email });
  const mail = (
    await (
      await database()
    ).query<{ body: string }>(
      'SELECT body FROM mail_outbox WHERE recipient=$1',
      [seller.email],
    )
  ).rows[0];
  const resetCode = /[?]token=([^\s]+)/.exec(mail.body)![1];
  const newPassword = 'SenhaComumFicticiaNova!';
  await resetPassword({ token: resetCode, password: newPassword });
  assert.equal(await sessionUser(logged.raw), null);
  assert.equal(
    (await authenticate({ email: seller.email, password: newPassword }))
      .redirect,
    '/inicio',
  );
});

void test('revogar a concessão invalida sessões e mantém a proteção da identidade técnica', async () => {
  const logged = await authenticate({ email: owner.email, password });
  await (
    await database()
  ).query(
    'UPDATE master_internal.special_access SET revoked_at=now() WHERE profile_id=$1',
    [owner.id],
  );
  assert.equal(await sessionUser(logged.raw), null);
  assert.deepEqual(await getSpecialCapabilities(owner, logged.raw), []);
  await assert.rejects(revokeSessions(supervisor, owner.id), { status: 403 });
  const newSession = (await authenticate({email:owner.email,password})).raw;
  assert.deepEqual(await getSpecialCapabilities(owner,newSession), ['leads:read', 'leads:self-service']);
  await assert.rejects(requireSpecialCapability(owner,'technical:settings',newSession),{status:403});
});

void test('a fundação de leads separa demandas, mantém a integração inativa e exige sessão própria para leitura', async () => {
  const db = await database();
  const connection = (
    await db.query<{ id: string; enabled: boolean; connection_status: string }>(
      "INSERT INTO master_internal.integration_connections(provider,company_id) VALUES('BOTCONVERSA','903') RETURNING id,enabled,connection_status",
    )
  ).rows[0];
  assert.equal(connection.enabled, false);
  assert.equal(connection.connection_status, 'NAO_CONFIGURADA');
  await assert.rejects(
    db.query(
      'UPDATE master_internal.integration_connections SET enabled=true WHERE id=$1',
      [connection.id],
    ),
    { code: '23514' },
  );

  const insertLead = `INSERT INTO master_leads.commercial_leads(connection_id,company_id,demand_key,external_contact_id,external_chat_id)
    VALUES($1,$2,$3,'contato-ficticio','atendimento-ficticio') RETURNING id`;
  const lead = (
    await db.query<{ id: string }>(insertLead, [
      connection.id,
      '903',
      'demanda-a',
    ])
  ).rows[0];
  const separate = (
    await db.query<{ id: string }>(insertLead, [
      connection.id,
      '903',
      'demanda-b',
    ])
  ).rows[0];
  assert.notEqual(lead.id, separate.id);
  await assert.rejects(
    db.query(insertLead, [connection.id, '903', 'demanda-a']),
    { code: '23505' },
  );
  await assert.rejects(
    db.query(insertLead, [connection.id, '904', 'demanda-c']),
    { code: '23503' },
  );
  await assert.rejects(
    db.query(
      'UPDATE master_leads.commercial_leads SET self_service=true WHERE id=$1',
      [lead.id],
    ),
    { code: '23514' },
  );

  const event =
    "INSERT INTO master_leads.lead_events(lead_id,source,event_key,event_type) VALUES($1,'OBSERVACAO','observacao-1','ATRIBUICAO_CONFIRMADA')";
  await db.query(event, [lead.id]);
  await assert.rejects(db.query(event, [lead.id]), { code: '23505' });
  await assert.rejects(
    db.query(
      'UPDATE master_leads.lead_events SET occurred_at=now() WHERE lead_id=$1',
      [lead.id],
    ),
    { code: '23514' },
  );

  const session = (await authenticate({ email: supervisor.email, password }))
    .raw;
  await asUser(supervisor, async (tx) => {
    await tx.query("SELECT set_config('app.session_token_hash',$1,true)", [digest(session)]);
    assert.equal((await tx.query('SELECT id FROM master_leads.commercial_leads')).rows.length,0);
  });
  await db.query(
    'UPDATE master_internal.integration_connections SET source_approved_at=now(),source_approved_by=$2 WHERE id=$1',
    [connection.id,owner.id],
  );
  for (const [profile, raw] of [
    [supervisor, session, true],
    [supervisor, oldSession, false],
    [seller, session, false],
    [admin, session, false],
  ] as const) {
    await asUser(profile, async (tx) => {
      await tx.query("SELECT set_config('app.session_token_hash',$1,true)", [
        digest(raw),
      ]);
      assert.equal(
        (await tx.query('SELECT id FROM master_leads.commercial_leads')).rows
          .length,
        0,
      );
      assert.equal(
        (await tx.query('SELECT id FROM master_leads.lead_events')).rows.length,
        0,
      );
    });
  }
  await assert.rejects(
    asUser(supervisor, (tx) =>
      tx.query('SELECT id FROM master_internal.integration_connections'),
    ),
    { code: '42501' },
  );
});
