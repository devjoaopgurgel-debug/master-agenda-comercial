import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { before, after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Profile } from '../lib/domain';
import { database, closeDatabase, asUser } from '../lib/server/db';
import { authenticate } from '../lib/server/auth';
import { digest, hashPassword } from '../lib/server/security';
import { readSellerLeads } from '../lib/server/seller-leads';
import {
  changeLeadClassification,
  readLeadDetail,
  readLeadHistoryDetail,
} from '../lib/server/commercial-leads';
import { readTechnicalView } from '../lib/server/technical-settings';
import {
  SimulatedCommercialSource,
  type CommercialFixtureTool,
} from '../lib/server/mcp-commercial-simulation';
import {
  manageSimulatedMapping,
  listSimulatedManagers,
} from '../lib/server/commercial-mapping-simulation';
import { synchronizeSimulatedCommercialLeads } from '../lib/server/mcp-commercial-sync';
import {
  recordSimulatedOwnerObservation,
  recordSimulatedCommercialObservation,
} from '../lib/server/simulated-commercial-history';

Object.assign(process.env, {
  NODE_ENV: 'test',
  PGLITE_PATH: ':memory:',
  DATABASE_URL: '',
  DATABASE_PROVIDER: '',
  NETLIFY: '',
});
const password = 'Ficticio-20.4!';
const people: Record<string, Profile> = {};
const tokens: Record<string, string> = {};
const actor = (name: string) => ({
  user: people[name],
  sessionToken: tokens[name],
});
let connectionId: string;
let mappings: Record<string, string> = {};
type Contact = { responsible: number | null; open: boolean; name: string };
const contacts = new Map<number, Contact>();
const calls: { tool: CommercialFixtureTool; input: Record<string, unknown> }[] =
  [];
let badPage: { manager: number; page: number } | undefined;
const unavailable = new Set<number>();
let hook:
  | ((
      tool: CommercialFixtureTool,
      input: Record<string, unknown>,
    ) => Promise<void>)
  | undefined;
const team = [101, 102, 103, 104, 105, 900, 999];
function subscriber(id: number, c: Contact) {
  return {
    id,
    full_name: c.name,
    is_case_opened: c.open,
    assigned_to:
      c.responsible === null
        ? null
        : { id: c.responsible, full_name: 'Nome externo ignorado' },
    phone: 'DADO PRIVADO',
    email: 'DADO PRIVADO',
    fields: [{ value: 'DADO PRIVADO' }],
    tags: ['DADO PRIVADO'],
    messages: ['DADO PRIVADO'],
  };
}
const source = new SimulatedCommercialSource({
  companyId: 210917,
  access: 'read',
  async invoke(tool, input) {
    calls.push({ tool, input });
    await hook?.(tool, input);
    if (tool === 'list_managers')
      return {
        count: team.length,
        next: null,
        results: team.map((id) => ({
          id,
          full_name: 'Pessoa fictícia ' + id,
          is_active: true,
          can_receive_chats: id !== 105,
          permissions: { live_chat: true },
          email: 'DADO PRIVADO',
        })),
      };
    if (tool === 'get_subscriber' && 'subscriber_id' in input) {
      const row = contacts.get(input.subscriber_id);
      if (!row || unavailable.has(input.subscriber_id)) return {};
      return subscriber(input.subscriber_id, row);
    }
    if (tool === 'search_subscribers' && 'assigned_manager_id' in input) {
      if (
        badPage?.manager === input.assigned_manager_id &&
        badPage.page === input.page
      )
        return { count: 30, results: [] };
      const rows = [...contacts]
        .filter(
          ([, c]) => c.open && c.responsible === input.assigned_manager_id,
        )
        .sort(([a], [b]) => a - b)
        .map(([id, c]) => subscriber(id, c));
      return {
        count: rows.length,
        next: rows.length > input.page * 30 ? 'opaque-next' : null,
        results: rows.slice((input.page - 1) * 30, input.page * 30),
      };
    }
    throw new Error('Ferramenta fora da simulação');
  },
});
const create = (name: string, id: number) =>
  manageSimulatedMapping(actor('owner'), source, {
    operation: 'CRIAR',
    externalId: id,
    profileId: people[name].id,
    confirmExclusive: true,
  });
