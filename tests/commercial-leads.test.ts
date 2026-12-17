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
import { reconcileSimulatedLead } from '../lib/server/mcp-lead-reconciliation';
import { simulateSubscriber } from '../lib/server/mcp-subscriber-simulation';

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

async function prepareSimulatedConnection() {
  const db = await database();
  const {
    rows: [connection],
  } = await db.query<{ id: string }>(
    `INSERT INTO master_internal.integration_connections
      (provider, company_id, connection_status, source_approved_at, source_approved_by)
      VALUES ('BOTCONVERSA','210917','AGUARDANDO_HOMOLOGACAO', now(), $1) RETURNING id`,
    [people.owner.id],
  );
  for (const [external, profile] of [
    [1, people.supervisor],
    [2, people.seller],
    [3, people.secondSeller],
    [4, people.admin],
  ] as const) {
    await db.query(
      `INSERT INTO master_internal.integration_user_mappings
        (connection_id, external_responsible_id, profile_id, linked_by)
        VALUES ($1,$2,$3,$4)`,
      [connection.id, String(external), profile.id, people.owner.id],
    );
  }
  return connection.id;
}

async function simulatedDemand(
  connection: string,
  contact: string,
  company = '210917',
) {
  const db = await database();
  const {
    rows: [lead],
  } = await db.query<{ id: string }>(
    `INSERT INTO master_leads.commercial_leads
     (connection_id, company_id, demand_key, external_contact_id, captured_at)
     VALUES ($1, $2, $3, $4, now() - interval '1 minute') RETURNING id`,
    [connection, company, randomUUID(), contact],
  );
  return lead.id;
}

function subscriberReply(
  subscriber: number,
  responsible: number | null,
  open = true,
) {
  return {
    id: subscriber,
    assigned_to:
      responsible === null
        ? null
        : { id: responsible, full_name: 'Pessoa fictícia', extra: 'Descartar' },
    is_case_opened: open,
    case_close_reason_id: open ? null : 71,
    phone: 'telefone-ficticio',
    messages: ['dado-injetado-ficticio'],
  };
}

void test('projeção get_subscriber descarta extras, separa responsável ausente e impede uso fora da simulação', async () => {
  assert.deepEqual(
    await simulateSubscriber(
      'get_subscriber',
      5001,
      new Map([[5001, () => subscriberReply(5001, 2, false)]]),
    ),
    {
      kind: 'OBSERVADO',
      snapshot: {
        id: 5001,
        assigned_to: { id: 2 },
        is_case_opened: false,
        case_close_reason_id: 71,
      },
    },
  );
  for (const value of [
    subscriberReply(5002, 2),
    { ...subscriberReply(5001, 2), is_case_opened: 'false' },
  ]) {
    assert.deepEqual(
      await simulateSubscriber(
        'get_subscriber',
        5001,
        new Map([[5001, () => value]]),
      ),
      { kind: 'INCOMPATIVEL' },
    );
  }
  assert.deepEqual(
    await simulateSubscriber(
      'get_subscriber',
      5001,
      new Map([[5001, () => ({ id: 5001, is_case_opened: true })]]),
    ),
    { kind: 'RESPONSAVEL_OMITIDO' },
  );
  assert.deepEqual(
    await simulateSubscriber(
      'get_subscriber',
      Number.MAX_SAFE_INTEGER + 1,
      new Map(),
    ),
    { kind: 'INCOMPATIVEL' },
  );
  const accidentalBroadTool = 'search_subscribers' as Parameters<
    typeof simulateSubscriber
  >[0];
  assert.deepEqual(
    await simulateSubscriber(accidentalBroadTool, 5001, new Map()),
    { kind: 'INCOMPATIVEL' },
  );
  process.env.DATABASE_URL = 'postgres://fake.example.test/blocked';
  try {
    await assert.rejects(
      reconcileSimulatedLead(randomUUID(), new Map()),
      /testes isolado em memória/,
    );
  } finally {
    process.env.DATABASE_URL = '';
  }
});

let simulatedConnection: string;

