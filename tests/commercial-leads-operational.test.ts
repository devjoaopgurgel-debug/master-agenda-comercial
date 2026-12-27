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
import { leadTabs, type LeadTab } from '../lib/commercial-leads';
import { readSellerLeads } from '../lib/server/seller-leads';
import { recordSimulatedCommercialObservation } from '../lib/server/simulated-commercial-history';
import { setTimeout as delay } from 'node:timers/promises';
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
  fixtures = await seedCommercialLeadFixtures(
    db,
    {
      owner: people.owner.id,
      supervisor: people.supervisor.id,
      seller: people.seller.id,
      secondSeller: people.secondSeller.id,
      admin: people.admin.id,
    },
    new Date(),
    true,
  );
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
  for (const id of [
    fixtures.captured,
    fixtures.closed,
    fixtures.unknown,
    fixtures.other,
    fixtures.stale,
    fixtures.unapproved,
    fixtures.unmapped,
  ]) {
    await assert.rejects(detail(id), { status: 404 });
  }
  assert.notEqual(fixtures.captured, fixtures.pending);
  assert.ok(
    !JSON.stringify(await detail(fixtures.pending)).includes(
      'fake-contact-shared',
    ),
  );
});

void test('supervisão lista os abertos e filtra o responsável atual sem ampliar acesso', async () => {
  const open = await view('abertos');
  assert.equal(open.tab, 'abertos');
  assert.ok(open.leads.rows.some((row) => row.id === fixtures.pending));
  assert.ok(open.leads.rows.some((row) => row.state === 'DISTRIBUIDO'));
  assert.ok(!open.leads.rows.some((row) => row.id === fixtures.stale));
  const supervision = await view('abertos', 'responsible=' + people.supervisor.id);
  assert.equal(supervision.tab, 'abertos');
  assert.ok(supervision.leads.rows.length > 0);
  assert.ok(supervision.leads.rows.every((row) => row.responsible_name === people.supervisor.name));
  assert.ok(open.responsibles.some(({ id }) => id === people.supervisor.id));
  for (const person of [people.seller, people.secondSeller]) {
    assert.ok(open.responsibles.some(({ id }) => id === person.id));
    const assigned = await view('abertos', 'responsible=' + person.id);
    assert.equal(assigned.tab, 'abertos');
    assert.ok(assigned.leads.rows.every((row) => row.responsible_name === person.name));
    await assert.rejects(view('abertos', '', person), { status: 403 });
  }
  await assert.rejects(view('abertos', 'responsible=' + people.admin.id), { status: 400 });
});

void test('indicadores separam observado, confirmado, demandas únicas, redistribuições, devoluções e encerramentos', async () => {
  const result = await view('visao-geral');
  assert.equal(result.tab, 'visao-geral');
  assert.equal(result.integration, 'OPERACIONAL');
  const data = result.overview;
  assert.equal(data.received, 9);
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
    1,
  );
  assert.equal(
    data.states.find((row) => row.state === 'OUTRO_SETOR')?.count ?? 0,
    0,
  );
  assert.equal(
    data.states.find((row) => row.state === 'DISTRIBUIDO')?.count,
    2,
  );
  assert.equal(data.states.find((row) => row.state === 'PENDENCIA')?.count, 3);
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
    new Set([fixtures.distributed, fixtures.observedDistribution]),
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
  assert.deepEqual(
    bySeller.leads.rows.map((row) => row.id),
    [fixtures.observedDistribution],
  );
  assert.equal(bySeller.leads.rows[0]?.responsible_name, people.seller.name);

  const bySecondSeller = await view(
    'distribuidos',
    'seller=' + people.secondSeller.id,
  );
  assert.equal(bySecondSeller.tab, 'distribuidos');
  assert.deepEqual(
    bySecondSeller.leads.rows.map((row) => row.id),
    [fixtures.distributed],
  );
  assert.equal(
    bySecondSeller.leads.rows[0]?.responsible_name,
    people.secondSeller.name,
  );

  const sellerHistory = await view('historico', 'seller=' + people.seller.id);
  assert.equal(sellerHistory.tab, 'historico');
  assert.ok(
    sellerHistory.events.rows.some(
      (event) =>
        event.lead_id === fixtures.distributed &&
        event.event_type === 'DISTRIBUIDO',
    ),
  );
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
    assert.deepEqual(await view(tab, '', people.admin), await view(tab, '', people.owner));
    for (const profile of [people.seller, people.secondSeller])
      await assert.rejects(view(tab, 'seller=' + people.seller.id, profile), {
        status: 403,
      });
  }
  for (const person of [people.owner, people.admin])
    await assert.rejects(transition(fixtures.pending, 'assumir', 0, randomUUID(), person), { status: 409 });
  await assert.rejects(transition(fixtures.pending, 'assumir', 0, randomUUID(), people.seller), { status: 403 });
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