const sync = async (
  options: Parameters<typeof synchronizeSimulatedCommercialLeads>[2] = {},
) => {
  await delay(3);
  return synchronizeSimulatedCommercialLeads(connectionId, source, {
    confirmedNonCommercial: new Set([900]),
    ...options,
  });
};
const lead = async (id: number) => {
  const db = await database();
  return (
    await db.query<{
      id: string;
      responsibility: string;
      responsible_user_id: string | null;
      case_status: string;
      display_name: string;
      last_observed_at: Date | null;
      commercial_scope_mapping_id: string | null;
      information_status: string;
    }>(
      'SELECT id,responsibility,responsible_user_id,case_status,display_name,last_observed_at,commercial_scope_mapping_id,information_status FROM master_leads.commercial_leads WHERE connection_id=$1 AND external_contact_id=$2',
      [connectionId, String(id)],
    )
  ).rows[0];
};
const seller = async (name: string, id: string) =>
  (await readSellerLeads(people[name], tokens[name])).leads.some(
    (row) => row.id === id,
  );
const history = async (id: string) =>
  readLeadHistoryDetail(people.owner, id, new URLSearchParams(), tokens.owner);
const detail = async (id: string) =>
  readLeadDetail(
    people.supervisor,
    id,
    new URLSearchParams(),
    tokens.supervisor,
  );
