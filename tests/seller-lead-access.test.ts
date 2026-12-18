import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { Profile } from '../lib/domain';
import { authenticate } from '../lib/server/auth';
import { asUser, closeDatabase, database } from '../lib/server/db';
import { digest, hashPassword } from '../lib/server/security';

Object.assign(process.env, {
  NODE_ENV: 'test',
  PGLITE_PATH: ':memory:',
  DATABASE_URL: '',
  DATABASE_PROVIDER: '',
  NETLIFY: '',
});

const password = 'Conta-Ficticia-05!';
const people: Record<string, Profile> = {};
const sessions = new Map<string, string>();
let connection: string;
let ownLead: string;
let otherLead: string;

before(async () => {
  const db = await database();

  for (const file of (await readdir('db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    await db.transaction(async (tx) =>
      tx.exec(await readFile('db/migrations/' + file, 'utf8')),
    );
  }

  const hash = await hashPassword(password);

  for (const [name, role] of [
    ['owner', 'ADMIN'],
    ['seller', 'VENDEDOR'],
    ['secondSeller', 'VENDEDOR'],
  ] as const) {
    const { rows: [profile] } = await db.query<Profile>(
      `INSERT INTO profiles(
        name,email,password_hash,role,phone,commercial_area
      ) VALUES(
        $1,$2,$3,$4,'11999999999',
        CASE WHEN $4='VENDEDOR' THEN 'CASAMENTO' END
      )
      RETURNING id,name,email,role,active,status,phone,commercial_area`,
      [name, name.toLowerCase() + '@seller-test.example', hash, role],
    );

    people[name] = profile;

    const session = await authenticate({
      email: profile.email,
      password,
    });

    sessions.set(profile.id, session.raw);
  }

  const { rows: [source] } = await db.query<{ id: string }>(
    `INSERT INTO master_internal.integration_connections(
      provider,company_id,connection_status,enabled,
      source_approved_at,source_approved_by
    ) VALUES(
      'BOTCONVERSA','210917','OPERACIONAL',true,now(),$1
    ) RETURNING id`,
    [people.owner.id],
  );

  connection = source.id;

  for (const name of ['seller', 'secondSeller']) {
    await db.query(
      `INSERT INTO master_internal.integration_user_mappings(
        connection_id,external_responsible_id,profile_id,linked_by
      ) VALUES($1,$2,$3,$4)`,
      [connection, name, people[name].id, people.owner.id],
    );
  }

  async function createLead(name: string) {
    const { rows: [lead] } = await db.query<{ id: string }>(
      `INSERT INTO master_leads.commercial_leads(
        connection_id,company_id,demand_key,
        external_contact_id,display_name,
        case_status,responsibility,responsible_user_id,
        information_status,last_observed_at,
        commercial_scope_confirmed_at
      ) VALUES(
        $1,'210917',$2,$2,$2,
        'ABERTO','VENDEDOR',$3,
        'CONFIRMADA',now(),now()
      ) RETURNING id`,
      [connection, name, people[name].id],
    );
    return lead.id;
  }

  ownLead = await createLead('seller');
  otherLead = await createLead('secondSeller');
});

after(closeDatabase);

async function readOwn(
  name: string,
  token = sessions.get(people[name].id) ?? '',
) {
  return asUser(people[name], async (tx) => {
    await tx.query(
      "SELECT set_config('app.session_token_hash',$1,true)",
      [token ? digest(token) : ''],
    );

    const result = await tx.query<{ id: string }>(
      'SELECT * FROM master_leads.read_own_commercial_leads()',
    );

    return result.rows;
  });
}

void test('seller reads only own confirmed commercial leads', async () => {
  const rows = await readOwn('seller');
  assert.deepEqual(rows.map((row) => row.id), [ownLead]);

  assert.deepEqual(
    (await readOwn('secondSeller')).map((row) => row.id),
    [otherLead],
  );

  assert.deepEqual(Object.keys(rows[0]).sort(), [
    'captured_at',
    'display_name',
    'event_date',
    'id',
    'last_observed_at',
    'segment',
    'services',
  ]);
});

void test('invalid or foreign sessions cannot read leads', async () => {
  assert.deepEqual(await readOwn('seller', ''), []);
  assert.deepEqual(await readOwn('seller', 'invalid-token'), []);
  assert.deepEqual(
    await readOwn('seller', sessions.get(people.secondSeller.id)),
    [],
  );
  assert.deepEqual(await readOwn('owner'), []);
});

void test('disabled integration hides leads', async () => {
  const db = await database();

  await db.query(
    'UPDATE master_internal.integration_connections SET enabled=false WHERE id=$1',
    [connection],
  );

  try {
    assert.deepEqual(await readOwn('seller'), []);
  } finally {
    await db.query(
      'UPDATE master_internal.integration_connections SET enabled=true WHERE id=$1',
      [connection],
    );
  }
});

void test('unconfirmed commercial scope hides leads', async () => {
  const db = await database();

  await db.query(
    'UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=NULL WHERE id=$1',
    [ownLead],
  );

  try {
    assert.deepEqual(await readOwn('seller'), []);
  } finally {
    await db.query(
      'UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=last_observed_at WHERE id=$1',
      [ownLead],
    );
  }
});

async function confirmFixtureScope(id: string) {
  const db = await database();

  await db.query(
    `UPDATE master_leads.commercial_leads
     SET commercial_scope_confirmed_at=last_observed_at
     WHERE id=$1`,
    [id],
  );
}

async function restoreOwnLead() {
  const db = await database();

  await db.transaction(async (tx) => {
    await tx.query(
      `UPDATE master_leads.commercial_leads
       SET case_status='ABERTO',
           responsibility='VENDEDOR',
           responsible_user_id=$1,
           information_status='CONFIRMADA',
           last_observed_at=now()
       WHERE id=$2`,
      [people.seller.id, ownLead],
    );

    await tx.query(
      `UPDATE master_leads.commercial_leads
       SET commercial_scope_confirmed_at=last_observed_at
       WHERE id=$1`,
      [ownLead],
    );
  });
}

void test('stale observations hide leads', async () => {
  const db = await database();

  try {
    await db.query(
      `UPDATE master_leads.commercial_leads
       SET last_observed_at=now()-interval '10 minutes'
       WHERE id=$1`,
      [ownLead],
    );

    await confirmFixtureScope(ownLead);

    assert.deepEqual(await readOwn('seller'), []);
  } finally {
    await restoreOwnLead();
  }
});

void test('closed leads are hidden', async () => {
  const db = await database();

  try {
    await db.query(
      "UPDATE master_leads.commercial_leads SET case_status='ENCERRADO' WHERE id=$1",
      [ownLead],
    );

    assert.deepEqual(await readOwn('seller'), []);

    await db.query(
      "UPDATE master_leads.commercial_leads SET case_status='ABERTO' WHERE id=$1",
      [ownLead],
    );

    assert.deepEqual(await readOwn('seller'), []);
  } finally {
    await restoreOwnLead();
  }
});

void test('reassignment requires new commercial confirmation', async () => {
  const db = await database();

  try {
    await db.query(
      `UPDATE master_leads.commercial_leads
       SET responsible_user_id=$1,
           commercial_scope_confirmed_at=last_observed_at
       WHERE id=$2`,
      [people.secondSeller.id, ownLead],
    );

    assert.deepEqual(await readOwn('seller'), []);

    assert.deepEqual(
      (await readOwn('secondSeller')).map((row) => row.id),
      [otherLead],
    );

    await confirmFixtureScope(ownLead);

    const rows = await readOwn('secondSeller');

    assert.equal(rows.length, 2);
    assert.ok(rows.some((row) => row.id === ownLead));
    assert.ok(rows.some((row) => row.id === otherLead));
    assert.deepEqual(await readOwn('seller'), []);
  } finally {
    await restoreOwnLead();
  }
});

void test('transfer outside commercial scope hides lead', async () => {
  const db = await database();

  try {
    await db.query(
      `UPDATE master_leads.commercial_leads
       SET responsibility='OUTRO_SETOR',
           responsible_user_id=NULL
       WHERE id=$1`,
      [ownLead],
    );

    await confirmFixtureScope(ownLead);

    assert.deepEqual(await readOwn('seller'), []);

    assert.ok(
      !(await readOwn('secondSeller')).some(
        (row) => row.id === ownLead,
      ),
    );
  } finally {
    await restoreOwnLead();
  }
});

void test('new observation invalidates previous commercial confirmation', async () => {
  const db = await database();

  try {
    await db.query(
      `UPDATE master_leads.commercial_leads
       SET last_observed_at=now()-interval '1 second'
       WHERE id=$1`,
      [ownLead],
    );

    assert.deepEqual(await readOwn('seller'), []);

    await confirmFixtureScope(ownLead);

    assert.deepEqual(
      (await readOwn('seller')).map((row) => row.id),
      [ownLead],
    );
  } finally {
    await restoreOwnLead();
  }
});

void test('unreliable information invalidates commercial confirmation', async () => {
  const db = await database();

  try {
    await db.query(
      `UPDATE master_leads.commercial_leads
       SET information_status='DESATUALIZADA'
       WHERE id=$1`,
      [ownLead],
    );

    await confirmFixtureScope(ownLead);

    assert.deepEqual(await readOwn('seller'), []);

    await db.query(
      `UPDATE master_leads.commercial_leads
       SET information_status='CONFIRMADA'
       WHERE id=$1`,
      [ownLead],
    );

    assert.deepEqual(await readOwn('seller'), []);
  } finally {
    await restoreOwnLead();
  }
});

void test('ended mapping removes seller access', async () => {
  const db = await database();

  await db.query(
    `UPDATE master_internal.integration_user_mappings
     SET ended_at=now()
     WHERE connection_id=$1 AND profile_id=$2`,
    [connection, people.seller.id],
  );

  try {
    assert.deepEqual(await readOwn('seller'), []);
  } finally {
    await db.query(
      `UPDATE master_internal.integration_user_mappings
       SET ended_at=NULL
       WHERE connection_id=$1 AND profile_id=$2`,
      [connection, people.seller.id],
    );
  }
});

void test('revoked session removes seller access', async () => {
  const db = await database();
  const token = sessions.get(people.seller.id)!;

  await db.query(
    'DELETE FROM public.sessions WHERE user_id=$1 AND token_hash=$2',
    [people.seller.id, digest(token)],
  );

  assert.deepEqual(await readOwn('seller', token), []);

  const session = await authenticate({
    email: people.seller.email,
    password,
  });

  sessions.set(people.seller.id, session.raw);
  assert.deepEqual(
    (await readOwn('seller')).map((row) => row.id),
    [ownLead],
  );
});

void test('seller service returns only own leads', async () => {
  const { readSellerLeads } = await import('../lib/server/seller-leads');

  const result = await readSellerLeads(
    people.seller,
    sessions.get(people.seller.id),
  );

  assert.equal(result.total, 1);
  assert.deepEqual(
    result.leads.map((lead) => lead.id),
    [ownLead],
  );
});

void test('seller service rejects foreign sessions', async () => {
  const { readSellerLeads } = await import('../lib/server/seller-leads');

  await assert.rejects(
    readSellerLeads(
      people.seller,
      sessions.get(people.secondSeller.id),
    ),
    { status: 401 },
  );
});

void test('seller service rejects invalid sessions', async () => {
  const { readSellerLeads } = await import('../lib/server/seller-leads');

  await assert.rejects(
    readSellerLeads(people.seller, 'invalid-token'),
    { status: 401 },
  );
});

void test('seller service rejects administrative accounts', async () => {
  const { readSellerLeads } = await import('../lib/server/seller-leads');

  await assert.rejects(
    readSellerLeads(
      people.owner,
      sessions.get(people.owner.id),
    ),
    { status: 403 },
  );
});

void test('seller service rejects forged user identity', async () => {
  const { readSellerLeads } = await import('../lib/server/seller-leads');

  await assert.rejects(
    readSellerLeads(
      { ...people.seller, id: people.secondSeller.id },
      sessions.get(people.seller.id),
    ),
    { status: 401 },
  );
});