void test('status da companhia autorizada protege filas e histórico em todos os estados', async () => {
  const db = await database();
  const {
    rows: [other],
  } = await db.query<{ id: string }>(
    `UPDATE master_internal.integration_connections
     SET source_approved_at=now(),source_approved_by=$1,connection_status='OPERACIONAL',enabled=true
     WHERE company_id='90402' RETURNING id`,
    [people.owner.id],
  );
  await db.query(
    `INSERT INTO master_internal.integration_user_mappings
    (connection_id,external_responsible_id,profile_id,linked_by)
    VALUES($1,'fixture-other-source',$2,$3)`,
    [other.id, people.seller.id, people.owner.id],
  );
  try {
    const stateCases = [
      ['OPERACIONAL', true, 'OPERACIONAL', true, true],
      ['OPERACIONAL', false, 'DESABILITADA', false, true],
      ['PAUSADA', false, 'PAUSADA', false, true],
      [
        'REAUTENTICACAO_NECESSARIA',
        false,
        'REAUTENTICACAO_NECESSARIA',
        false,
        true,
      ],
      ['DESCONECTADA', false, 'DESCONECTADA', false, true],
      ['AGUARDANDO_HOMOLOGACAO', false, 'AGUARDANDO_HOMOLOGACAO', false, true],
      ['NAO_CONFIGURADA', false, 'NAO_CONFIGURADA', false, false],
      ['DESABILITADA_SEGURANCA', false, 'DESABILITADA_SEGURANCA', false, false],
    ] as const;
    for (const [status, enabled, expected, active, history] of stateCases) {
      await db.query(
        'UPDATE master_internal.integration_connections SET connection_status=$2,enabled=$3 WHERE id=$1',
        [fixtures.connection, status, enabled],
      );
      const result = await view('pendencias');
      assert.equal(result.integration, expected);
      assert.equal(result.tab, 'pendencias');
      assert.equal(result.leads.rows.length > 0, active);
      const past = await view('historico');
      assert.equal(past.tab, 'historico');
      assert.equal(past.events.rows.length > 0, history);
      const seller = await readSellerLeads(
        people.seller,
        sessions.get(people.seller.id),
      );
      assert.equal(seller.total > 0, active);
    }
    await db.query(
      `UPDATE master_internal.integration_connections
      SET enabled=false,connection_status='PAUSADA',source_approved_at=NULL,source_approved_by=NULL
      WHERE id=$1`,
      [fixtures.connection],
    );
    await assert.rejects(
      readLeadHistoryDetail(
        people.owner,
        fixtures.pending,
        new URLSearchParams(),
        sessions.get(people.owner.id),
      ),
      { status: 404 },
    );
    await asUser(people.owner, async (tx) => {
      await tx.query("SELECT set_config('app.session_token_hash',$1,true)", [
        digest(sessions.get(people.owner.id)!),
      ]);
      assert.deepEqual(
        (
          await tx.query(
            'SELECT connection_id FROM master_internal.lead_commercial_parties()',
          )
        ).rows,
        [],
      );
    });
  } finally {
    await db.query(
      `UPDATE master_internal.integration_connections
      SET source_approved_at=now()-interval '20 days',source_approved_by=$2,connection_status='OPERACIONAL',enabled=true
      WHERE id=$1`,
      [fixtures.connection, people.owner.id],
    );
  }
});