const change = async (
  id: number,
  responsible: number | null,
  open = true,
  name = 'Nome comercial fictício',
) => {
  contacts.set(id, { responsible, open, name });
  await sync();
  return lead(id);
};
before(async () => {
  const db = await database();
  for (const file of (await readdir('db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort())
    await db.transaction(async (tx) =>
      tx.exec(await readFile('db/migrations/' + file, 'utf8')),
    );
  const hash = await hashPassword(password);
  for (const [name, role] of [
    ['owner', 'ADMIN'],
    ['supervisor', 'ADMIN'],
    ['seller', 'VENDEDOR'],
    ['second', 'VENDEDOR'],
    ['admin', 'ADMIN'],
    ['inactive', 'VENDEDOR'],
  ]) {
    const {
      rows: [p],
    } = await db.query<Profile>(
      `INSERT INTO profiles(name,email,password_hash,role,commercial_area)
      VALUES($1,$2,$3,$4,CASE WHEN $4='VENDEDOR' THEN 'CASAMENTO' END)
      RETURNING id,name,email,role,active,status,phone,commercial_area`,
      [name, name + '@20-4.example', hash, role],
    );
    people[name] = p;
  }
  await db.query(
    "INSERT INTO master_internal.special_access(profile_id,access_kind) VALUES($1,'TECHNICAL_OWNER'),($2,'LEAD_SUPERVISOR')",
    [people.owner.id, people.supervisor.id],
  );
  for (const [name, p] of Object.entries(people))
    tokens[name] = (await authenticate({ email: p.email, password })).raw;
  await db.query(
    "UPDATE profiles SET active=false,status='DESATIVADO' WHERE id=$1",
    [people.inactive.id],
  );
  connectionId = (
    await db.query<{ id: string }>(
      `INSERT INTO master_internal.integration_connections(provider,company_id,enabled,connection_status,source_approved_at,source_approved_by)
    VALUES('BOTCONVERSA','210917',true,'OPERACIONAL',now(),$1) RETURNING id`,
      [people.owner.id],
    )
  ).rows[0].id;
});
after(closeDatabase);

void test('estratégia começa bloqueada, companhia e consentimento são fixos e somente owner vê diretório', async () => {
  assert.equal((await sync()).status, 'BLOQUEADA');
  await assert.rejects(create('seller', 102), { status: 409 });
  await assert.rejects(listSimulatedManagers(actor('supervisor'), source), {
    status: 403,
  });
  await assert.rejects(listSimulatedManagers(actor('admin'), source), {
    status: 403,
  });
  await assert.rejects(
    synchronizeSimulatedCommercialLeads(
      connectionId,
      new SimulatedCommercialSource({
        companyId: 999,
        access: 'read',
        invoke() {
          throw new Error('não deve consultar');
        },
      }),
    ),
    /Contexto/,
  );
  await assert.rejects(
    synchronizeSimulatedCommercialLeads(
      connectionId,
      new SimulatedCommercialSource({
        companyId: 210917,
        access: 'write',
        invoke() {
          throw new Error('não deve consultar');
        },
      }),
    ),
    /Contexto/,
  );
  assert.ok(
    !JSON.stringify(
      await listSimulatedManagers(actor('owner'), source),
    ).includes('DADO PRIVADO'),
  );
});

void test('vínculos exclusivos explícitos e auditados, duplicação, perfil incompatível, inativo ou agente inelegível', async () => {
  const db = await database();
  await db.query(
    "UPDATE master_internal.integration_connections SET responsibility_scope_mode='SIMULACAO' WHERE id=$1",
    [connectionId],
  );
  await assert.rejects(
    manageSimulatedMapping(actor('owner'), source, {
      operation: 'CRIAR',
      externalId: 101,
      profileId: people.supervisor.id,
      confirmExclusive: false,
    }),
    { status: 400 },
  );
  await assert.rejects(manageSimulatedMapping(actor('admin'),source,{operation:'CRIAR',externalId:104,profileId:people.admin.id,confirmExclusive:true}),{status:403});
  await assert.rejects(create('inactive', 104), { status: 400 });
  await assert.rejects(create('seller', 105), { status: 409 });
  mappings = {
    supervisor: await create('supervisor', 101),
    seller: await create('seller', 102),
    second: await create('second', 103),
  };
  await assert.rejects(create('seller', 104), { status: 409 });
  await assert.rejects(create('second', 102), { status: 409 });
  const view = await readTechnicalView(
    people.owner,
    'vinculos',
    new URLSearchParams(),
    tokens.owner,
  );
  assert.equal(view.tab, 'vinculos');
  assert.ok(
    view.mappings.rows.every((m) => m.exclusive_confirmed_at && m.active),
  );
  const log = await readTechnicalView(
    people.owner,
    'auditoria',
    new URLSearchParams('action=MAPEAMENTO_EXCLUSIVIDADE_CONFIRMADA'),
    tokens.owner,
  );
  assert.equal(log.tab, 'auditoria');
  assert.equal(log.audit.rows.length, 3);
});

void test('descoberta da supervisão e dos vendedores, isolamento e descarte antes da persistência', async () => {
  contacts.set(1001, {
    responsible: 101,
    open: true,
    name: 'Projeto Alfa fictício',
  });
  contacts.set(1002, {
    responsible: 102,
    open: true,
    name: 'Projeto Beta fictício',
  });
  contacts.set(1003, { responsible: 999, open: true, name: 'DADO PRIVADO' });
  contacts.set(1004, { responsible: null, open: true, name: 'DADO PRIVADO' });
  contacts.set(1005, { responsible: 900, open: true, name: 'DADO PRIVADO' });
  contacts.set(1006, { responsible: 103, open: false, name: 'DADO PRIVADO' });
  assert.equal((await sync()).status, 'CONCLUIDA');
  const a = await lead(1001),
    b = await lead(1002);
  assert.equal(a.commercial_scope_mapping_id, mappings.supervisor);
  assert.equal(b.commercial_scope_mapping_id, mappings.seller);
  assert.equal((await detail(a.id)).lead.state, 'PENDENCIA');
  assert.equal(await seller('seller', b.id), true);
  assert.equal(await seller('second', b.id), false);
  for (const id of [1003, 1004, 1005, 1006])
    assert.equal(await lead(id), undefined);
  const db = await database();
  const record = await db.query('SELECT * FROM master_leads.commercial_leads');
  const past = await db.query(
    'SELECT * FROM master_leads.verified_commercial_history',
  );
  assert.ok(!JSON.stringify([record, past]).includes('DADO PRIVADO'));
  assert.ok(
    !JSON.stringify(await detail(b.id)).includes('external_contact_id'),
  );
  assert.equal(calls.filter((c) => c.tool === 'get_subscriber').length, 0);
  const initialHistory = await history(b.id);
  assert.ok(
    initialHistory.events.rows.some(
      (e) => e.event_type === 'ATRIBUICAO_CONFIRMADA',
    ),
  );
  assert.ok(
    !initialHistory.events.rows.some((e) => e.event_type === 'DISTRIBUIDO'),
  );
});

void test('distribuição detectada, redistribuição, devolução, classificação local, preservação e retorno', async () => {
  const a = await lead(1001);
  await change(1001, 102);
  assert.equal(await seller('seller', a.id), true);
  await change(1001, 103);
  assert.equal(await seller('seller', a.id), false);
  assert.equal(await seller('second', a.id), true);
  await change(1001, 101);
  const pending = await detail(a.id);
  assert.equal(pending.lead.state, 'PENDENCIA');
  await changeLeadClassification(
    people.supervisor,
    a.id,
    'assumir',
    { version: pending.lead.classification_version, requestId: randomUUID() },
    tokens.supervisor,
  );
  assert.equal((await detail(a.id)).lead.state, 'ATENDIMENTO_PROPRIO');
  await change(1001, 900, true, 'DADO PRIVADO DO FINANCEIRO');
  await assert.rejects(detail(a.id), { status: 404 });
  assert.equal(await seller('seller', a.id), false);
  const outside = await history(a.id);
  assert.ok(!JSON.stringify(outside).includes('DADO PRIVADO'));
  assert.ok(
    outside.events.rows.some((e) => e.event_type === 'ENCAMINHADO_OUTRO_SETOR'),
  );
  await change(1001, 102, true, 'Projeto retorno fictício');
  assert.equal(await seller('seller', a.id), true);
  const returned = await history(a.id);
  for (const type of [
    'DISTRIBUIDO',
    'REDISTRIBUIDO',
    'RETORNO_SUPERVISAO',
    'ATENDIMENTO_PROPRIO',
    'ENCAMINHADO_OUTRO_SETOR',
  ])
    assert.ok(
      returned.events.rows.some((e) => e.event_type === type),
      type,
    );
  assert.ok(
    returned.events.rows
      .filter((e) => e.source === 'OBSERVACAO')
      .every((e) => e.occurred_at === null && e.actor_name === null),
  );
});

void test('responsável desconhecido, sem responsável, encerramento e reabertura', async () => {
  const a = await lead(1001);
  await change(1001, 999, true, 'DADO PRIVADO DESCONHECIDO');
  assert.equal((await lead(1001)).responsibility, 'DESCONHECIDO');
  assert.equal(await seller('seller', a.id), false);
  await change(1001, 102);
  await change(1001, null, true, 'DADO PRIVADO NÃO ATRIBUÍDO');
  assert.equal((await lead(1001)).responsibility, 'DESCONHECIDO');
  await change(1001, 102);
  await change(1001, 102, false);
  assert.equal((await lead(1001)).case_status, 'ENCERRADO');
  assert.equal(await seller('seller', a.id), false);
  await change(1001, 102, true);
  assert.equal(await seller('seller', a.id), true);
  const events = (await history(a.id)).events.rows;
  assert.ok(events.some((e) => e.event_type === 'REABERTO'));
  assert.ok(!JSON.stringify(events).includes('DADO PRIVADO'));
});

void test('falha direta não renova a validade, página interrompida é parcial e outras páginas continuam', async () => {
  const a = await lead(1001),
    prior = a.last_observed_at;
  unavailable.add(1001);
  badPage = { manager: 101, page: 1 };
  contacts.set(1100, {
    responsible: 103,
    open: true,
    name: 'Outra página fictícia',
  });
  const result = await sync();
  assert.equal(result.status, 'PARCIAL');
  assert.equal((await lead(1001)).information_status, 'DESATUALIZADA');
  assert.equal(
    new Date((await lead(1001)).last_observed_at!).valueOf(),
    new Date(prior!).valueOf(),
  );
  assert.equal(await seller('seller', a.id), false);
  assert.ok(await lead(1100));
  badPage = undefined;
  unavailable.clear();
  await sync();
  assert.equal(await seller('seller', a.id), true);
});

void test('paginação incremental continua após limite, sem seguir URLs do fornecedor nem duplicar demandas', async () => {
  for (let i = 2000; i < 2033; i++)
    contacts.set(i, {
      responsible: 103,
      open: true,
      name: 'Demanda fictícia ' + i,
    });
  const previous = calls.length;
  for (let i = 0; i < 9 && !(await lead(2032)); i++)
    await sync({ knownBatch: 1, discoveryPages: 1 });
  assert.ok(await lead(2032));
  assert.ok(
    calls
      .slice(previous)
      .some((c) => c.tool === 'search_subscribers' && c.input.page === 2),
  );
  assert.ok(calls.slice(previous).every((c) => c.input.company_id === 210917));
  const db = await database();
  const {
    rows: [duplicates],
  } = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM
    (SELECT external_contact_id FROM master_leads.commercial_leads GROUP BY connection_id,external_contact_id HAVING count(*)>1) d`);
  assert.equal(duplicates.count, 0);
});

void test('reserva concorrente, suspensão durante resposta e encerramento do vínculo impedem nova exposição', async () => {
  const a = await lead(1001);
  let unblock!: () => void, entered!: () => void;
  const blocked = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  hook = async () => {
    entered();
    await blocked;
  };
  const first = sync({ knownBatch: 1, discoveryPages: 1 });
  await Promise.race([
    started,
    first.then(() => {
      throw new Error('A reserva não iniciou a consulta.');
    }),
  ]);
  try {
    assert.equal((await sync()).status, 'OCUPADA');
    await manageSimulatedMapping(actor('owner'), source, {
      operation: 'SUSPENDER',
      mappingId: mappings.seller,
    });
    assert.equal(await seller('seller', a.id), false);
  } finally {
    hook = undefined;
    unblock();
    await first;
  }
  await sync();
  assert.equal(await seller('seller', a.id), false);
  await manageSimulatedMapping(actor('owner'), source, {
    operation: 'ENCERRAR',
    mappingId: mappings.seller,
  });
  assert.equal(await seller('seller', a.id), false);
  mappings.seller = await create('seller', 102);
  assert.equal(await seller('seller', a.id), false);
  await sync();
  assert.equal(await seller('seller', a.id), true);
  assert.ok((await history(a.id)).events.rows.length > 0);
});

void test('perfil inativo, observação vencida, pausa e desativação de segurança, reativação exige prova nova', async () => {
  const db = await database();
  const a = await lead(1001);
  await db.query(
    "UPDATE profiles SET active=false,status='DESATIVADO' WHERE id=$1",
    [people.seller.id],
  );
  await assert.rejects(seller('seller', a.id), { status: 401 });
  await db.query("UPDATE profiles SET active=true,status='ATIVO' WHERE id=$1", [
    people.seller.id,
  ]);
  tokens.seller = (
    await authenticate({ email: people.seller.email, password })
  ).raw;
  await db.query(
    "UPDATE master_leads.commercial_leads SET last_observed_at=now()-interval '6 minutes' WHERE id=$1",
    [a.id],
  );
  assert.equal(await seller('seller', a.id), false);
  await sync();
  assert.equal(await seller('seller', a.id), true);
  await db.query(
    "UPDATE master_internal.integration_connections SET responsibility_scope_mode='DESABILITADA' WHERE id=$1",
    [connectionId],
  );
  assert.equal((await sync()).status, 'BLOQUEADA');
  assert.equal(await seller('seller', a.id), false);
  await db.query(
    "UPDATE master_internal.integration_connections SET responsibility_scope_mode='SIMULACAO' WHERE id=$1",
    [connectionId],
  );
  assert.equal(await seller('seller', a.id), false);
  await sync();
  assert.equal(await seller('seller', a.id), true);
  await db.query(
    "UPDATE master_internal.integration_connections SET enabled=false,connection_status='PAUSADA' WHERE id=$1",
    [connectionId],
  );
  assert.equal((await sync()).status, 'BLOQUEADA');
  assert.equal(await seller('seller', a.id), false);
  assert.ok((await history(a.id)).events.rows.length > 0);
  await db.query(
    "UPDATE master_internal.integration_connections SET connection_status='DESABILITADA_SEGURANCA' WHERE id=$1",
    [connectionId],
  );
  await assert.rejects(history(a.id), { status: 404 });
  await db.query(
    "UPDATE master_internal.integration_connections SET enabled=true,connection_status='OPERACIONAL' WHERE id=$1",
    [connectionId],
  );
  assert.equal(await seller('seller', a.id), false);
  await sync();
  assert.equal(await seller('seller', a.id), true);
});

void test('vínculo legado não equivale à exclusividade e confirmação exige o ID conferido', async () => {
  const db = await database();
  await db.query("UPDATE profiles SET active=true,status='ATIVO' WHERE id=$1", [
    people.inactive.id,
  ]);
  const {
    rows: [legacy],
  } = await db.query<{ id: string }>(
    `INSERT INTO master_internal.integration_user_mappings
    (connection_id,external_responsible_id,profile_id,linked_by) VALUES($1,'104',$2,$3) RETURNING id`,
    [connectionId, people.inactive.id, people.owner.id],
  );
  contacts.set(5001, {
    responsible: 104,
    open: true,
    name: 'Demanda legado fictícia',
  });
  await sync();
  assert.equal(await lead(5001), undefined);
  await assert.rejects(
    manageSimulatedMapping(actor('owner'), source, {
      operation: 'CONFIRMAR',
      mappingId: legacy.id,
      externalId: 101,
      confirmExclusive: true,
    }),
    { status: 400 },
  );
  await manageSimulatedMapping(actor('owner'), source, {
    operation: 'CONFIRMAR',
    mappingId: legacy.id,
    externalId: 104,
    confirmExclusive: true,
  });
  await sync();
  assert.equal((await lead(5001)).commercial_scope_mapping_id, legacy.id);
  await manageSimulatedMapping(actor('owner'), source, {
    operation: 'SUSPENDER',
    mappingId: legacy.id,
  });
  await manageSimulatedMapping(actor('owner'), source, {
    operation: 'ENCERRAR',
    mappingId: legacy.id,
  });
});

void test('ADMIN comum pode ter vínculo exclusivo confirmado, mas não administra vínculos técnicos', async () => {
  const mapping = await create('admin', 104);
  contacts.set(6001, {responsible:104,open:true,name:'Demanda fictícia de outro ADMIN'});
  await sync();
  const demand = await lead(6001);
  assert.equal(demand.responsible_user_id,people.admin.id);
  assert.equal(demand.commercial_scope_mapping_id,mapping);
  const own = await readLeadDetail(people.admin,demand.id,new URLSearchParams(),tokens.admin);
  assert.ok(own.lead.action);
  assert.equal((await detail(demand.id)).lead.action,null);
  await changeLeadClassification(people.admin,demand.id,'assumir',{version:own.lead.classification_version,requestId:randomUUID()},tokens.admin);
  assert.equal((await detail(demand.id)).lead.state,'ATENDIMENTO_PROPRIO');
  await assert.rejects(manageSimulatedMapping(actor('admin'),source,{operation:'SUSPENDER',mappingId:mapping}),{status:403});
  await manageSimulatedMapping(actor('owner'),source,{operation:'SUSPENDER',mappingId:mapping});
  await manageSimulatedMapping(actor('owner'),source,{operation:'ENCERRAR',mappingId:mapping});
});

void test('observações antigas, duplicação da mesma observação e lease expirado não alteram o histórico', async () => {
  const db = await database();
  const {
    rows: [reservation],
  } = await db.query<{ id: string }>(
    `INSERT INTO master_internal.commercial_sync_runs
    (connection_id,expires_at,status) VALUES($1,clock_timestamp()+interval '1 minute','EXECUTANDO') RETURNING id`,
    [connectionId],
  );
  await delay(5);
  const observedAt = new Date();
  const input = {
    id: randomUUID(),
    runId: reservation.id,
    connectionId,
    companyId: '210917',
    contactId: '5002',
    observedAt,
    externalResponsibleId: '101',
    caseStatus: 'ABERTO',
    displayName: 'Prova fictícia repetível',
    confirmedOutside: false,
  };
  assert.equal(
    await recordSimulatedOwnerObservation(input),
    'COMERCIAL_CONFIRMADA',
  );
  assert.equal(await recordSimulatedOwnerObservation(input), 'REPETIDA');
  const created = await lead(5002);
  assert.equal((await history(created.id)).events.rows.length, 2);
  assert.equal(
    await recordSimulatedOwnerObservation({
      ...input,
      id: randomUUID(),
      observedAt: new Date(observedAt.valueOf() - 1),
      externalResponsibleId: '102',
    }),
    'DESATUALIZADA',
  );
  assert.equal((await lead(5002)).responsibility, 'SUPERVISAO');
  await db.query(
    "UPDATE master_internal.commercial_sync_runs SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
    [reservation.id],
  );
  assert.equal(
    await recordSimulatedOwnerObservation({
      ...input,
      id: randomUUID(),
      observedAt: new Date(),
      externalResponsibleId: '102',
    }),
    'NAO_ELEGIVEL',
  );
  assert.equal((await history(created.id)).events.rows.length, 2);
  await sync();
  assert.equal(
    (
      await db.query<{ status: string }>(
        'SELECT status FROM master_internal.commercial_sync_runs WHERE id=$1',
        [reservation.id],
      )
    ).rows[0].status,
    'EXPIRADA',
  );
});
void test('metadados verificados sobrevivem a vencimento, saída, encerramento, reentrada e atualização de nome', async () => {
  const db = await database();
  const {
    rows: [entry],
  } = await db.query<{ id: string }>(
    `INSERT INTO master_leads.commercial_leads(connection_id,company_id,demand_key,external_contact_id,captured_at)
     VALUES($1,'210917','metadata-fixture','6100',now()-interval '1 hour') RETURNING id`,
    [connectionId],
  );
  assert.equal(
    await recordSimulatedCommercialObservation({
      id: randomUUID(),
      leadId: entry.id,
      companyId: '210917',
      contactId: '6100',
      observedAt: new Date(),
      scope: 'COMERCIAL',
      caseStatus: 'ABERTO',
      externalResponsibleId: '101',
      snapshot: {
        displayName: 'Metadados fictícios',
        segment: 'CASAMENTO',
        services: ['BUFFET'],
        eventDate: '2027-08-12',
      },
    }),
    'COMERCIAL_CONFIRMADA',
  );
  const metadata = async () =>
    (
      await db.query(
        'SELECT segment,services,event_date::text AS event_date FROM master_leads.commercial_leads WHERE id=$1',
        [entry.id],
      )
    ).rows[0];
  const expected = await metadata();
  const assertSame = async () => {
    assert.equal((await lead(6100)).id, entry.id);
    assert.deepEqual(await metadata(), expected);
  };
  await change(6100, 101, true, 'Nome fictício atualizado');
  await assertSame();
  await db.query(
    "UPDATE master_leads.commercial_leads SET last_observed_at=now()-interval '6 minutes' WHERE id=$1",
    [entry.id],
  );
  await sync();
  await assertSame();
  await change(6100, 900, true, 'DADO PRIVADO NO INTERVALO');
  await assertSame();
  // An unverified mutable change must not contaminate the restored snapshot.
  await db.query(
    "UPDATE master_leads.commercial_leads SET segment='CORPORATIVO',services=ARRAY['OUTRO'],event_date='2028-01-01' WHERE id=$1",
    [entry.id],
  );
  await change(6100, 102, true, 'Retorno fictício');
  await assertSame();
  await change(6100, 102, false, 'DADO PRIVADO ENCERRADO');
  await change(6100, 102, true, 'Reabertura fictícia');
  await assertSame();
  assert.equal(await seller('seller', entry.id), true);
  assert.equal(await seller('second', entry.id), false);
  const {
    rows: [number],
  } = await db.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM master_leads.commercial_leads WHERE connection_id=$1 AND external_contact_id='6100'",
    [connectionId],
  );
  assert.equal(number.count, 1);
  assert.ok(!JSON.stringify(await history(entry.id)).includes('DADO PRIVADO'));
});

void test('ambiguidade de identidade bloqueia as filas sem atribuir, mesclar ou criar outra demanda', async () => {
  const db = await database();
  const first = await change(6101, 102, true, 'Primeira demanda fictícia');
  assert.equal(await seller('seller', first.id), true);
  const before = await history(first.id);
  await db.query(
    `INSERT INTO master_leads.commercial_leads(connection_id,company_id,demand_key,external_contact_id,display_name,captured_at)
     VALUES($1,'210917','segundo-ciclo-ficticio','6101','Outra oportunidade fictícia',now())`,
    [connectionId],
  );
  contacts.set(6101, {
    responsible: 103,
    open: true,
    name: 'Não selecionar automaticamente',
  });
  await sync();
  assert.equal(await seller('seller', first.id), false);
  assert.equal(await seller('second', first.id), false);
  const { rows } = await db.query<{
    id: string;
    responsibility: string;
    information_status: string;
  }>(
    "SELECT id,responsibility,information_status FROM master_leads.commercial_leads WHERE connection_id=$1 AND external_contact_id='6101'",
    [connectionId],
  );
  assert.equal(rows.length, 2);
  assert.equal(
    rows.find((row) => row.id === first.id)?.responsibility,
    'VENDEDOR',
  );
  assert.equal(
    rows.find((row) => row.id === first.id)?.information_status,
    'DESATUALIZADA',
  );
  assert.deepEqual((await history(first.id)).events, before.events);
});

void test('checkpoint de execução é persistido antes de iniciar a próxima consulta pontual', async () => {
  const db = await database();
  let queries = 0;
  let checked = false;
  hook = async (tool) => {
    if (tool !== 'get_subscriber' || ++queries !== 2) return;
    const {
      rows: [run],
    } = await db.query<{ known_after: string | null; status: string }>(
      "SELECT known_after,status FROM master_internal.commercial_sync_runs WHERE connection_id=$1 AND status='EXECUTANDO'",
      [connectionId],
    );
    checked = !!run?.known_after;
  };
  try {
    await sync({ knownBatch: 2, discoveryPages: 1 });
  } finally {
    hook = undefined;
  }
  assert.equal(queries >= 2, true);
  assert.equal(checked, true);
});

void test('adaptador simulado limita individualmente uma resposta que não chega', async () => {
  const unavailableSource = new SimulatedCommercialSource({
    companyId: 210917,
    access: 'read',
    invoke: () => new Promise(() => {}),
  });
  assert.equal(await unavailableSource.detail(6100, 5), null);
  assert.equal(await unavailableSource.search(1, 101, 5), null);
});

void test('fencing rejeita observação sem reserva, auditoria não contém dados privados e sessão revogada impede administração', async () => {
  const db = await database();
  assert.equal(
    await recordSimulatedOwnerObservation({
      id: randomUUID(),
      runId: randomUUID(),
      connectionId,
      companyId: '210917',
      contactId: '99999',
      observedAt: new Date(),
      externalResponsibleId: '101',
      caseStatus: 'ABERTO',
      displayName: 'DADO PRIVADO',
      confirmedOutside: false,
    }),
    'NAO_ELEGIVEL',
  );
  assert.equal(await lead(99999), undefined);
  const runs = await db.query(
    'SELECT * FROM master_internal.commercial_sync_runs',
  );
  assert.ok(!JSON.stringify(runs).includes('DADO PRIVADO'));
  const view = await readTechnicalView(
    people.owner,
    'sincronizacao',
    new URLSearchParams(),
    tokens.owner,
  );
  assert.equal(view.tab, 'sincronizacao');
  assert.ok(view.simulation);
  await asUser(people.supervisor, async (tx) => {
    await tx.query("SELECT set_config('app.session_token_hash',$1,true)", [
      digest(tokens.supervisor),
    ]);
    assert.deepEqual(
      (
        await tx.query(
          'SELECT * FROM master_internal.commercial_sync_summary()',
        )
      ).rows,
      [],
    );
  });
  await db.query('DELETE FROM sessions WHERE token_hash=$1', [
    digest(tokens.owner),
  ]);
  await assert.rejects(
    manageSimulatedMapping(actor('owner'), source, {
      operation: 'SUSPENDER',
      mappingId: mappings.seller,
    }),
    { status: 403 },
  );
});
