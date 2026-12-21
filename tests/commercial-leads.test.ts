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
  readLeadHistoryDetail,
  changeLeadClassification,
} from '../lib/server/commercial-leads';
import { type LeadTab } from '../lib/commercial-leads';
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

void test('classificação local é idempotente, versionada, auditável e bloqueia informação vencida', async () => {
  const db = await database();

  await assert.rejects(
    transition(fixtures.pending, 'assumir', 0),
    { status: 404 },
  );

  const { rows: [source] } = await db.query<{ id: string }>(
    `INSERT INTO master_internal.integration_connections(
       provider, company_id, connection_status, enabled,
       source_approved_at, source_approved_by
     ) VALUES(
       'BOTCONVERSA','210917','OPERACIONAL',true,now(),$1
     ) RETURNING id`,
    [people.owner.id],
  );

  try {
    await db.query(
      `INSERT INTO master_internal.integration_user_mappings(
         connection_id, external_responsible_id, profile_id, linked_by
       ) VALUES($1,'action-supervisor',$2,$3)`,
      [source.id, people.supervisor.id, people.owner.id],
    );

    const { rows: [item] } = await db.query<{ id: string }>(
      `INSERT INTO master_leads.commercial_leads(
         connection_id, company_id, demand_key, external_contact_id,
         display_name, case_status, responsibility, responsible_user_id,
         information_status, last_observed_at, commercial_scope_confirmed_at
       ) VALUES(
         $1,'210917','action-test','action-test',
         'Teste operacional fictício','ABERTO','SUPERVISAO',$2,
         'CONFIRMADA',now(),now()
       ) RETURNING id`,
      [source.id, people.supervisor.id],
    );

    const lead = item.id;
    const key = randomUUID();

    const race = await Promise.allSettled([
      transition(lead, 'assumir', 0, key),
      transition(lead, 'assumir', 0),
    ]);

    assert.equal(
      race.filter((result) => result.status === 'fulfilled').length,
      1,
    );

    if (race[0].status === 'fulfilled') {
      await transition(lead, 'assumir', 0, key);
    }

    const claimed = await detail(lead);

    assert.equal(claimed.lead.state, 'ATENDIMENTO_PROPRIO');
    assert.equal(claimed.lead.classification_version, 1);

    assert.deepEqual(
      claimed.events.rows
        .filter((event) => event.event_type === 'ATENDIMENTO_PROPRIO')
        .map((event) => event.actor_name),
      [people.supervisor.name],
    );

    const release = randomUUID();

    await transition(lead, 'retornar', 1, release);
    await transition(lead, 'retornar', 1, release);

    assert.equal((await detail(lead)).lead.queue_basis, 'LOCAL');

    await assert.rejects(
      transition(lead, 'assumir', 0),
      { status: 409 },
    );

    await db.query(
      `UPDATE master_leads.commercial_leads
       SET last_observed_at=now()-interval '10 minutes'
       WHERE id=$1`,
      [lead],
    );

    await db.query(
      `UPDATE master_leads.commercial_leads
       SET commercial_scope_confirmed_at=last_observed_at
       WHERE id=$1`,
      [lead],
    );

    await assert.rejects(
      transition(lead, 'assumir', 2),
      { status: 404 },
    );

    await db.query(
      `UPDATE master_leads.commercial_leads
       SET last_observed_at=now()
       WHERE id=$1`,
      [lead],
    );

    await assert.rejects(
      transition(lead, 'assumir', 2),
      { status: 404 },
    );

    await db.query(
      `UPDATE master_leads.commercial_leads
       SET commercial_scope_confirmed_at=last_observed_at
       WHERE id=$1`,
      [lead],
    );

    await db.query(
      `UPDATE master_internal.integration_connections
       SET enabled=false WHERE id=$1`,
      [source.id],
    );

    await assert.rejects(
      transition(lead, 'assumir', 2),
      { status: 404 },
    );

    await db.query(
      `UPDATE master_internal.integration_connections
       SET enabled=true WHERE id=$1`,
      [source.id],
    );

    await transition(lead, 'assumir', 2);

    assert.equal(
      (await detail(lead)).lead.state,
      'ATENDIMENTO_PROPRIO',
    );

    await db.query(
      `UPDATE master_leads.commercial_leads
       SET responsibility='OUTRO_SETOR',
           responsible_user_id=NULL
       WHERE id=$1`,
      [lead],
    );

    await assert.rejects(
      transition(lead, 'retornar', 3),
      { status: 404 },
    );
  } finally {
    await db.transaction(async (tx) => {
      // This test owns an in-memory database and removes only its synthetic source.
      await tx.exec('ALTER TABLE master_leads.verified_commercial_history DISABLE TRIGGER protect_verified_history');
      await tx.query('DELETE FROM master_leads.verified_commercial_history WHERE connection_id=$1', [source.id]);
      await tx.exec('ALTER TABLE master_leads.verified_commercial_history ENABLE TRIGGER protect_verified_history');
      await tx.query(
        `DELETE FROM master_leads.lead_events
         WHERE lead_id IN (
           SELECT id FROM master_leads.commercial_leads
           WHERE connection_id=$1
         )`,
        [source.id],
      );

      await tx.query(
        'DELETE FROM master_leads.commercial_leads WHERE connection_id=$1',
        [source.id],
      );

      await tx.query(
        'DELETE FROM master_internal.integration_user_mappings WHERE connection_id=$1',
        [source.id],
      );

      await tx.query(
        'DELETE FROM master_internal.integration_connections WHERE id=$1',
        [source.id],
      );
    });
  }

  await assert.rejects(
    transition(fixtures.unapproved, 'assumir', 0),
    { status: 404 },
  );

  await assert.rejects(
    transition(fixtures.distributed, 'assumir', 0),
    { status: 404 },
  );
});