void test('ciclo comercial simulado preserva somente eventos verificados, inclusive classificação local e reentrada', async () => {
  const db = await database();
  const {
    rows: [lead],
  } = await db.query<{ id: string }>(
    `INSERT INTO master_leads.commercial_leads
    (connection_id,company_id,demand_key,external_contact_id,captured_at)
    VALUES($1,'210917','verified-cycle','verified-cycle',now()-interval '1 hour') RETURNING id`,
    [fixtures.connection],
  );
  const commercial = {
    displayName: 'Solicitação fictícia verificada',
    segment: 'CASAMENTO',
    services: ['BUFFET'],
    eventDate: null,
  };
  const privateSnapshot = {
    ...commercial,
    displayName: 'Dado privado de outro setor',
  };
  const history = () =>
    readLeadHistoryDetail(
      people.owner,
      lead.id,
      new URLSearchParams(),
      sessions.get(people.owner.id),
    );
  const sellers = async (person: Profile) =>
    (await readSellerLeads(person, sessions.get(person.id))).leads.some(
      (entry) => entry.id === lead.id,
    );
  async function observation(
    scope: string,
    externalResponsibleId: string | null,
    options: Record<string, unknown> = {},
  ) {
    await delay(3);
    const input = {
      id: randomUUID(),
      leadId: lead.id,
      companyId: '210917',
      contactId: 'verified-cycle',
      observedAt: new Date(),
      scope,
      caseStatus: 'ABERTO',
      externalResponsibleId,
      snapshot: commercial,
      ...options,
    };
    return {
      input,
      outcome: await recordSimulatedCommercialObservation(input),
    };
  }
  const first = await observation('COMERCIAL', 'fixture-attendant-0');
  assert.equal(first.outcome, 'COMERCIAL_CONFIRMADA');
  assert.equal((await detail(lead.id)).lead.state, 'PENDENCIA');
  assert.equal(
    await recordSimulatedCommercialObservation(first.input),
    'REPETIDA',
  );
  assert.equal(
    (await observation('COMERCIAL', 'fixture-attendant-1')).outcome,
    'COMERCIAL_CONFIRMADA',
  );
  assert.equal(await sellers(people.seller), true);
  assert.equal(await sellers(people.secondSeller), false);
  await observation('COMERCIAL', 'fixture-attendant-2');
  assert.equal(await sellers(people.seller), false);
  assert.equal(await sellers(people.secondSeller), true);
  await observation('COMERCIAL', 'fixture-attendant-0');
  const pending = await detail(lead.id);
  const actionId = randomUUID();
  await transition(
    lead.id,
    'assumir',
    pending.lead.classification_version,
    actionId,
  );
  await transition(
    lead.id,
    'assumir',
    pending.lead.classification_version,
    actionId,
  );
  assert.equal((await detail(lead.id)).lead.state, 'ATENDIMENTO_PROPRIO');
  assert.equal(
    (await history()).events.rows.filter(
      (event) => event.event_type === 'ATENDIMENTO_PROPRIO',
    ).length,
    1,
  );

  await observation('OUTRO_SETOR', 'fixture-attendant-0', {
    snapshot: privateSnapshot,
  });
  await assert.rejects(detail(lead.id), { status: 404 });
  assert.equal(await sellers(people.seller), false);
  assert.equal((await history()).lead.display_name, commercial.displayName);
  const {
    rows: [forged],
  } = await db.query<{ id: string }>(
    `INSERT INTO master_leads.lead_events
    (lead_id,source,event_key,event_type,occurred_at,observed_at,actor_user_id)
    VALUES($1,'CLASSIFICACAO_LOCAL','legacy-unverified','RETORNO_PENDENCIA',now(),now(),$2) RETURNING id`,
    [lead.id, people.supervisor.id],
  );
  await assert.rejects(
    db.query(
      `INSERT INTO master_leads.verified_commercial_history
    (lead_id,source_event_id,connection_id,company_id,source,event_type,occurred_at,observed_at,
      actor_user_id,scope_verified_at)
    SELECT l.id,e.id,l.connection_id,l.company_id,e.source,'ATENDIMENTO_PROPRIO',
      e.occurred_at,e.observed_at,e.actor_user_id,e.observed_at
    FROM master_leads.commercial_leads l JOIN master_leads.lead_events e ON e.lead_id=l.id
    WHERE e.id=$1`,
      [forged.id],
    ),
    { code: '23514' },
  );
  await assert.rejects(
    db.query(
      `UPDATE master_leads.lead_events SET event_key='alterado'
     WHERE lead_id=$1 AND event_type='ATENDIMENTO_PROPRIO'`,
      [lead.id],
    ),
    { code: '42501' },
  );
  await observation('DESCONHECIDO', 'fixture-attendant-0', {
    snapshot: privateSnapshot,
  });
  await assert.rejects(detail(lead.id), { status: 404 });
  await observation('COMERCIAL', 'not-mapped', { snapshot: privateSnapshot });
  await assert.rejects(detail(lead.id), { status: 404 });
  await observation('COMERCIAL', 'fixture-attendant-1');
  const returned = await detail(lead.id);
  assert.equal(returned.lead.state, 'DISTRIBUIDO');
  assert.equal(returned.lead.display_name, commercial.displayName);
  assert.ok(!JSON.stringify(returned).includes('Dado privado'));
  assert.ok(
    !returned.events.rows.some(
      (e) => e.id === forged.id || e.event_type === 'RETORNO_PENDENCIA',
    ),
  );
  await asUser(people.owner, async (tx) => {
    await tx.query("SELECT set_config('app.session_token_hash',$1,true)", [
      digest(sessions.get(people.owner.id)!),
    ]);
    assert.deepEqual(
      (
        await tx.query('SELECT id FROM master_leads.lead_events WHERE id=$1', [
          forged.id,
        ])
      ).rows,
      [],
    );
  });
  await observation('COMERCIAL', 'fixture-attendant-1', {
    caseStatus: 'ENCERRADO',
    snapshot: privateSnapshot,
  });
  await assert.rejects(detail(lead.id), { status: 404 });
  assert.equal(await sellers(people.seller), false);
  assert.equal((await history()).lead.display_name, commercial.displayName);
  await observation('COMERCIAL', 'fixture-attendant-1');
  assert.equal(await sellers(people.seller), true);
  const final = await history();
  const types = final.events.rows.map((e) => e.event_type);
  for (const type of [
    'CAPTADO',
    'ATRIBUICAO_CONFIRMADA',
    'DISTRIBUIDO',
    'REDISTRIBUIDO',
    'RETORNO_SUPERVISAO',
    'ATENDIMENTO_PROPRIO',
    'ENCAMINHADO_OUTRO_SETOR',
    'ENCERRADO',
    'REABERTO',
  ])
    assert.ok(types.includes(type as (typeof types)[number]), type);
  assert.ok(
    final.events.rows
      .filter((e) => e.source === 'OBSERVACAO')
      .every((e) => e.occurred_at === null && e.actor_name === null),
  );
  assert.ok(!JSON.stringify(final).includes('Dado privado'));
  await assert.rejects(
    db.exec('TRUNCATE master_leads.verified_commercial_history'),
    { code: '42501' },
  );
  const prior = new Date(Date.now() - 2000);
  assert.equal(
    (
      await observation('COMERCIAL', 'fixture-attendant-2', {
        observedAt: prior,
      })
    ).outcome,
    'DESATUALIZADA',
  );
  assert.equal(await sellers(people.seller), true);
  await assert.rejects(
    recordSimulatedCommercialObservation({
      ...first.input,
      companyId: '90402',
    }),
  );
  await assert.rejects(
    readLeadHistoryDetail(
      people.seller,
      lead.id,
      new URLSearchParams(),
      sessions.get(people.seller.id),
    ),
    { status: 403 },
  );
  await db.query(
    "UPDATE master_leads.commercial_leads SET display_name='Mudança sem prova' WHERE id=$1",
    [lead.id],
  );
  assert.equal(await sellers(people.seller), false);
  await assert.rejects(detail(lead.id), { status: 404 });
  assert.equal((await history()).lead.display_name, commercial.displayName);
});
