import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { database, asUser, closeDatabase } from '../lib/server/db';
import {
  saveAppointment,
  listAppointments,
  getAppointment,
} from '../lib/server/appointments';
import { saveMember, listTeam, revokeSessions } from '../lib/server/team';
import {
  authenticate,
  sessionUser,
  rateLimit,
  resetPassword,
} from '../lib/server/auth';
import {
  hashPassword,
  verifyPassword,
  token,
  digest,
  requireOrigin,
  encrypt,
  decrypt,
} from '../lib/server/security';
import {
  createInvitation,
  changeInvitation,
  listInvitations,
  activateInvitation,
  validateInvitation,
} from '../lib/server/invitations';
import {
  appointmentSchema,
  csvCell,
  dateKey,
  type Profile,
  type Appointment,
} from '../lib/domain';
Object.assign(process.env, {
  NODE_ENV: 'test',
  PGLITE_PATH: ':memory:',
  DEMO_MODE: 'true',
  APP_URL: 'http://127.0.0.1:3100',
});
delete process.env.DATABASE_URL;
delete process.env.DATABASE_PROVIDER;
delete process.env.NETLIFY;
let admin: Profile,
  seller: Profile,
  other: Profile,
  base: Record<string, unknown>,
  created: Appointment;
after(closeDatabase);
before(async () => {
  const db = await database();
  for (const name of (await readdir('db/migrations'))
    .filter((n) => n.endsWith('.sql'))
    .sort())
    await db.exec(await readFile('db/migrations/' + name, 'utf8'));
  const hash = await hashPassword('TesteSeguro!2026');
  const people = [];
  for (const [name, role] of [
    ['Admin', 'ADMIN'],
    ['Vendedor A', 'VENDEDOR'],
    ['Vendedor B', 'VENDEDOR'],
  ]) {
    people.push(
      (
        await db.query<Profile>(
          "INSERT INTO profiles(name,email,password_hash,role,commercial_area,phone,demo) VALUES($1,$2,$3,$4,'CASAMENTO','11999999999',true) RETURNING id,name,email,role,active,demo,phone,commercial_area,status",
          [
            name,
            name.toLowerCase().replaceAll(' ', '') + '@test.local',
            hash,
            role,
          ],
        )
      ).rows[0],
    );
  }
  [admin, seller, other] = people;
  base = {
    client: 'Cliente QA',
    category: 'Casamento',
    type: 'Visita',
    owner_id: seller.id,
    starts_at: '2026-10-15T14:00:00-03:00',
    ends_at: '2026-10-15T15:00:00-03:00',
    reminder_minutes: [30],
  };
});
void test('password hashes have salt and constant-time verification', async () => {
  const a = await hashPassword('UmaSenha!2026');
  const b = await hashPassword('UmaSenha!2026');
  assert.notEqual(a, b);
  assert(await verifyPassword('UmaSenha!2026', a));
  assert.equal(await verifyPassword('OutraSenha', a), false);
});
void test('seller creates own appointment and data persist across queries', async () => {
  created = await saveAppointment(seller, base);
  assert.equal(created.owner_id, seller.id);
  assert.equal(
    (await getAppointment(seller, created.id)).appointment.client,
    'Cliente QA',
  );
});
void test('other seller cannot list, read or update appointment by guessed UUID', async () => {
  assert.equal(
    (await listAppointments(other, new URLSearchParams())).length,
    0,
  );
  await assert.rejects(getAppointment(other, created.id), { status: 404 });
  await assert.rejects(
    saveAppointment(other, { ...base, version: 1 }, created.id),
    { status: 404 },
  );
});
void test('database RLS rejects cross-user insert without relying on frontend or service', async () => {
  await assert.rejects(
    asUser(other, (tx) =>
      tx.query(
        'INSERT INTO appointments(client,category,type,starts_at,ends_at,owner_id) VALUES($1,$2,$3,$4,$5,$6)',
        [
          'Bypass',
          'Casamento',
          'Visita',
          base.starts_at,
          base.ends_at,
          seller.id,
        ],
      ),
    ),
    /row-level security/,
  );
});
void test('database RLS hides other users rows, profile details and history', async () => {
  await asUser(other, async (tx) => {
    assert.equal(
      (await tx.query('SELECT id FROM appointments')).rows.length,
      0,
    );
    assert.equal(
      (await tx.query('SELECT id FROM appointment_history')).rows.length,
      0,
    );
    assert.equal((await tx.query('SELECT id FROM profiles')).rows.length, 1);
    await assert.rejects(
      tx.query('SELECT password_hash FROM profiles'),
      /permission denied/,
    );
  });
});
void test('seller cannot assign appointment to another seller', async () => {
  await assert.rejects(
    saveAppointment(seller, { ...base, owner_id: other.id }),
    { status: 403 },
  );
});
void test('admin can see all and assign appointments', async () => {
  const a = await saveAppointment(admin, { ...base, owner_id: other.id });
  assert.equal(a.owner_id, other.id);
  assert.equal(
    (await listAppointments(admin, new URLSearchParams())).length,
    2,
  );
});
void test('non-realized and cancelled require reason in server validation', async () => {
  for (const status of ['NAO_REALIZADA', 'CANCELADA']) {
    await assert.rejects(
      saveAppointment(
        seller,
        { ...base, status, reason: '  ', version: 1 },
        created.id,
      ),
      /Informe o motivo/,
    );
  }
});
void test('database constraint independently enforces mandatory reason', async () => {
  await assert.rejects(
    asUser(seller, (tx) =>
      tx.query(
        "UPDATE appointments SET status='NAO_REALIZADA',reason='' WHERE id=$1",
        [created.id],
      ),
    ),
    /required_reason/,
  );
});
void test('database constraint independently rejects inverted time range', async () => {
  await assert.rejects(
    asUser(seller, (tx) =>
      tx.query('UPDATE appointments SET ends_at=starts_at WHERE id=$1', [
        created.id,
      ]),
    ),
    /valid_time/,
  );
});
void test('overlapping appointments rejected for seller including override attempt', async () => {
  await assert.rejects(
    saveAppointment(seller, {
      ...base,
      starts_at: '2026-10-15T14:30:00-03:00',
      ends_at: '2026-10-15T15:30:00-03:00',
      override_conflict: true,
    }),
    { status: 409 },
  );
});
void test('admin conflict requires explicit override and succeeds with it', async () => {
  await assert.rejects(saveAppointment(admin, base), { status: 409 });
  const a = await saveAppointment(admin, { ...base, override_conflict: true });
  assert(a.id);
});
void test('adjacent appointments do not conflict', async () => {
  const a = await saveAppointment(seller, {
    ...base,
    starts_at: '2026-10-15T15:00:00-03:00',
    ends_at: '2026-10-15T16:00:00-03:00',
  });
  assert(a.id);
});
void test('concurrent bookings allow only one request in same free slot', async () => {
  const input = {
    ...base,
    starts_at: '2026-10-17T14:00:00-03:00',
    ends_at: '2026-10-17T15:00:00-03:00',
  };
  const results = await Promise.allSettled([
    saveAppointment(seller, input),
    saveAppointment(seller, input),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});
void test('status change records actor, reason and changes in history', async () => {
  created = await saveAppointment(
    seller,
    {
      status: 'NAO_REALIZADA',
      reason: 'Cliente não compareceu.',
      version: created.version,
    },
    created.id,
    true,
  );
  const details = await getAppointment(seller, created.id);
  assert.equal(details.appointment.reason, 'Cliente não compareceu.');
  assert.equal(details.history[0].actor_name, seller.name);
  assert.equal(details.history[0].changes.status.after, 'NAO_REALIZADA');
});
void test('optimistic locking rejects stale updates', async () => {
  await assert.rejects(
    saveAppointment(seller, { ...base, version: 1 }, created.id),
    { status: 409 },
  );
});
void test('seller cannot reassign its own row through direct SQL', async () => {
  await assert.rejects(
    asUser(seller, (tx) =>
      tx.query('UPDATE appointments SET owner_id=$1 WHERE id=$2', [
        other.id,
        created.id,
      ]),
    ),
    /row-level security/,
  );
});
void test('admin reassign removes old seller visibility and grants new owner access', async () => {
  created = await saveAppointment(
    admin,
    {
      ...base,
      status: 'NAO_REALIZADA',
      reason: 'Reatribuição QA',
      owner_id: other.id,
      version: created.version,
    },
    created.id,
  );
  await assert.rejects(getAppointment(seller, created.id), { status: 404 });
  assert.equal(
    (await getAppointment(other, created.id)).appointment.owner_id,
    other.id,
  );
});
void test('query filters respect RLS even when owner filter is forged', async () => {
  assert.equal(
    (await listAppointments(seller, new URLSearchParams({ owner: other.id })))
      .length,
    0,
  );
});
void test('seller cannot administer users or read sessions/tokens from database role', async () => {
  await assert.rejects(saveMember(seller, {}), { status: 403 });
  await assert.rejects(
    asUser(seller, (tx) => tx.query('SELECT * FROM sessions')),
    /permission denied/,
  );
  await assert.rejects(
    asUser(seller, (tx) => tx.query('SELECT * FROM google_connections')),
    /permission denied/,
  );
});
void test('cross-origin mutation blocked before processing', () => {
  assert.throws(
    () =>
      requireOrigin(
        new Request('http://127.0.0.1:3100/api/appointments', {
          headers: { origin: 'https://evil.example' },
        }),
      ),
    { status: 403 },
  );
  assert.doesNotThrow(() =>
    requireOrigin(
      new Request('http://127.0.0.1:3100/api/appointments', {
        headers: { origin: 'http://127.0.0.1:3100' },
      }),
    ),
  );
});
void test('session token is hashed, expiry and inactive user invalidate session', async () => {
  const db = await database();
  const raw = token();
  await db.query(
    "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
    [digest(raw), seller.id],
  );
  assert.equal((await sessionUser(raw))?.id, seller.id);
  await db.query(
    "UPDATE profiles SET active=false,status='DESATIVADO' WHERE id=$1",
    [seller.id],
  );
  assert.equal(await sessionUser(raw), null);
  await db.query("UPDATE profiles SET active=true,status='ATIVO' WHERE id=$1", [
    seller.id,
  ]);
  await db.query(
    "UPDATE sessions SET expires_at=now()-interval '1 minute' WHERE token_hash=$1",
    [digest(raw)],
  );
  assert.equal(await sessionUser(raw), null);
});
void test('rate limiting persists in the database', async () => {
  await rateLimit('test-rate', 2);
  await rateLimit('test-rate', 2);
  await assert.rejects(rateLimit('test-rate', 2), { status: 429 });
});
void test('password reset tokens are single use and revoke existing sessions', async () => {
  const db = await database(),
    raw = token(),
    session = token();
  await db.query(
    "INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
    [digest(raw), other.id],
  );
  await db.query(
    "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
    [digest(session), other.id],
  );
  await resetPassword({ token: raw, password: 'SenhaNovaForte!2026' });
  assert.equal(await sessionUser(session), null);
  await assert.rejects(
    resetPassword({ token: raw, password: 'SenhaNovaForte!2026' }),
    { status: 400 },
  );
});
void test('untrusted meeting links rejected and CSV formulas escaped', () => {
  assert.equal(
    appointmentSchema.safeParse({ ...base, link: 'javascript:alert(1)' })
      .success,
    false,
  );
  assert.equal(csvCell('=SUM(A1:A2)'), `"'=SUM(A1:A2)"`);
});
void test('Google tokens encrypted with authenticated encryption', () => {
  process.env.TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
  const input = { refresh_token: 'test-only-token' };
  const value = encrypt(input);
  assert(!value.includes(input.refresh_token));
  assert.deepEqual(decrypt(value), input);
  assert.throws(() => decrypt(value.slice(0, -5) + 'AAAAA'));
});
void test('general category is persisted and cancellable with an auditable reason', async () => {
  const row = await saveAppointment(admin, {
    ...base,
    category: 'Geral',
    owner_id: admin.id,
    starts_at: '2026-11-01T09:00:00-03:00',
    ends_at: '2026-11-01T10:00:00-03:00',
  });
  const cancelled = await saveAppointment(
    admin,
    {
      status: 'CANCELADA',
      reason: 'Cliente alterou a data.',
      version: row.version,
    },
    row.id,
    true,
  );
  assert.equal(cancelled.status, 'CANCELADA');
  assert.equal((await getAppointment(admin, row.id)).history.length, 2);
});
void test('appointment filters validate values and combine period, area, owner and search', async () => {
  await assert.rejects(
    listAppointments(admin, new URLSearchParams({ status: 'FORJADO' })),
  );
  await assert.rejects(
    listAppointments(
      admin,
      new URLSearchParams({ from: '2026-10-16', to: '2026-10-16' }),
    ),
    { status: 400 },
  );
  const filtered = await listAppointments(
    admin,
    new URLSearchParams({
      from: '2026-10-15',
      to: '2026-10-16',
      category: 'Casamento',
      owner: seller.id,
      q: 'Cliente QA',
    }),
  );
  assert(filtered.length >= 1);
  assert(
    filtered.every(
      (a) =>
        a.owner_id === seller.id &&
        a.category === 'Casamento' &&
        dateKey(a.starts_at) === '2026-10-15',
    ),
  );
});
void test('new assignments must match the commercial area of the selected seller', async () => {
  const db = await database();
  const hash = await hashPassword('AreaSegura!2026');
  const areaSeller = (
    await db.query<Profile>(
      "INSERT INTO profiles(name,phone,email,password_hash,role,commercial_area,demo) VALUES('Vendedora Batizado','11999999999','area@test.local',$1,'VENDEDOR','BATIZADO',true) RETURNING *",
      [hash],
    )
  ).rows[0];
  await assert.rejects(
    saveAppointment(admin, { ...base, owner_id: areaSeller.id }),
    { status: 400 },
  );
  const row = await saveAppointment(admin, {
    ...base,
    owner_id: areaSeller.id,
    category: 'Batizado',
    starts_at: '2026-11-05T09:00:00-03:00',
    ends_at: '2026-11-05T10:00:00-03:00',
  });
  assert.equal(
    (await getAppointment(areaSeller, row.id)).appointment.category,
    'Batizado',
  );
});
const memberInput = (p: Profile, changes: Record<string, unknown> = {}) => ({
  name: p.name,
  phone: p.phone,
  email: p.email,
  role: p.role,
  commercial_area: p.commercial_area,
  status: p.status,
  confirmed: true,
  ...changes,
});
const invited = {
  name: 'Pessoa convidada QA',
  phone: '11999999999',
  email: 'convite-vendedor@test.local',
  role: 'VENDEDOR',
  commercial_area: 'CASAMENTO',
};
const extract = (url: string) =>
  new URLSearchParams(new URL(url).hash.slice(1)).get('token')!;
let inviteId: string, inviteToken: string, newSeller: Profile;
const newPassword = 'ConviteSeguro!2026';
void test('new accounts require an admin invitation and vendor area', async () => {
  await assert.rejects(saveMember(admin, { name: 'Cadastro aberto' }), {
    status: 400,
  });
  await assert.rejects(createInvitation(seller, invited), { status: 403 });
  await assert.rejects(
    createInvitation(admin, { ...invited, commercial_area: null }),
    { status: 400 },
  );
  await assert.rejects(listTeam(seller), { status: 403 });
  await assert.rejects(listInvitations(seller), { status: 403 });
});
void test('admin creates a pending seller invitation with hash only', async () => {
  const result = await createInvitation(admin, invited);
  inviteId = result.id;
  inviteToken = extract(result.url);
  const db = await database();
  const stored = (
    await db.query<{ token_hash: string }>(
      'SELECT token_hash FROM invitations WHERE id=$1',
      [inviteId],
    )
  ).rows[0];
  assert.equal(stored.token_hash, digest(inviteToken));
  assert.notEqual(stored.token_hash, inviteToken);
  const list = await listInvitations(admin);
  assert.equal(list[0].state, 'PENDENTE');
  assert(!JSON.stringify(list).includes(inviteToken));
  assert.equal(
    (await validateInvitation({ email: invited.email, token: inviteToken }))
      .commercial_area,
    'CASAMENTO',
  );
  await assert.rejects(
    authenticate({ email: invited.email, password: newPassword }),
    { status: 401 },
  );
});
void test('invalid, wrong-email and forged role activation are rejected', async () => {
  await assert.rejects(
    validateInvitation({ email: invited.email, token: token() }),
    { status: 400 },
  );
  await assert.rejects(
    validateInvitation({ email: 'unknown@test.local', token: inviteToken }),
    { status: 400 },
  );
  await assert.rejects(
    activateInvitation({
      email: invited.email,
      token: inviteToken,
      password: newPassword,
      confirmation: newPassword,
      role: 'ADMIN',
    }),
  );
  await assert.rejects(
    activateInvitation({
      email: invited.email,
      token: inviteToken,
      password: newPassword,
      confirmation: 'different',
    }),
  );
});
void test('expired invitation rejected and resend rotates token', async () => {
  await (
    await database()
  ).query(
    "UPDATE invitations SET expires_at=now()-interval '1 minute' WHERE id=$1",
    [inviteId],
  );
  assert.equal((await listInvitations(admin))[0].state, 'EXPIRADO');
  await assert.rejects(
    activateInvitation({
      email: invited.email,
      token: inviteToken,
      password: newPassword,
      confirmation: newPassword,
    }),
    { status: 400 },
  );
  const value = await changeInvitation(admin, inviteId, 'resend');
  assert('url' in value);
  const old = inviteToken;
  inviteToken = extract(value.url);
  assert.notEqual(inviteToken, old);
  await assert.rejects(
    validateInvitation({ email: invited.email, token: old }),
    { status: 400 },
  );
});
void test('activation atomically consumes token, confirms password and activates seller', async () => {
  const input = {
    email: invited.email,
    token: inviteToken,
    password: newPassword,
    confirmation: newPassword,
  };
  const results = await Promise.allSettled([
    activateInvitation(input),
    activateInvitation(input),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  await assert.rejects(activateInvitation(input), { status: 400 });
  const db = await database();
  newSeller = (
    await db.query<Profile>('SELECT * FROM profiles WHERE email=$1', [
      invited.email,
    ])
  ).rows[0];
  assert.equal(newSeller.status, 'ATIVO');
  assert.equal(newSeller.role, 'VENDEDOR');
  assert.equal(newSeller.commercial_area, 'CASAMENTO');
  const row = (
    await db.query<{ state: string; token_hash: string | null }>(
      'SELECT state,token_hash FROM invitations WHERE id=$1',
      [inviteId],
    )
  ).rows[0];
  assert.equal(row.state, 'ACEITO');
  assert.equal(row.token_hash, null);
  await assert.rejects(changeInvitation(admin, inviteId, 'resend'), {
    status: 409,
  });
});
void test('unified login derives redirect and records last access for each role', async () => {
  for (const p of [admin, seller, newSeller]) {
    const session = await authenticate({
      email: p.email,
      password: p.id === newSeller.id ? newPassword : 'TesteSeguro!2026',
      role: 'ADMIN',
    });
    assert.equal(session.redirect, p.role === 'ADMIN' ? '/painel' : '/inicio');
    assert.equal((await sessionUser(session.raw))?.id, p.id);
    assert((await sessionUser(session.raw))?.last_login_at);
  }
});
void test('seller cannot create or read own records from another area, including direct SQL and forged filters', async () => {
  const extra = {
    ...base,
    owner_id: newSeller.id,
    category: 'Batizado',
    starts_at: '2026-12-01T09:00:00-03:00',
    ends_at: '2026-12-01T10:00:00-03:00',
  };
  // Simulates a legacy row preserved from before commercial-area enforcement.
  const row = (
    await (
      await database()
    ).query<{ id: string }>(
      'INSERT INTO appointments(client,category,type,starts_at,ends_at,owner_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
      [
        'Compromisso legado',
        extra.category,
        'Visita',
        extra.starts_at,
        extra.ends_at,
        extra.owner_id,
      ],
    )
  ).rows[0];
  await assert.rejects(getAppointment(newSeller, row.id), { status: 404 });
  await assert.rejects(saveAppointment(newSeller, extra), { status: 403 });
  assert.equal(
    (
      await listAppointments(
        newSeller,
        new URLSearchParams({ category: 'Batizado', owner: newSeller.id }),
      )
    ).length,
    0,
  );
  await assert.rejects(
    asUser(newSeller, (tx) =>
      tx.query(
        'INSERT INTO appointments(client,category,type,starts_at,ends_at,owner_id) VALUES($1,$2,$3,$4,$5,$6)',
        [
          'Bypass area',
          'Batizado',
          'Visita',
          extra.starts_at,
          extra.ends_at,
          newSeller.id,
        ],
      ),
    ),
    /row-level security/,
  );
  await assert.rejects(
    asUser(newSeller, (tx) =>
      tx.query("UPDATE profiles SET commercial_area='BATIZADO' WHERE id=$1", [
        newSeller.id,
      ]),
    ),
    /permission denied/,
  );
  await assert.rejects(
    saveMember(
      newSeller,
      memberInput(newSeller, { role: 'ADMIN' }),
      newSeller.id,
    ),
    { status: 403 },
  );
});
void test('area changes revoke sessions and change database visibility without deleting records', async () => {
  const session = await authenticate({
    email: newSeller.email,
    password: newPassword,
  });
  await saveMember(
    admin,
    memberInput(newSeller, { commercial_area: 'BATIZADO' }),
    newSeller.id,
  );
  assert.equal(await sessionUser(session.raw), null);
  const fresh = (
    await (
      await database()
    ).query<Profile>('SELECT * FROM profiles WHERE id=$1', [newSeller.id])
  ).rows[0];
  assert.equal(
    (await listAppointments(fresh, new URLSearchParams())).length,
    1,
  );
  assert.equal(
    (await listAppointments(newSeller, new URLSearchParams())).length,
    1,
  );
  newSeller = fresh;
});
void test('role changes require confirmation and are audited; stale admin role cannot bypass RLS', async () => {
  await assert.rejects(
    saveMember(
      admin,
      { ...memberInput(newSeller), confirmed: false },
      newSeller.id,
    ),
  );
  await saveMember(
    admin,
    memberInput(newSeller, { role: 'ADMIN', commercial_area: null }),
    newSeller.id,
  );
  const promoted = (
    await (
      await database()
    ).query<Profile>('SELECT * FROM profiles WHERE id=$1', [newSeller.id])
  ).rows[0];
  assert.equal(
    (await authenticate({ email: newSeller.email, password: newPassword }))
      .redirect,
    '/painel',
  );
  await saveMember(
    admin,
    memberInput(promoted, { role: 'VENDEDOR', commercial_area: 'BATIZADO' }),
    promoted.id,
  );
  const visible = await listAppointments(promoted, new URLSearchParams());
  assert(
    visible.every(
      (a) => a.owner_id === promoted.id && a.category === 'Batizado',
    ),
  );
  await assert.rejects(saveMember(promoted, memberInput(admin), admin.id), {
    status: 403,
  });
  const history = (
    await (
      await database()
    ).query<{ changes: unknown }>(
      'SELECT changes FROM team_history WHERE user_id=$1',
      [promoted.id],
    )
  ).rows;
  assert(history.some((h) => JSON.stringify(h.changes).includes('role')));
  assert(!JSON.stringify(history).includes(newPassword));
});
void test('blocking, deactivation and explicit revocation terminate access', async () => {
  for (const status of ['BLOQUEADO', 'DESATIVADO']) {
    const session = await authenticate({
      email: newSeller.email,
      password: newPassword,
    });
    await saveMember(admin, memberInput(newSeller, { status }), newSeller.id);
    assert.equal(await sessionUser(session.raw), null);
    await assert.rejects(
      authenticate({ email: newSeller.email, password: newPassword }),
      { status: 401 },
    );
    await saveMember(
      admin,
      memberInput(newSeller, { status: 'ATIVO' }),
      newSeller.id,
    );
  }
  const session = await authenticate({
    email: newSeller.email,
    password: newPassword,
  });
  await revokeSessions(admin, newSeller.id);
  assert.equal(await sessionUser(session.raw), null);
});
void test('last active admin protected in service and database including deletion', async () => {
  for (const changes of [
    { role: 'VENDEDOR', commercial_area: 'CASAMENTO' },
    { status: 'DESATIVADO' },
    { status: 'BLOQUEADO' },
  ])
    await assert.rejects(
      saveMember(admin, memberInput(admin, changes), admin.id),
      { status: 400 },
    );
  const db = await database();
  await assert.rejects(
    db.query(
      "UPDATE profiles SET role='VENDEDOR',commercial_area='CASAMENTO' WHERE id=$1",
      [admin.id],
    ),
    /último ADMIN/,
  );
  await assert.rejects(
    db.query(
      "UPDATE profiles SET active=false,status='DESATIVADO' WHERE id=$1",
      [admin.id],
    ),
    /último ADMIN/,
  );
  await assert.rejects(
    db.query('DELETE FROM profiles WHERE id=$1', [admin.id]),
    /último ADMIN/,
  );
});
void test('admin invitation needs no area; cancellation invalidates token and cannot be activated by team edit', async () => {
  const data = {
    ...invited,
    email: 'convite-admin@test.local',
    role: 'ADMIN',
    commercial_area: null,
  };
  const invitation = await createInvitation(admin, data);
  const raw = extract(invitation.url);
  assert.equal(
    (await validateInvitation({ email: data.email, token: raw })).role,
    'ADMIN',
  );
  const pending = (
    await (
      await database()
    ).query<Profile>('SELECT * FROM profiles WHERE email=$1', [data.email])
  ).rows[0];
  await assert.rejects(
    saveMember(admin, memberInput(pending, { status: 'ATIVO' }), pending.id),
    { status: 400 },
  );
  await changeInvitation(admin, invitation.id, 'cancel');
  await assert.rejects(
    activateInvitation({
      email: data.email,
      token: raw,
      password: newPassword,
      confirmation: newPassword,
    }),
    { status: 400 },
  );
  const resent = await changeInvitation(admin, invitation.id, 'resend');
  assert('url' in resent);
  await activateInvitation({
    email: data.email,
    token: extract(resent.url),
    password: newPassword,
    confirmation: newPassword,
  });
  assert.equal(
    (await authenticate({ email: data.email, password: newPassword })).redirect,
    '/painel',
  );
});
void test('concurrent admin demotions leave one active administrator', async () => {
  const db = await database();
  const second = (
    await db.query<Profile>(
      "SELECT * FROM profiles WHERE email='convite-admin@test.local'",
    )
  ).rows[0];
  const changes = { role: 'VENDEDOR', commercial_area: 'CASAMENTO' };
  const results = await Promise.allSettled([
    saveMember(admin, memberInput(admin, changes), admin.id),
    saveMember(second, memberInput(second, changes), second.id),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(
    (await db.query("SELECT id FROM profiles WHERE role='ADMIN' AND active"))
      .rows.length,
    1,
  );
});
