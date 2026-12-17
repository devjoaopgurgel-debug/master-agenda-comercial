import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { Profile } from '../lib/domain';
import { authenticate } from '../lib/server/auth';
import { asUser, closeDatabase, database } from '../lib/server/db';
import { digest, hashPassword } from '../lib/server/security';
import {
  readLeadView,
  readLeadDetail,
  changeLeadClassification,
} from '../lib/server/commercial-leads';
import { leadTabs, type LeadTab } from '../lib/commercial-leads';
import { seedCommercialLeadFixtures } from './fixtures/commercial-leads';

Object.assign(process.env, {
  NODE_ENV: 'test',
  PGLITE_PATH: ':memory:',
  DATABASE_URL: '',
  DATABASE_PROVIDER: '',
  NETLIFY: '',
});
const password = 'Conta-Ficticia-04!';
let people: Record<
  'owner' | 'supervisor' | 'seller' | 'secondSeller' | 'admin',
  Profile
>;
const sessions = new Map<string, string>();
let fixtures: Awaited<ReturnType<typeof seedCommercialLeadFixtures>>;

before(async () => {
  const db = await database();
  for (const file of (await readdir('db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort())
    await db.transaction(async (tx) =>
      tx.exec(await readFile('db/migrations/' + file, 'utf8')),
    );
  const hash = await hashPassword(password);
  const records = [];
  for (const [name, role] of [
    ['owner', 'ADMIN'],
    ['supervisor', 'ADMIN'],
    ['seller', 'VENDEDOR'],
    ['secondSeller', 'VENDEDOR'],
    ['admin', 'ADMIN'],
  ] as const) {
    const {
      rows: [profile],
    } = await db.query<Profile>(
      `INSERT INTO profiles(name,email,password_hash,role,phone,commercial_area)
      VALUES($1,$2,$3,$4,'11999999999',CASE WHEN $4='VENDEDOR' THEN 'CASAMENTO' END)
      RETURNING id,name,email,role,active,status,phone,commercial_area`,
      [name, name.toLowerCase() + '@lead-test.example', hash, role],
    );
    records.push([name, profile] as const);
  }
  people = Object.fromEntries(records) as typeof people;
  await db.query(
    "INSERT INTO master_internal.special_access(profile_id,access_kind) VALUES($1,'TECHNICAL_OWNER'),($2,'LEAD_SUPERVISOR')",
    [people.owner.id, people.supervisor.id],
  );
  for (const person of Object.values(people)) {
    const session = await authenticate({ email: person.email, password });
    sessions.set(person.id, session.raw);
  }
  const initial = await view('visao-geral');
  assert.equal(initial.integration, 'NAO_CONFIGURADA');
  assert.equal(initial.tab, 'visao-geral');
  assert.equal(initial.overview.received, 0);
  fixtures = await seedCommercialLeadFixtures(db, {
    owner: people.owner.id,
    supervisor: people.supervisor.id,
    seller: people.seller.id,
    secondSeller: people.secondSeller.id,
    admin: people.admin.id,
  });
});
after(closeDatabase);

function view(tab: LeadTab, query = '', person = people.supervisor) {
  return readLeadView(
    person,
    tab,
    new URLSearchParams(query),
    sessions.get(person.id),
  );
}
function detail(id: string, person = people.supervisor) {
  return readLeadDetail(
    person,
    id,
    new URLSearchParams(),
    sessions.get(person.id),
  );
}
function transition(
  id: string,
  action: 'assumir' | 'retornar',
  version: number,
  requestId = randomUUID(),
  person = people.supervisor,
) {
  return changeLeadClassification(
    person,
    id,
    action,
    { version, requestId },
    sessions.get(person.id),
  );
}

void test('fila atual só contém demandas abertas atribuídas à supervisão em fonte aprovada', async () => {
  const result = await view('pendencias');
  assert.equal(result.tab, 'pendencias');
  assert.deepEqual(
    result.leads.rows.map((row) => row.id),
    [fixtures.returned, fixtures.detected, fixtures.pending],
  );
  assert.equal(
    result.leads.rows.find((row) => row.id === fixtures.detected)?.queue_basis,
    'DETECTADO',
  );
  assert.equal(
    result.leads.rows.find((row) => row.id === fixtures.pending)?.queue_basis,
    'CONFIRMADO',
  );
  assert.equal((await detail(fixtures.captured)).lead.state, 'SEM_CONFIRMACAO');
  assert.equal((await detail(fixtures.closed)).lead.state, 'ENCERRADO');
  await assert.rejects(detail(fixtures.unapproved), { status: 404 });
  assert.notEqual(fixtures.captured, fixtures.pending);
  assert.ok(
    !JSON.stringify(await detail(fixtures.pending)).includes(
      'fake-contact-shared',
    ),
  );
});

void test('indicadores separam observado, confirmado, demandas únicas, redistribuições, devoluções e encerramentos', async () => {
  const result = await view('visao-geral');
  assert.equal(result.tab, 'visao-geral');
  assert.equal(result.integration, 'DESABILITADA');
  const data = result.overview;
  assert.equal(data.received, 12);
  assert.equal(data.distributed, 2);
  assert.equal(data.dispatches, 3);
  assert.equal(data.reassigned, 1);
  assert.equal(data.returned, 1);
  assert.equal(data.closed, 1);
  assert.deepEqual(data.firstDelay, { count: 2, average: 105, median: 105 });
  assert.equal(data.waitConfirmed.count, 2);
  assert.equal(data.waitDetected.count, 1);
  assert.equal(
    data.states.find((row) => row.state === 'ATENDIMENTO_PROPRIO')?.count,
    2,
  );
  assert.equal(
    data.states.find((row) => row.state === 'OUTRO_SETOR')?.count,
    1,
  );
  assert.deepEqual(
    data.sellers.map((row) => [row.uniqueLeads, row.events, row.returned]),
    [
      [2, 2, 1],
      [1, 1, 0],
    ],
  );
  assert.equal(data.trend.length, 30);
  const resultList = await view('distribuidos');
  assert.equal(resultList.tab, 'distribuidos');
  assert.deepEqual(
    new Set(resultList.leads.rows.map((row) => row.id)),
    new Set([
      fixtures.distributed,
      fixtures.observedDistribution,
      fixtures.returned,
    ]),
  );
  const reassigned = await detail(fixtures.distributed);
  assert.equal(reassigned.lead.first_seller, people.seller.name);
  assert.equal(reassigned.lead.responsible_name, people.secondSeller.name);
  assert.equal(reassigned.lead.confirmed_changes, 2);
  const observed = await detail(fixtures.observedDistribution);
  assert.equal(observed.lead.distribution_confirmed, false);
  assert.equal(observed.events.rows[0].occurred_at, null);
  assert.equal(observed.events.rows[0].actor_name, null);
  await assert.rejects(
    fixtures.event(
      fixtures.distributed,
      'DISTRIBUIDO',
      610,
      people.supervisor.id,
      people.seller.id,
    ),
    { code: '23505' },
  );
  const unchanged = await view('visao-geral');
  assert.equal(unchanged.tab, 'visao-geral');
  assert.equal(unchanged.overview.dispatches, 3);
});

void test('filtros de vendedor usam o encaminhamento no período, sem reconstituir uma fila histórica', async () => {
  const bySeller = await view('distribuidos', 'seller=' + people.seller.id);
  assert.equal(bySeller.tab, 'distribuidos');
  const distributed = bySeller.leads.rows.find(
    (row) => row.id === fixtures.distributed,
  );
  assert.equal(distributed?.distribution_seller, people.seller.name);
  assert.equal(distributed?.responsible_name, people.secondSeller.name);
  const segment = await view(
    'visao-geral',
    'segment=FORMATURA&service=FOTOGRAFIA&seller=' + people.secondSeller.id,
  );
  assert.equal(segment.tab, 'visao-geral');
  assert.equal(segment.overview.dispatches, 1);
  const historical = await view(
    'visao-geral',
    'period=personalizado&from=2020-01-01&to=2020-01-02',
  );
  assert.equal(historical.tab, 'visao-geral');
  assert.equal(historical.overview.received, 0);
  assert.equal(
    historical.overview.states.find((row) => row.state === 'PENDENCIA')?.count,
    3,
  );
  const history = await view('historico');
  assert.equal(history.tab, 'historico');
  assert.equal(history.events.rows.length, 15);
  assert.equal(history.events.hasNext, true);
  const secondPage = await view('historico', 'page=2');
  assert.equal(secondPage.tab, 'historico');
  assert.ok(secondPage.events.rows.length > 0);
  assert.ok(
    !secondPage.events.rows.some((event) =>
      history.events.rows.some((prior) => prior.id === event.id),
    ),
  );
  for (const query of [
    'page=0',
    'page=2001',
    'q=ab&q=cd',
    'company_id=90401',
    'seller=' + people.admin.id,
    'period=personalizado&from=2024-02-31&to=2024-03-01',
  ])
    await assert.rejects(view('historico', query), { status: 400 });
  await assert.rejects(view('pendencias', 'period=hoje'), { status: 400 });
});

void test('matriz de acesso protege páginas de dados, ações, IDs, colunas privadas e histórico', async () => {
  for (const tab of Object.keys(leadTabs) as LeadTab[]) {
    assert.equal((await view(tab, '', people.owner)).tab, tab);
    for (const profile of [people.seller, people.admin])
      await assert.rejects(view(tab, 'seller=' + people.seller.id, profile), {
        status: 403,
      });
  }
  for (const person of [people.owner, people.seller, people.admin])
    await assert.rejects(
      transition(fixtures.pending, 'assumir', 0, randomUUID(), person),
      { status: 403 },
    );
  await assert.rejects(
    readLeadDetail(
      people.seller,
      fixtures.pending,
      new URLSearchParams(),
      sessions.get(people.seller.id),
    ),
    { status: 403 },
  );
  await assert.rejects(
    readLeadDetail(
      people.owner,
      fixtures.pending,
      new URLSearchParams(),
      sessions.get(people.supervisor.id),
    ),
    { status: 403 },
  );
  await assert.rejects(detail(randomUUID()), { status: 404 });
  await assert.rejects(detail('uuid-invalido'), { status: 404 });
  assert.equal(
    (await detail(fixtures.pending, people.owner)).lead.action,
    null,
  );
  const scoped = (sql: string) =>
    asUser(people.supervisor, async (tx) => {
      await tx.query("SELECT set_config('app.session_token_hash',$1,true)", [
        digest(sessions.get(people.supervisor.id)!),
      ]);
      return tx.query(sql);
    });
  await assert.rejects(
    scoped('SELECT external_contact_id FROM master_leads.commercial_leads'),
    { code: '42501' },
  );
  await assert.rejects(
    scoped('SELECT external_actor_id FROM master_leads.lead_events'),
    { code: '42501' },
  );
  await assert.rejects(
    scoped("UPDATE master_leads.lead_events SET event_type='ENCERRADO'"),
    { code: '42501' },
  );
});

void test('classificação local é idempotente, versionada, auditável e bloqueia informação vencida', async () => {
  const key = randomUUID();
  const race = await Promise.allSettled([
    transition(fixtures.pending, 'assumir', 0, key),
    transition(fixtures.pending, 'assumir', 0),
  ]);
  assert.equal(
    race.filter((result) => result.status === 'fulfilled').length,
    1,
  );
  const accepted = race[0].status === 'fulfilled' ? key : undefined;
  if (accepted) await transition(fixtures.pending, 'assumir', 0, accepted);
  const claimed = await detail(fixtures.pending);
  assert.equal(claimed.lead.state, 'ATENDIMENTO_PROPRIO');
  assert.equal(claimed.lead.classification_version, 1);
  assert.deepEqual(
    claimed.events.rows
      .filter((event) => event.event_type === 'ATENDIMENTO_PROPRIO')
      .map((event) => event.actor_name),
    [people.supervisor.name],
  );
  const release = randomUUID();
  await transition(fixtures.pending, 'retornar', 1, release);
  await transition(fixtures.pending, 'retornar', 1, release);
  assert.equal((await detail(fixtures.pending)).lead.queue_basis, 'LOCAL');
  await assert.rejects(transition(fixtures.pending, 'assumir', 0), {
    status: 409,
  });
  assert.equal(
    (await detail(fixtures.stale)).lead.information_status,
    'DESATUALIZADA',
  );
  assert.equal(
    (await detail(fixtures.stale)).lead.state,
    'ATENDIMENTO_PROPRIO',
  );
  await assert.rejects(transition(fixtures.stale, 'retornar', 0), {
    status: 409,
  });
  await assert.rejects(transition(fixtures.unapproved, 'assumir', 0), {
    status: 404,
  });
  await assert.rejects(transition(fixtures.distributed, 'assumir', 0), {
    status: 409,
  });
});

void test('estado de origem incompatível encerra a classificação local sem criar negócio ou compromisso', async () => {
  const db = await database();
  await db.query(
    "UPDATE master_leads.commercial_leads SET information_status='DESATUALIZADA' WHERE id=$1",
    [fixtures.own],
  );
  assert.equal((await detail(fixtures.own)).lead.state, 'ATENDIMENTO_PROPRIO');
  await db.query(
    "UPDATE master_leads.commercial_leads SET responsibility='VENDEDOR',responsible_user_id=$2,information_status='CONFIRMADA' WHERE id=$1",
    [fixtures.own, people.seller.id],
  );
  assert.equal((await detail(fixtures.own)).lead.state, 'DISTRIBUIDO');
  assert.ok(
    (await detail(fixtures.own)).events.rows.some(
      (event) => event.event_type === 'ATENDIMENTO_PROPRIO',
    ),
  );
  await db.query(
    "UPDATE master_leads.commercial_leads SET case_status='ENCERRADO' WHERE id=$1",
    [fixtures.stale],
  );
  assert.equal((await detail(fixtures.stale)).lead.state, 'ENCERRADO');
  const counts = await db.query(
    "SELECT count(*) FILTER (WHERE record_kind='APPOINTMENT')::int AS appointments,count(*) FILTER (WHERE record_kind='OPPORTUNITY')::int AS opportunities FROM appointments",
  );
  assert.deepEqual(counts.rows, [{ appointments: 0, opportunities: 0 }]);
});
