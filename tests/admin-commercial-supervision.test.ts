import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import type { Profile } from '../lib/domain';
import { authenticate } from '../lib/server/auth';
import { asUser, closeDatabase, database } from '../lib/server/db';
import { hashPassword, digest } from '../lib/server/security';
import { getSpecialCapabilities } from '../lib/server/special-access';
import {
  changeLeadClassification,
  readLeadDetail,
  readLeadHistoryDetail,
} from '../lib/server/commercial-leads';
import { seedCommercialLeadFixtures } from './fixtures/commercial-leads';

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: '',
  DATABASE_PROVIDER: '',
  NETLIFY: '',
  PGLITE_PATH: ':memory:',
  SMTP_HOST: '',
});
after(closeDatabase);

void test('migration 030 mantém vínculos e histórico de Georgiana e deriva supervisão de sessão ADMIN', async () => {
  const db = await database();
  const migrations = (await readdir('db/migrations'))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const upgrade = '030_admin_commercial_supervision.sql';
  for (const file of migrations.filter((name) => name < upgrade))
    await db.transaction(async (tx) =>
      tx.exec(await readFile('db/migrations/' + file, 'utf8')),
    );
  const password = 'Conta-Ficticia-Fase-20-5!';
  const hash = await hashPassword(password);
  const people = {} as Record<
    'owner' | 'supervisor' | 'admin' | 'seller' | 'secondSeller',
    Profile
  >;
  for (const name of [
    'owner',
    'supervisor',
    'admin',
    'seller',
    'secondSeller',
  ] as const) {
    const role =
      name === 'seller' || name === 'secondSeller' ? 'VENDEDOR' : 'ADMIN';
    const {
      rows: [profile],
    } = await db.query<Profile>(
      "INSERT INTO profiles(name,email,password_hash,role,commercial_area) VALUES($1,$2,$3,$4,CASE WHEN $4='VENDEDOR' THEN 'CASAMENTO' END) RETURNING id,name,email,role,active,status,commercial_area,phone",
      [name, name.toLowerCase() + '@fase-20-5.example', hash, role],
    );
    people[name] = profile;
  }
  const { owner, supervisor, admin, seller, secondSeller } = people;
  await db.query(
    "INSERT INTO master_internal.special_access(profile_id,access_kind) VALUES($1,'TECHNICAL_OWNER'),($2,'LEAD_SUPERVISOR')",
    [owner.id, supervisor.id],
  );
  const sessions = new Map<string, string>();
  for (const p of Object.values(people))
    sessions.set(p.id, (await authenticate({ email: p.email, password })).raw);
  const token = (p: Profile) => sessions.get(p.id)!;
  const fixtures = await seedCommercialLeadFixtures(
    db,
    {
      owner: owner.id,
      supervisor: supervisor.id,
      admin: admin.id,
      seller: seller.id,
      secondSeller: secondSeller.id,
    },
    new Date(),
    true,
  );
  const read = (p: Profile, id = fixtures.pending) =>
    readLeadDetail(p, id, new URLSearchParams(), token(p));
  assert.equal((await read(supervisor)).lead.id, fixtures.pending);
  await assert.rejects(read(admin), { status: 403 });
  const {
    rows: [georgianaMapping],
  } = await db.query<{ id: string }>(
    'UPDATE master_internal.integration_user_mappings SET exclusive_confirmed_at=linked_at,exclusive_confirmed_by=$2 WHERE connection_id=$1 AND profile_id=$3 RETURNING id',
    [fixtures.connection, owner.id, supervisor.id],
  );
  await db.query(
    "UPDATE master_internal.integration_connections SET responsibility_scope_mode='SIMULACAO' WHERE id=$1",
    [fixtures.connection],
  );
  await db.query(
    'UPDATE master_leads.commercial_leads SET last_observed_at=clock_timestamp() WHERE id=$1',
    [fixtures.pending],
  );
  await db.query(
    'UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=last_observed_at, commercial_scope_mapping_id=$2 WHERE id=$1',
    [fixtures.pending, georgianaMapping.id],
  );
  const {
    rows: [secondMapping],
  } = await db.query<{ id: string }>(
    "INSERT INTO master_internal.integration_user_mappings(connection_id,external_responsible_id,profile_id,linked_by,exclusive_confirmed_at,exclusive_confirmed_by) VALUES($1,'70104',$2,$3,now(),$3) RETURNING id",
    [fixtures.connection, admin.id, owner.id],
  );
  const {
    rows: [previouslyDenied],
  } = await db.query<{ id: string }>(
    "INSERT INTO master_leads.commercial_leads(connection_id,company_id,demand_key,external_contact_id,display_name,case_status,responsibility,responsible_user_id,information_status,last_observed_at) VALUES($1,'210917','fixture-novo-admin','50004','Demanda fictícia','ABERTO','SUPERVISAO',$2,'CONFIRMADA',clock_timestamp()) RETURNING id",
    [fixtures.connection, admin.id],
  );
  await db.query(
    'UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=last_observed_at,commercial_scope_mapping_id=$2 WHERE id=$1',
    [previouslyDenied.id, secondMapping.id],
  );
  await assert.rejects(read(supervisor, previouslyDenied.id), { status: 404 });
  const snapshot = async () => ({
    mappings: (
      await db.query(
        'SELECT to_jsonb(m) AS row FROM master_internal.integration_user_mappings m ORDER BY id',
      )
    ).rows,
    events: (
      await db.query(
        'SELECT to_jsonb(e) AS row FROM master_leads.lead_events e ORDER BY id',
      )
    ).rows,
    history: (
      await db.query(
        'SELECT to_jsonb(h) AS row FROM master_leads.verified_commercial_history h ORDER BY id',
      )
    ).rows,
    grants: (
      await db.query(
        'SELECT to_jsonb(a) AS row FROM master_internal.special_access a ORDER BY profile_id',
      )
    ).rows,
    validLead: (
      await db.query(
        'SELECT to_jsonb(l) AS row FROM master_leads.commercial_leads l WHERE id=$1',
        [fixtures.pending],
      )
    ).rows,
  });
  const before = await snapshot();
  await db.transaction(async (tx) =>
    tx.exec(await readFile('db/migrations/' + upgrade, 'utf8')),
  );
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(
    await getSpecialCapabilities(admin, token(admin)),
    await getSpecialCapabilities(supervisor, token(supervisor)),
  );
  assert.equal((await read(admin)).lead.id, fixtures.pending);
  assert.deepEqual(
    (
      await readLeadHistoryDetail(
        admin,
        fixtures.pending,
        new URLSearchParams(),
        token(admin),
      )
    ).events,
    (
      await readLeadHistoryDetail(
        supervisor,
        fixtures.pending,
        new URLSearchParams(),
        token(supervisor),
      )
    ).events,
  );
  await assert.rejects(read(admin, previouslyDenied.id), { status: 404 });
  await db.query(
    "UPDATE master_leads.commercial_leads SET last_observed_at=clock_timestamp(),information_status='CONFIRMADA' WHERE id=$1",
    [previouslyDenied.id],
  );
  await db.query(
    'UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=last_observed_at,commercial_scope_mapping_id=$2 WHERE id=$1',
    [previouslyDenied.id, secondMapping.id],
  );
  const own = await read(admin, previouslyDenied.id);
  assert.ok(own.lead.action);
  await assert.rejects(
    changeLeadClassification(
      supervisor,
      previouslyDenied.id,
      'assumir',
      { version: own.lead.classification_version, requestId: randomUUID() },
      token(supervisor),
    ),
    { status: 409 },
  );
  await changeLeadClassification(
    admin,
    previouslyDenied.id,
    'assumir',
    { version: own.lead.classification_version, requestId: randomUUID() },
    token(admin),
  );
  assert.equal(
    (await read(admin, previouslyDenied.id)).lead.state,
    'ATENDIMENTO_PROPRIO',
  );
  for (const p of [seller, secondSeller])
    await assert.rejects(read(p), { status: 403 });
  await assert.rejects(
    asUser(admin, (tx) =>
      tx.query('UPDATE master_internal.special_access SET revoked_at=now()'),
    ),
    { code: '42501' },
  );
  await assert.rejects(
    readLeadDetail(
      owner,
      fixtures.pending,
      new URLSearchParams(),
      token(admin),
    ),
    { status: 403 },
  );
  const old = token(admin);
  await db.query(
    "UPDATE profiles SET active=false,status='DESATIVADO' WHERE id=$1",
    [admin.id],
  );
  await db.query("UPDATE profiles SET active=true,status='ATIVO' WHERE id=$1", [
    admin.id,
  ]);
  assert.deepEqual(await getSpecialCapabilities(admin, old), []);
  const next = (await authenticate({ email: admin.email, password })).raw;
  assert.deepEqual(await getSpecialCapabilities(admin, next), [
    'leads:read',
    'leads:self-service',
  ]);
  await assert.rejects(
    readLeadDetail(admin, previouslyDenied.id, new URLSearchParams(), next),
    { status: 404 },
  );
  assert.equal((await read(supervisor)).lead.id, fixtures.pending);
  await asUser(admin, async (tx) => {
    await tx.query("SELECT set_config('app.session_token_hash',$1,true)", [
      digest(next),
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
});