void test('reconciliação observa supervisão, vendedores, atendimento próprio, setor e encerramento sem fabricar vendas ou autoria', async () => {
  simulatedConnection = await prepareSimulatedConnection();
  const lead = await simulatedDemand(simulatedConnection, '5001');
  const db = await database();
  let detected = Date.now() - 1500;
  const fetchAs = (owner: number | null, open = true) =>
    reconcileSimulatedLead(
      lead,
      new Map([[5001, () => subscriberReply(5001, owner, open)]]),
      { now: () => new Date(++detected), outsideSector: new Set([30]) },
    );
  const state = async () =>
    (
      await db.query(
        'SELECT responsibility, responsible_user_id, self_service, case_status, information_status FROM master_leads.commercial_leads WHERE id = $1',
        [lead],
      )
    ).rows[0];

  assert.equal(await fetchAs(1), 'OBSERVADO');
  assert.deepEqual(await state(), {
    responsibility: 'SUPERVISAO',
    responsible_user_id: people.supervisor.id,
    self_service: false,
    case_status: 'ABERTO',
    information_status: 'CONFIRMADA',
  });
  await transition(lead, 'assumir', 1);
  assert.equal(await fetchAs(1), 'OBSERVADO');
  assert.equal((await state()).self_service, true);
  assert.equal(await fetchAs(2), 'OBSERVADO');
  assert.equal((await state()).responsible_user_id, people.seller.id);
  assert.equal((await state()).self_service, false);
  assert.equal(await fetchAs(3), 'OBSERVADO');
  assert.equal((await state()).responsible_user_id, people.secondSeller.id);
  assert.equal(await fetchAs(1), 'OBSERVADO');
  assert.equal((await state()).responsible_user_id, people.supervisor.id);
  assert.equal(await fetchAs(30), 'OBSERVADO');
  assert.equal((await state()).responsibility, 'OUTRO_SETOR');
  assert.equal(await fetchAs(4), 'OBSERVADO');
  assert.equal((await state()).responsibility, 'DESCONHECIDO');
  assert.equal(await fetchAs(null, false), 'OBSERVADO');
  assert.deepEqual(await state(), {
    responsibility: 'DESCONHECIDO',
    responsible_user_id: null,
    self_service: false,
    case_status: 'ENCERRADO',
    information_status: 'CONFIRMADA',
  });
  assert.equal(await fetchAs(null), 'OBSERVADO');
  assert.equal(await fetchAs(null), 'OBSERVADO');
  const events = await db.query<{
    event_type: string;
    occurred_at: unknown;
    actor_user_id: unknown;
  }>(
    `SELECT event_type, occurred_at, actor_user_id
     FROM master_leads.lead_events WHERE lead_id = $1 AND source = 'OBSERVACAO' ORDER BY observed_at`,
    [lead],
  );
  assert.deepEqual(
    events.rows.map((row) => row.event_type),
    [
      'ATRIBUICAO_CONFIRMADA',
      'DISTRIBUIDO',
      'REDISTRIBUIDO',
      'RETORNO_SUPERVISAO',
      'ENCAMINHADO_OUTRO_SETOR',
      'RESPONSAVEL_DESCONHECIDO',
      'ENCERRADO',
      'REABERTO',
    ],
  );
  assert.ok(
    events.rows.every(
      (row) => row.occurred_at === null && row.actor_user_id === null,
    ),
  );
  assert.deepEqual(
    (await db.query('SELECT count(*)::int AS total FROM appointments')).rows,
    [{ total: 0 }],
  );
});

void test('reconciliação preserva o último estado em falhas e descarta respostas antigas ou concorrentes', async () => {
  const lead = await simulatedDemand(simulatedConnection, '5002');
  const stamp = Date.now() - 1500;
  const schedule = (ms: number, fixture: () => unknown) =>
    reconcileSimulatedLead(lead, new Map([[5002, fixture]]), {
      now: () => new Date(stamp + ms),
    });
  assert.equal(await schedule(1, () => subscriberReply(5002, 1)), 'OBSERVADO');
  assert.equal(
    await schedule(2, () => {
      throw new Error('resposta fictícia indisponível');
    }),
    'INDISPONIVEL',
  );
  const db = await database();
  const state = async () =>
    (
      await db.query(
        'SELECT responsible_user_id, information_status FROM master_leads.commercial_leads WHERE id = $1',
        [lead],
      )
    ).rows[0];
  assert.deepEqual(await state(), {
    responsible_user_id: people.supervisor.id,
    information_status: 'DESATUALIZADA',
  });
  assert.equal(
    await schedule(1, () => assert.fail('consulta repetida')),
    'DESATUALIZADA',
  );

  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<unknown>();
  const old = schedule(3, () => {
    started.resolve();
    return delayed.promise;
  });
  await started.promise;
  assert.equal(await schedule(4, () => subscriberReply(5002, 3)), 'OBSERVADO');
  delayed.resolve(subscriberReply(5002, 2));
  assert.equal(await old, 'DESATUALIZADA');
  assert.deepEqual(await state(), {
    responsible_user_id: people.secondSeller.id,
    information_status: 'CONFIRMADA',
  });
});

void test('somente demanda comercial vinculada à companhia fixa é consultada, com ambiguidade bloqueada antes e depois da consulta', async () => {
  const databaseConnection = (
    await (
      await database()
    ).query<{ id: string }>(
      "SELECT id FROM master_internal.integration_connections WHERE company_id = '90401'",
    )
  ).rows[0].id;
  const outsideCompany = await simulatedDemand(
    databaseConnection,
    '5003',
    '90401',
  );
  const lead = await simulatedDemand(simulatedConnection, '5003');
  const invalidContact = await simulatedDemand(simulatedConnection, '005003');
  let queried = 0;
  const data = new Map([
    [
      5003,
      () => {
        queried++;
        return subscriberReply(5003, 1);
      },
    ],
  ]);
  for (const id of [randomUUID(), invalidContact, outsideCompany]) {
    assert.equal(await reconcileSimulatedLead(id, data), 'NAO_ELEGIVEL');
  }
  assert.equal(queried, 0);

  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<unknown>();
  const inFlight = reconcileSimulatedLead(
    lead,
    new Map([
      [
        5003,
        () => {
          started.resolve();
          return response.promise;
        },
      ],
    ]),
  );
  await started.promise;
  const sibling = await simulatedDemand(simulatedConnection, '5003');
  response.resolve(subscriberReply(5003, 1));
  assert.equal(await inFlight, 'MULTIPLAS_DEMANDAS');
  assert.equal(await reconcileSimulatedLead(lead, data), 'MULTIPLAS_DEMANDAS');
  assert.equal(
    await reconcileSimulatedLead(sibling, data),
    'MULTIPLAS_DEMANDAS',
  );
  assert.equal(queried, 0);
  const db = await database();
  assert.deepEqual(
    (
      await db.query(
        'SELECT responsibility FROM master_leads.commercial_leads WHERE id IN ($1, $2)',
        [lead, sibling],
      )
    ).rows,
    [
      { responsibility: 'AGUARDANDO_CONFIRMACAO' },
      { responsibility: 'AGUARDANDO_CONFIRMACAO' },
    ],
  );
});