void test('estado de origem incompatível encerra a classificação local sem criar negócio ou compromisso', async () => {
  const db = await database();
  await db.query(
    "UPDATE master_leads.commercial_leads SET information_status='DESATUALIZADA' WHERE id=$1",
    [fixtures.own],
  );
  await assert.rejects(detail(fixtures.own), { status: 404 });
  await db.query(
    "UPDATE master_leads.commercial_leads SET responsibility='VENDEDOR',responsible_user_id=$2,information_status='CONFIRMADA' WHERE id=$1",
    [fixtures.own, people.seller.id],
  );
  await assert.rejects(detail(fixtures.own), { status: 404 });

  const classification = await db.query(
    `SELECT self_service, responsibility
     FROM master_leads.commercial_leads WHERE id=$1`,
    [fixtures.own],
  );

  assert.deepEqual(classification.rows, [
    { self_service: false, responsibility: 'VENDEDOR' },
  ]);

  const previousEvents = await db.query(
    `SELECT count(*)::int AS total
     FROM master_leads.lead_events
     WHERE lead_id=$1 AND event_type='ATENDIMENTO_PROPRIO'`,
    [fixtures.own],
  );

  assert.equal(previousEvents.rows[0].total, 1);
  await db.query(
    "UPDATE master_leads.commercial_leads SET case_status='ENCERRADO' WHERE id=$1",
    [fixtures.stale],
  );
  await assert.rejects(detail(fixtures.stale), { status: 404 });

  const closed = await db.query(
    `SELECT case_status, self_service
     FROM master_leads.commercial_leads WHERE id=$1`,
    [fixtures.stale],
  );

  assert.deepEqual(closed.rows, [
    { case_status: 'ENCERRADO', self_service: false },
  ]);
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
  await assert.rejects(
    transition(lead, 'assumir', 1),
    { status: 404 },
  );

  // Synthetic local state used only to verify reconciliation.
  await db.query(
    'UPDATE master_leads.commercial_leads SET self_service=true WHERE id=$1',
    [lead],
  );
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
  assert.equal(await fetchAs(40), 'OBSERVADO');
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


void test('historico protegido permite leitura apenas pela supervisao autorizada', async () => {
  const scoped = (person: Profile, sql: string, token = sessions.get(person.id)!) =>
    asUser(person, async (tx) => {
      await tx.query(
        "SELECT set_config('app.session_token_hash',$1,true)",
        [digest(token)],
      );
      return tx.query(sql);
    });

  const sql = 'SELECT id FROM master_leads.commercial_history_workspace';

  for (const person of [people.owner, people.supervisor, people.admin]) {
    const result = await scoped(person, sql);
    assert.deepEqual(result.rows, []);
  }

  for (const person of [people.seller, people.secondSeller]) {
    const result = await scoped(person, sql);
    assert.deepEqual(result.rows, []);
  }

  const invalid = await scoped(
    people.supervisor,
    sql,
    'invalid-history-session',
  );

  assert.deepEqual(invalid.rows, []);

  const foreign = await scoped(
    people.supervisor,
    sql,
    sessions.get(people.owner.id)!,
  );

  assert.deepEqual(foreign.rows, []);

  await assert.rejects(
    scoped(
      people.supervisor,
      'SELECT source_event_id FROM master_leads.verified_commercial_history',
    ),
    { code: '42501' },
  );

  await assert.rejects(
    scoped(
      people.owner,
      'DELETE FROM master_leads.verified_commercial_history',
    ),
    { code: '42501' },
  );

  await assert.rejects(
    scoped(
      people.supervisor,
      "UPDATE master_leads.verified_commercial_history SET display_name='Alterado'",
    ),
    { code: '42501' },
  );

  await assert.rejects(
    scoped(
      people.owner,
      'INSERT INTO master_leads.verified_commercial_history DEFAULT VALUES',
    ),
    { code: '42501' },
  );
});

void test('historico comercial permanece protegido apos transferencia de setor', async () => {
  const db = await database();

  const { rows: [source] } = await db.query<{ id: string }>(
    `INSERT INTO master_internal.integration_connections(
      provider, company_id, connection_status, enabled,
      source_approved_at, source_approved_by
    ) VALUES(
      'BOTCONVERSA','210917','OPERACIONAL',true,now(),$1
    )
    ON CONFLICT (provider,company_id)
    DO UPDATE SET
      connection_status='OPERACIONAL',
      enabled=true,
      source_approved_at=now(),
      source_approved_by=EXCLUDED.source_approved_by
    RETURNING id`,
    [people.owner.id],
  );

  const { rows: mappings } = await db.query(
    `SELECT profile_id
     FROM master_internal.integration_user_mappings
     WHERE connection_id=$1 AND profile_id=$2
       AND ended_at IS NULL`,
    [source.id, people.seller.id],
  );

  if (!mappings.length) {
    await db.query(
      `INSERT INTO master_internal.integration_user_mappings(
        connection_id, external_responsible_id, profile_id, linked_by
      ) VALUES($1,'history-seller',$2,$3)`,
      [source.id, people.seller.id, people.owner.id],
    );
  }

  const { rows: [lead] } = await db.query<{ id: string }>(
    `INSERT INTO master_leads.commercial_leads(
      connection_id, company_id, demand_key,
      external_contact_id, display_name, segment,
      case_status, responsibility, responsible_user_id,
      information_status, last_observed_at,
      commercial_scope_confirmed_at
    ) VALUES(
      $1,'210917','history-test','history-contact',
      'Lead ficticio comercial','CASAMENTO',
      'ABERTO','VENDEDOR',$2,'CONFIRMADA',now(),now()
    ) RETURNING id`,
    [source.id, people.seller.id],
  );

  const { rows: [event] } = await db.query<{ id: string }>(
    `INSERT INTO master_leads.lead_events(
      lead_id, source, event_key, event_type,
      occurred_at, observed_at, next_responsible_id
    ) VALUES(
      $1,'EVENTO_ORIGEM','history-distribution',
      'DISTRIBUIDO',now(),now(),$2
    ) RETURNING id`,
    [lead.id, people.seller.id],
  );

  await db.query(
    `INSERT INTO master_leads.verified_commercial_history(
      lead_id, source_event_id, connection_id,
      company_id, display_name, segment,
      source, event_type, occurred_at, observed_at,
      next_responsible_id, scope_verified_at
    )
    SELECT l.id,e.id,l.connection_id,l.company_id,
      l.display_name,l.segment,e.source,e.event_type,
      e.occurred_at,e.observed_at,e.next_responsible_id,
      l.commercial_scope_confirmed_at
    FROM master_leads.commercial_leads l
    JOIN master_leads.lead_events e ON e.lead_id=l.id
    WHERE l.id=$1 AND e.id=$2`,
    [lead.id, event.id],
  );

  const read = (
    person: Profile,
    relation: string,
    token = sessions.get(person.id)!,
  ) =>
    asUser(person, async (tx) => {
      await tx.query(
        "SELECT set_config('app.session_token_hash',$1,true)",
        [digest(token)],
      );

      return tx.query(
        `SELECT * FROM ${relation} WHERE ${
          relation.endsWith('active_commercial_workspace')
            ? 'id'
            : 'lead_id'
        }=$1`,
        [lead.id],
      );
    });

  const history = 'master_leads.commercial_history_workspace';
  const active = 'master_leads.active_commercial_workspace';

  assert.equal((await read(people.supervisor, active)).rows.length, 1);
  assert.equal((await read(people.supervisor, history)).rows.length, 1);
  assert.equal((await read(people.owner, history)).rows.length, 1);
  assert.equal((await read(people.admin, history)).rows.length, 1);

  for (const person of [
    people.seller,
    people.secondSeller,
  ]) {
    assert.deepEqual((await read(person, history)).rows, []);
  }

  assert.deepEqual(
    (await read(people.supervisor, history, 'invalid-session')).rows,
    [],
  );

  assert.deepEqual(
    (await read(
      people.supervisor,
      history,
      sessions.get(people.owner.id)!,
    )).rows,
    [],
  );

  await db.query(
    `UPDATE master_leads.commercial_leads
     SET responsibility='OUTRO_SETOR',
         responsible_user_id=NULL,
         display_name='Informacao posterior de outro setor'
     WHERE id=$1`,
    [lead.id],
  );

  assert.deepEqual((await read(people.supervisor, active)).rows, []);

  const preserved = await read(people.supervisor, history);

  assert.equal(preserved.rows.length, 1);
  assert.equal(preserved.rows[0].display_name, 'Lead ficticio comercial');
  assert.equal(preserved.rows[0].event_type, 'DISTRIBUIDO');
  assert.equal(preserved.rows[0].next_responsible_id, people.seller.id);

  // Consulta individual protegida apos transferencia.
  const historyDetail = (
    person: Profile,
    id = lead.id,
    query = '',
    token = sessions.get(person.id)!,
  ) =>
    readLeadHistoryDetail(
      person,
      id,
      new URLSearchParams(query),
      token,
    );

  for (const person of [people.owner, people.supervisor, people.admin]) {
    const result = await historyDetail(person);

    assert.equal(result.historical, true);
    assert.equal(result.lead.id, lead.id);
    assert.equal(result.lead.display_name, 'Lead ficticio comercial');
    assert.equal(result.lead.segment, 'CASAMENTO');
    assert.equal(result.events.rows.length, 1);
    assert.equal(result.events.rows[0].event_type, 'DISTRIBUIDO');

    const serialized = JSON.stringify(result);

    assert.ok(!serialized.includes('Informacao posterior de outro setor'));
    assert.ok(!serialized.includes('history-contact'));
    assert.ok(!serialized.includes('source_event_id'));
    assert.ok(!serialized.includes('external_contact_id'));
    assert.ok(!serialized.includes('responsible_user_id'));
    assert.ok(!serialized.includes('classification_version'));

    assert.equal('action' in result.lead, false);
  }

  await assert.rejects(
    detail(lead.id, people.supervisor),
    { status: 404 },
  );

  for (const person of [
    people.seller,
    people.secondSeller,
  ]) {
    await assert.rejects(
      historyDetail(person),
      { status: 403 },
    );
  }

  await assert.rejects(
    historyDetail(people.supervisor, lead.id, '', 'invalid-session'),
    { status: 403 },
  );

  await assert.rejects(
    historyDetail(
      people.supervisor,
      lead.id,
      '',
      sessions.get(people.owner.id)!,
    ),
    { status: 403 },
  );

  await assert.rejects(
    historyDetail(people.supervisor, randomUUID()),
    { status: 404 },
  );

  await assert.rejects(
    historyDetail(people.supervisor, 'invalid-id'),
    { status: 404 },
  );

  for (const query of [
    'page=0',
    'page=-1',
    'page=abc',
    'page=1&page=2',
    'department=Financeiro',
  ]) {
    await assert.rejects(
      historyDetail(people.supervisor, lead.id, query),
      { status: 400 },
    );
  }

  await assert.rejects(
    db.query(
      `UPDATE master_leads.verified_commercial_history
       SET display_name='Alteracao indevida' WHERE lead_id=$1`,
      [lead.id],
    ),
    { code: '42501' },
  );

  await assert.rejects(
    db.query(
      `DELETE FROM master_leads.verified_commercial_history
       WHERE lead_id=$1`,
      [lead.id],
    ),
    { code: '42501' },
  );

  await db.query(
    `UPDATE master_internal.integration_connections
     SET enabled=false, connection_status='PAUSADA'
     WHERE id=$1`,
    [source.id],
  );

  assert.equal((await read(people.supervisor, history)).rows.length, 1);

  assert.equal(
    (await historyDetail(people.supervisor)).lead.display_name,
    'Lead ficticio comercial',
  );

  await db.query(
    `UPDATE master_internal.integration_connections
     SET connection_status='DESABILITADA_SEGURANCA'
     WHERE id=$1`,
    [source.id],
  );

  assert.deepEqual((await read(people.supervisor, history)).rows, []);
  assert.deepEqual((await read(people.owner, history)).rows, []);

  for (const person of [people.owner, people.supervisor, people.admin]) {
    await assert.rejects(
      historyDetail(person),
      { status: 404 },
    );
  }
});

void test('consultas antigas nao contornam o isolamento comercial', async () => {
  const relations = [
    'master_leads.commercial_leads',
    'master_leads.lead_events',
    'master_leads.commercial_workspace',
    'master_leads.commercial_timeline',
    'master_leads.active_commercial_workspace',
  ];

  for (const person of [
    people.owner,
    people.supervisor,
    people.seller,
    people.secondSeller,
    people.admin,
  ]) {
    await asUser(person, async (tx) => {
      await tx.query(
        "SELECT set_config('app.session_token_hash',$1,true)",
        [digest(sessions.get(person.id)!)],
      );

      for (const relation of relations) {
        const result = await tx.query(
          `SELECT id FROM ${relation}`,
        );

        assert.deepEqual(
          result.rows,
          [],
          `Acesso indevido: ${relation}`,
        );
      }
    });
  }
});
