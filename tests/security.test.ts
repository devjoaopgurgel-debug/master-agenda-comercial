import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { database, asUser, closeDatabase } from '../lib/server/db';
import { deleteOpportunity, getOpportunity, saveOpportunity } from '../lib/server/opportunities';
import { commercialDashboard } from '../lib/server/business-intelligence';
import { filterFunnelByCreatedAt, funnelCreatedRange } from '../lib/funnel-date-filter';
import { filterFunnelByAreas } from '../lib/funnel-area-filter';
import { isLocalReviewDemo } from '../lib/review-demo';
import { attentionWeek, inactiveOpportunityDays, getAttentionSummary } from '../lib/server/attention';
import { listWeeklyTargets, saveWeeklyTargets } from '../lib/server/weekly-targets';
import {
  saveAppointment,
  listAppointments,
  getAppointment,
  deleteAppointment,
} from '../lib/server/appointments';
import {
  saveMember,
  listTeam,
  revokeSessions,
  archiveMember,
  archivePreview,
} from '../lib/server/team';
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
  appointmentEndLabel,
  appointmentEndsNextDay,
  appointmentFormDateTimes,
  csvCell,
  dateKey,
  timeLabel,
  type Profile,
  type Appointment,
} from '../lib/domain';
import {
  archiveTargets,
  changeOpportunityStage,
  commercialSummary,
  evaluatePerformanceAlerts,
  getPerformanceAlertSettings,
  listTargets,
  listPerformanceAlerts,
  reactivatePerformanceAlert,
  releasePerformanceAlert,
  saveTarget,
  savePerformanceAlertSettings,
  targetHistory,
} from '../lib/server/commercial';
import {
  inspectProfileImage,
  profilePhotoResponse,
  removeProfilePhoto,
  saveProfilePhoto,
} from '../lib/server/profile-photo';
Object.assign(process.env, {
  NODE_ENV: 'test',
  PGLITE_PATH: ':memory:',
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
          "INSERT INTO profiles(name,email,password_hash,role,commercial_area,phone) VALUES($1,$2,$3,$4,'CASAMENTO','11999999999') RETURNING id,name,email,role,active,phone,commercial_area,status",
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
void test('same-day appointment keeps its effective end date', () => {
  const interval = appointmentFormDateTimes(
    '2027-01-05',
    '14:00',
    '16:00',
    false,
  );
  assert.equal(
    appointmentSchema.safeParse({ ...base, ...interval }).success,
    true,
  );
  assert.equal(dateKey(interval.ends_at), '2027-01-05');
});
void test('20:00 to 02:00 is valid when it ends the next day', () => {
  const interval = appointmentFormDateTimes(
    '2027-01-05',
    '20:00',
    '02:00',
    true,
  );
  assert.equal(
    appointmentSchema.safeParse({ ...base, ...interval }).success,
    true,
  );
  assert.equal(dateKey(interval.ends_at), '2027-01-06');
});
void test('23:00 to 00:30 is valid when it ends the next day', () => {
  const interval = appointmentFormDateTimes(
    '2027-01-06',
    '23:00',
    '00:30',
    true,
  );
  assert.equal(
    appointmentSchema.safeParse({ ...base, ...interval }).success,
    true,
  );
});
void test('22:00 to 05:00 is valid when it ends the next day', () => {
  const interval = appointmentFormDateTimes(
    '2027-01-07',
    '22:00',
    '05:00',
    true,
  );
  assert.equal(
    appointmentSchema.safeParse({ ...base, ...interval }).success,
    true,
  );
});
void test('inverted or equal same-day times remain invalid', () => {
  for (const end of ['19:00', '20:00']) {
    const interval = appointmentFormDateTimes(
      '2027-01-08',
      '20:00',
      end,
      false,
    );
    assert.equal(
      appointmentSchema.safeParse({ ...base, ...interval }).success,
      false,
    );
  }
});
void test('overnight interval conflicts on both calendar dates but not after it ends', async () => {
  const overnight = await saveAppointment(seller, {
    ...base,
    client: 'Evento madrugada',
    ...appointmentFormDateTimes('2027-01-10', '20:00', '02:00', true),
  });
  assert(overnight.id);
  await assert.rejects(
    saveAppointment(seller, {
      ...base,
      client: 'Conflito antes da meia-noite',
      ...appointmentFormDateTimes('2027-01-10', '21:00', '22:00', false),
    }),
    { status: 409 },
  );
  await assert.rejects(
    saveAppointment(seller, {
      ...base,
      client: 'Conflito depois da meia-noite',
      ...appointmentFormDateTimes('2027-01-11', '00:30', '01:30', false),
    }),
    { status: 409 },
  );
  const after = await saveAppointment(seller, {
    ...base,
    client: 'Após o evento madrugada',
    ...appointmentFormDateTimes('2027-01-11', '03:00', '04:00', false),
  });
  assert(after.id);
});
void test('editing an overnight appointment preserves its next-day meaning', async () => {
  const original = await saveAppointment(seller, {
    ...base,
    client: 'Evento editável madrugada',
    ...appointmentFormDateTimes('2027-01-12', '23:00', '00:30', true),
  });
  assert.equal(appointmentEndsNextDay(original), true);
  assert.equal(appointmentEndLabel(original), '00:30 (+1 dia)');
  const rehydrated = appointmentFormDateTimes(
    dateKey(original.starts_at),
    timeLabel(original.starts_at),
    timeLabel(original.ends_at),
    appointmentEndsNextDay(original),
  );
  const updated = await saveAppointment(
    seller,
    { ...base, ...rehydrated, version: original.version },
    original.id,
  );
  assert.equal(appointmentEndsNextDay(updated), true);
  assert.equal(
    new Date(updated.ends_at).getTime() - new Date(updated.starts_at).getTime(),
    90 * 60 * 1000,
  );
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
void test('Geral is a consolidated filter and is never persisted as a commercial category', async () => {
  await assert.rejects(
    saveAppointment(admin, {
      ...base,
      category: 'Geral',
      owner_id: admin.id,
      starts_at: '2026-11-01T09:00:00-03:00',
      ends_at: '2026-11-01T10:00:00-03:00',
    }),
  );
  const row = await saveAppointment(admin, {
    ...base,
    category: 'Casamento',
    owner_id: seller.id,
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
      "INSERT INTO profiles(name,phone,email,password_hash,role,commercial_area) VALUES('Vendedora Batizado','11999999999','area@test.local',$1,'VENDEDOR','BATIZADO') RETURNING *",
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

let commercialAdmin: Profile;
let commercialSeller: Profile;
let commercialOther: Profile;
let wonOpportunity: Appointment;
let lostOpportunity: Appointment;

void test('commercial test accounts are isolated and appointments enter the funnel only when marked', async () => {
  const db = await database();
  const hash = await hashPassword('ComercialSeguro!2026');
  const people: Profile[] = [];
  for (const [name, email, role, area] of [
    ['Admin Comercial', 'admin-commercial@test.local', 'ADMIN', null],
    [
      'Vendedor Comercial',
      'seller-commercial@test.local',
      'VENDEDOR',
      'CORPORATIVO',
    ],
    ['Outro Comercial', 'other-commercial@test.local', 'VENDEDOR', 'CASAMENTO'],
  ] as const) {
    people.push(
      (
        await db.query<Profile>(
          'INSERT INTO profiles(name,email,password_hash,role,commercial_area,phone) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
          [name, email, hash, role, area, '11999999999'],
        )
      ).rows[0],
    );
  }
  [commercialAdmin, commercialSeller, commercialOther] = people;
  const common = {
    client: 'Cliente Comercial',
    category: 'Corporativo',
    type: 'Reunião',
    owner_id: commercialSeller.id,
    starts_at: '2026-09-20T09:00:00-03:00',
    ends_at: '2026-09-20T10:00:00-03:00',
    reminder_minutes: [30],
  };
  await saveAppointment(commercialAdmin, common);
  wonOpportunity = await saveAppointment(commercialAdmin, {
    ...common,
    client: 'Contrato Alfa',
    starts_at: '2026-09-20T10:00:00-03:00',
    ends_at: '2026-09-20T11:00:00-03:00',
    is_opportunity: true,
  });
  const funnel = await listAppointments(
    commercialAdmin,
    new URLSearchParams({ opportunity: 'true' }),
  );
  assert.equal(funnel.length, 1);
  assert.equal(funnel[0].id, wonOpportunity.id);
  assert.equal(funnel[0].opportunity_stage, 'PROSPECCAO');
});

void test('opportunity advances independently from appointment status and persists after reload', async () => {
  wonOpportunity = await changeOpportunityStage(
    commercialAdmin,
    wonOpportunity.id,
    {
      stage: 'ORCAMENTO',
      value: 3000,
      reason: '',
      version: wonOpportunity.version,
    },
  );
  wonOpportunity = await changeOpportunityStage(
    commercialAdmin,
    wonOpportunity.id,
    {
      stage: 'NEGOCIACAO',
      value: 3000,
      reason: '',
      version: wonOpportunity.version,
    },
  );
  const reloaded = (await getAppointment(commercialAdmin, wonOpportunity.id))
    .appointment;
  assert.equal(reloaded.opportunity_stage, 'NEGOCIACAO');
  assert.equal(reloaded.status, 'PENDENTE');
  assert.equal(reloaded.opportunity_value, 3000);
});

void test('loss requires a justification and won sale requires a positive value', async () => {
  const baseOpportunity = {
    client: 'Contrato Beta',
    category: 'Corporativo',
    type: 'Call',
    owner_id: commercialSeller.id,
    starts_at: '2026-09-21T09:00:00-03:00',
    ends_at: '2026-09-21T10:00:00-03:00',
    reminder_minutes: [],
    is_opportunity: true,
  };
  lostOpportunity = await saveAppointment(commercialAdmin, baseOpportunity);
  await assert.rejects(
    changeOpportunityStage(commercialAdmin, lostOpportunity.id, {
      stage: 'PERDA',
      value: 1200,
      reason: ' ',
      version: lostOpportunity.version,
    }),
    /justificativa/,
  );
  await assert.rejects(
    changeOpportunityStage(commercialAdmin, wonOpportunity.id, {
      stage: 'GANHO',
      value: 0,
      reason: '',
      version: wonOpportunity.version,
    }),
    /maior que zero/,
  );
  lostOpportunity = await changeOpportunityStage(
    commercialAdmin,
    lostOpportunity.id,
    {
      stage: 'PERDA',
      value: 1200,
      reason: 'Cliente escolheu outro fornecedor.',
      version: lostOpportunity.version,
    },
  );
  assert.equal(
    lostOpportunity.opportunity_loss_reason,
    'Cliente escolheu outro fornecedor.',
  );
  assert(lostOpportunity.opportunity_closed_at);
});

void test('won opportunities become sales with correct totals, ticket and conversion', async () => {
  wonOpportunity = await changeOpportunityStage(
    commercialAdmin,
    wonOpportunity.id,
    {
      stage: 'GANHO',
      value: 3000,
      reason: '',
      version: wonOpportunity.version,
    },
  );
  let second = await saveAppointment(commercialAdmin, {
    client: 'Contrato Gama',
    category: 'Corporativo',
    type: 'Visita',
    owner_id: commercialSeller.id,
    starts_at: '2026-09-22T09:00:00-03:00',
    ends_at: '2026-09-22T10:00:00-03:00',
    reminder_minutes: [],
    is_opportunity: true,
    opportunity_value: 2000,
  });
  second = await changeOpportunityStage(commercialAdmin, second.id, {
    stage: 'GANHO',
    value: 2000,
    reason: '',
    version: second.version,
  });
  assert.equal(second.opportunity_stage, 'GANHO');
  const today = dateKey();
  const report = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({
      mode: 'month',
      year: today.slice(0, 4),
      month: String(Number(today.slice(5, 7))),
      owner: commercialSeller.id,
    }),
  );
  assert.equal(report.total_sold, 5000);
  assert.equal(report.average_ticket, 2500);
  assert.equal(report.won_contracts, 2);
  assert.equal(Math.round(report.conversion_rate), 67);
  assert(report.sales.every((sale) => sale.opportunity_stage === 'GANHO'));
});

void test('ADMIN creates and updates both monthly target blocks with audit history', async () => {
  const today = dateKey();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  await saveTarget(commercialAdmin, commercialSeller.id, {
    year,
    month,
    formatura: {
      adhesions_target: 25,
      contracts_target: 10,
      revenue_target: 2500,
      version: null,
    },
    corporate_social: { revenue_target: 2000, version: null },
  });
  const firstTargets = await listTargets(
    commercialAdmin,
    String(year),
    String(month),
  );
  const first = firstTargets.rows.find(
    (value) => value.seller_id === commercialSeller.id,
  )!;
  await saveTarget(commercialAdmin, commercialSeller.id, {
    year,
    month,
    formatura: {
      adhesions_target: 25,
      contracts_target: 10,
      revenue_target: 2000,
      version: first.targets!.formatura.version,
    },
    corporate_social: {
      revenue_target: 2000,
      version: first.targets!.corporate_social.version,
    },
  });
  const targets = await listTargets(
    commercialAdmin,
    String(year),
    String(month),
  );
  const row = targets.rows.find(
    (value) => value.seller_id === commercialSeller.id,
  )!;
  assert.equal(row.amount, 4000);
  assert.equal(row.realized, 5000);
  assert.equal(Math.round(row.attainment!), 125);
  assert.equal(row.targets!.formatura.adhesions!.target, 25);
  assert.equal(row.targets!.formatura.adhesions!.realized, null);
  assert.equal(row.targets!.formatura.contracts!.target, 10);
  assert.equal(row.targets!.corporate_social.revenue.target, 2000);
  const history = await targetHistory(commercialAdmin, commercialSeller.id);
  assert.equal(history.filter((item) => item.source === 'SEGMENTED').length, 3);
  assert.equal(history[0].segment, 'FORMATURA');
  assert.equal(Number(history[0].changes.revenue_target.after), 2000);
});

void test('seller cannot change targets through service or database role', async () => {
  const today = dateKey();
  await assert.rejects(
    saveTarget(commercialSeller, commercialSeller.id, {
      year: Number(today.slice(0, 4)),
      month: Number(today.slice(5, 7)),
      formatura: {
        adhesions_target: 1,
        contracts_target: 1,
        revenue_target: 1,
        version: 2,
      },
      corporate_social: { revenue_target: 1, version: 2 },
    }),
    { status: 403 },
  );
  const bypass = await asUser(commercialSeller, (tx) =>
    tx.query(
      'UPDATE sales_target_segments SET revenue_target=1 WHERE seller_id=$1 RETURNING id',
      [commercialSeller.id],
    ),
  );
  assert.equal(bypass.rows.length, 0);
});

void test('segmented targets stay independent by month and seller', async () => {
  await saveTarget(commercialAdmin, commercialSeller.id, {
    year: 2027,
    month: 1,
    formatura: {
      adhesions_target: 11,
      contracts_target: 4,
      revenue_target: 1000,
      version: null,
    },
    corporate_social: { revenue_target: 2000, version: null },
  });
  await saveTarget(commercialAdmin, commercialSeller.id, {
    year: 2027,
    month: 2,
    formatura: {
      adhesions_target: 22,
      contracts_target: 8,
      revenue_target: 3000,
      version: null,
    },
    corporate_social: { revenue_target: 4000, version: null },
  });
  await saveTarget(commercialAdmin, commercialOther.id, {
    year: 2027,
    month: 1,
    formatura: {
      adhesions_target: 33,
      contracts_target: 12,
      revenue_target: 5000,
      version: null,
    },
    corporate_social: { revenue_target: 6000, version: null },
  });
  const january = await listTargets(commercialAdmin, '2027', '1');
  const february = await listTargets(commercialAdmin, '2027', '2');
  const januarySeller = january.rows.find(
    (row) => row.seller_id === commercialSeller.id,
  )!;
  const januaryOther = january.rows.find(
    (row) => row.seller_id === commercialOther.id,
  )!;
  const februarySeller = february.rows.find(
    (row) => row.seller_id === commercialSeller.id,
  )!;
  assert.equal(januarySeller.targets!.formatura.adhesions!.target, 11);
  assert.equal(januarySeller.amount, 3000);
  assert.equal(februarySeller.targets!.formatura.adhesions!.target, 22);
  assert.equal(februarySeller.amount, 7000);
  assert.equal(januaryOther.targets!.formatura.adhesions!.target, 33);
  assert.equal(januaryOther.amount, 11000);
});

void test('seller reads only personal target rows and cannot read third-party history', async () => {
  const visible = await listTargets(commercialSeller, '2027', '1');
  assert.deepEqual(
    visible.rows.map((row) => row.seller_id),
    [commercialSeller.id],
  );
  await assert.rejects(targetHistory(commercialSeller, commercialOther.id), {
    status: 403,
  });
  const personalHistory = await targetHistory(
    commercialSeller,
    commercialSeller.id,
  );
  assert(personalHistory.every((row) => row.source !== undefined));
});
void test('profile photo validates real image bytes and remains isolated by user', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  assert.deepEqual(inspectProfileImage(png), {
    contentType: 'image/png',
    width: 1,
    height: 1,
  });
  await assert.rejects(
    saveProfilePhoto(
      seller,
      new File([Buffer.from('%PDF-1.7')], 'arquivo.png', {
        type: 'image/png',
      }),
    ),
    { status: 400 },
  );
  await assert.rejects(
    saveProfilePhoto(
      seller,
      new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'grande.png', {
        type: 'image/png',
      }),
    ),
    { status: 400 },
  );
  const saved = await saveProfilePhoto(
    seller,
    new File([png], 'avatar.png', { type: 'image/png' }),
  );
  assert(saved.updated_at);
  const ownResponse = await profilePhotoResponse(seller, seller.id);
  assert.equal(ownResponse.status, 200);
  assert.equal(ownResponse.headers.get('content-type'), 'image/png');
  assert.equal(
    Buffer.from(await ownResponse.arrayBuffer()).equals(png),
    true,
  );
  await assert.rejects(profilePhotoResponse(other, seller.id), {
    status: 403,
  });
  const db = await database();
  const currentAdmin = (
    await db.query<Profile>(
      "SELECT * FROM profiles WHERE role='ADMIN' AND active AND status='ATIVO' LIMIT 1",
    )
  ).rows[0];
  assert.equal(
    (await profilePhotoResponse(currentAdmin, seller.id)).status,
    200,
  );
  await assert.rejects(
    asUser(seller, (tx) =>
      tx.query(
        `INSERT INTO profile_photos(
           profile_id,content,content_type,file_size,width,height
         ) VALUES($1,$2,'image/png',$3,1,1)`,
        [other.id, png, png.length],
      ),
    ),
  );
  assert.equal((await removeProfilePhoto(seller)).removed, true);
  await assert.rejects(profilePhotoResponse(seller, seller.id), {
    status: 404,
  });
});

void test('ADMIN archives monthly targets without deleting rows and reuses them on reactivation', async () => {
  const before = await listTargets(commercialAdmin, '2027', '1');
  const target = before.rows.find(
    (row) => row.seller_id === commercialSeller.id,
  )!;
  const originalIds = [
    target.targets!.formatura.id,
    target.targets!.corporate_social.id,
  ]
    .filter((id): id is string => id !== null)
    .sort((a, b) => a.localeCompare(b));
  const versions = {
    formatura: target.targets!.formatura.version!,
    corporate_social: target.targets!.corporate_social.version!,
  };
  await assert.rejects(
    archiveTargets(commercialAdmin, commercialSeller.id, {
      year: 2027,
      month: 1,
      versions: { ...versions, formatura: versions.formatura + 1 },
    }),
    { status: 409 },
  );
  const archived = await archiveTargets(
    commercialAdmin,
    commercialSeller.id,
    { year: 2027, month: 1, versions },
  );
  assert.equal(archived.archived, 2);

  const db = await database();
  const storedAfterArchive = await db.query<{
    id: string;
    archived_at: string | null;
  }>(
    `SELECT id,archived_at FROM sales_target_segments
     WHERE seller_id=$1 AND year=2027 AND month=1 ORDER BY id`,
    [commercialSeller.id],
  );
  assert.equal(storedAfterArchive.rows.length, 2);
  assert(storedAfterArchive.rows.every((row) => row.archived_at !== null));

  const hidden = await listTargets(commercialAdmin, '2027', '1');
  const hiddenTarget = hidden.rows.find(
    (row) => row.seller_id === commercialSeller.id,
  )!;
  assert.equal(hiddenTarget.targets!.formatura.id, null);
  assert.equal(hiddenTarget.targets!.corporate_social.id, null);
  assert.equal(hiddenTarget.has_target, false);

  const sellerDirectRead = await asUser(commercialSeller, (tx) =>
    tx.query(
      `SELECT id FROM sales_target_segments
       WHERE seller_id=$1 AND year=2027 AND month=1`,
      [commercialSeller.id],
    ),
  );
  assert.equal(sellerDirectRead.rows.length, 0);

  const archivedHistory = await targetHistory(
    commercialAdmin,
    commercialSeller.id,
  );
  assert.equal(
    archivedHistory.filter(
      (row) =>
        row.year === 2027 &&
        row.month === 1 &&
        row.action === 'ARQUIVAMENTO',
    ).length,
    2,
  );

  await saveTarget(commercialAdmin, commercialSeller.id, {
    year: 2027,
    month: 1,
    formatura: {
      adhesions_target: 15,
      contracts_target: 6,
      revenue_target: 1500,
      version: null,
    },
    corporate_social: { revenue_target: 2500, version: null },
  });
  const storedAfterReactivation = await db.query<{
    id: string;
    archived_at: string | null;
  }>(
    `SELECT id,archived_at FROM sales_target_segments
     WHERE seller_id=$1 AND year=2027 AND month=1 ORDER BY id`,
    [commercialSeller.id],
  );
  assert.deepEqual(
    storedAfterReactivation.rows
      .map((row) => row.id)
      .sort((a, b) => a.localeCompare(b)),
    originalIds,
  );
  assert(storedAfterReactivation.rows.every((row) => row.archived_at === null));
  const reactivated = await listTargets(commercialAdmin, '2027', '1');
  const reactivatedTarget = reactivated.rows.find(
    (row) => row.seller_id === commercialSeller.id,
  )!;
  assert.equal(reactivatedTarget.amount, 4000);
  const reactivatedHistory = await targetHistory(
    commercialAdmin,
    commercialSeller.id,
  );
  assert.equal(
    reactivatedHistory.filter(
      (row) =>
        row.year === 2027 &&
        row.month === 1 &&
        row.action === 'REATIVACAO',
    ).length,
    2,
  );
});

void test('seller cannot archive or reactivate segmented targets', async () => {
  const current = await listTargets(commercialSeller, '2027', '1');
  const target = current.rows.find(
    (row) => row.seller_id === commercialSeller.id,
  )!;
  await assert.rejects(
    archiveTargets(commercialSeller, commercialSeller.id, {
      year: 2027,
      month: 1,
      versions: {
        formatura: target.targets!.formatura.version!,
        corporate_social: target.targets!.corporate_social.version!,
      },
    }),
    { status: 403 },
  );
  const bypass = await asUser(commercialSeller, (tx) =>
    tx.query(
      `UPDATE sales_target_segments
       SET archived_at=now(),archived_by=$1
       WHERE seller_id=$1 AND year=2027 AND month=1 RETURNING id`,
      [commercialSeller.id],
    ),
  );
  assert.equal(bypass.rows.length, 0);
});

void test('target validation rejects negative and fractional counts and accepts BRL cents', async () => {
  const valid = {
    year: 2027,
    month: 3,
    formatura: {
      adhesions_target: 5,
      contracts_target: 2,
      revenue_target: 1234.56,
      version: null,
    },
    corporate_social: { revenue_target: 789.1, version: null },
  };
  await assert.rejects(
    saveTarget(commercialAdmin, commercialSeller.id, {
      ...valid,
      formatura: { ...valid.formatura, adhesions_target: -1 },
    }),
  );
  await assert.rejects(
    saveTarget(commercialAdmin, commercialSeller.id, {
      ...valid,
      formatura: { ...valid.formatura, contracts_target: 1.5 },
    }),
  );
  await assert.rejects(
    saveTarget(commercialAdmin, commercialSeller.id, {
      ...valid,
      corporate_social: { revenue_target: -0.01, version: null },
    }),
  );
  await saveTarget(commercialAdmin, commercialSeller.id, valid);
  const row = (
    await listTargets(commercialAdmin, String(valid.year), String(valid.month))
  ).rows.find((item) => item.seller_id === commercialSeller.id)!;
  assert.equal(row.targets!.formatura.revenue.target, 1234.56);
  assert.equal(row.targets!.corporate_social.revenue.target, 789.1);
});

void test('only ADMIN configures persistent performance-alert settings and sellers remain isolated', async () => {
  const initial = await getPerformanceAlertSettings(commercialAdmin);
  assert.equal(initial.enabled, false);
  assert.equal(initial.starts_on_day, 5);
  assert.deepEqual(
    initial.monitors.map((monitor) => `${monitor.segment}:${monitor.metric}`).sort(),
    [
      'CORPORATIVO_SOCIAL:FATURAMENTO',
      'FORMATURA:CONTRATOS',
      'FORMATURA:FATURAMENTO',
    ],
  );
  await assert.rejects(getPerformanceAlertSettings(commercialSeller), {
    status: 403,
  });
  await assert.rejects(
    savePerformanceAlertSettings(commercialSeller, {
      ...initial,
      monitors: initial.monitors,
    }),
    { status: 403 },
  );
  await assert.rejects(
    savePerformanceAlertSettings(commercialAdmin, {
      ...initial,
      attention_min: 91,
      on_track_min: 90,
      monitors: initial.monitors,
    }),
  );
  const saved = await savePerformanceAlertSettings(commercialAdmin, {
    enabled: true,
    starts_on_day: 7,
    on_track_min: 92.5,
    attention_min: 71,
    monitors: initial.monitors.map((monitor) => ({
      ...monitor,
      enabled: monitor.metric !== 'CONTRATOS',
    })),
  });
  assert.equal(saved.enabled, true);
  assert.equal(saved.starts_on_day, 7);
  assert.equal(saved.on_track_min, 92.5);
  assert.equal(
    saved.monitors.find((monitor) => monitor.metric === 'CONTRATOS')?.enabled,
    false,
  );

  const db = await database();
  const alertTarget = (
    await db.query<{ id: string }>(
      `SELECT id FROM sales_target_segments
       WHERE seller_id=$1 AND year=2027 AND month=1
         AND segment='FORMATURA' AND archived_at IS NULL`,
      [commercialSeller.id],
    )
  ).rows[0];
  assert(alertTarget);
  const seeded = (
    await db.query<{ id: string }>(
      `INSERT INTO performance_metric_alerts(
         seller_id,target_id,year,month,segment,metric,origin_status,origin_attainment
       ) VALUES($1,$2,2027,1,'FORMATURA','FATURAMENTO','CRITICO',42)
       RETURNING id`,
      [commercialSeller.id, alertTarget.id],
    )
  ).rows[0];
  const personal = await listPerformanceAlerts(commercialSeller);
  assert.deepEqual(personal.map((alert) => alert.id), [seeded.id]);
  await assert.rejects(listPerformanceAlerts(commercialSeller, commercialOther.id), {
    status: 403,
  });
  await assert.rejects(releasePerformanceAlert(commercialSeller, seeded.id), {
    status: 403,
  });
  await assert.rejects(
    reactivatePerformanceAlert(commercialOther, seeded.id),
    { status: 403 },
  );
  await assert.rejects(
    asUser(commercialSeller, (tx) =>
      tx.query(
        `UPDATE performance_metric_alerts
         SET active=false,released_at=now(),released_by=$1,
             resolution='LIBERADO_MANUALMENTE'
         WHERE id=$2 RETURNING id`,
        [commercialSeller.id, seeded.id],
      ),
    ),
  );
  const released = await releasePerformanceAlert(commercialAdmin, seeded.id);
  assert.equal(released.active, false);
  assert.equal(released.resolution, 'LIBERADO_MANUALMENTE');
  assert.equal(released.released_by, commercialAdmin.id);
  const sellerAfterRelease = await listPerformanceAlerts(commercialSeller);
  assert.equal(sellerAfterRelease[0]?.active, false);
  await assert.rejects(
    reactivatePerformanceAlert(commercialSeller, seeded.id),
    { status: 403 },
  );
  const reactivated = await reactivatePerformanceAlert(
    commercialAdmin,
    seeded.id,
  );
  assert.equal(reactivated.id, seeded.id);
  assert.equal(reactivated.active, true);
  assert.equal(reactivated.released_at, null);
  assert.equal(reactivated.released_by, null);
  assert.equal(reactivated.resolution, null);
  assert.equal(
    (
      await db.query(
        `SELECT id FROM performance_metric_alerts
         WHERE seller_id=$1 AND year=2027 AND month=1
           AND segment='FORMATURA' AND metric='FATURAMENTO'`,
        [commercialSeller.id],
      )
    ).rows.length,
    1,
  );
  await assert.rejects(
    reactivatePerformanceAlert(commercialAdmin, seeded.id),
    { status: 404 },
  );
  await assert.rejects(
    asUser(commercialAdmin, (tx) =>
      tx.query(
        `UPDATE performance_metric_alerts
         SET origin_attainment=99 WHERE id=$1`,
        [seeded.id],
      ),
    ),
  );
  await releasePerformanceAlert(commercialAdmin, seeded.id);
  await db.query(
    `UPDATE performance_metric_alerts
     SET released_by=NULL,resolution='ATINGIU_META'
     WHERE id=$1`,
    [seeded.id],
  );
  await assert.rejects(
    reactivatePerformanceAlert(commercialAdmin, seeded.id),
    { status: 404 },
  );
});

void test('performance-alert database bindings block forged targets and cross-seller helper reads', async () => {
  await saveTarget(commercialAdmin, commercialOther.id, {
    year: 2027,
    month: 5,
    formatura: {
      adhesions_target: 1,
      contracts_target: 1,
      revenue_target: 1,
      version: null,
    },
    corporate_social: { revenue_target: 1, version: null },
  });
  const db = await database();
  const otherTarget = (
    await db.query<{ id: string }>(
      `SELECT id FROM sales_target_segments
       WHERE seller_id=$1 AND year=2027 AND month=5
         AND segment='FORMATURA' AND archived_at IS NULL`,
      [commercialOther.id],
    )
  ).rows[0];
  assert(otherTarget);
  await assert.rejects(
    db.query(
      `INSERT INTO performance_metric_alerts(
         seller_id,target_id,year,month,segment,metric,origin_status,origin_attainment
       ) VALUES($1,$2,2027,5,'FORMATURA','FATURAMENTO','CRITICO',10)`,
      [commercialSeller.id, otherTarget.id],
    ),
  );
  const forgedRead = await asUser(commercialSeller, (tx) =>
    tx.query<{ reached: boolean }>(
      `SELECT master_internal.performance_alert_metric_reached_target(
         $1,2027,5,'FORMATURA','FATURAMENTO'
       ) AS reached`,
      [commercialOther.id],
    ),
  );
  assert.equal(forgedRead.rows[0]?.reached, false);
});

void test('current-month performance alerts are persistent, scoped and safely released', async () => {
  const today = dateKey();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const currentDay = Number(today.slice(8, 10));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const expectedAttainment = (currentDay / daysInMonth) * 100;
  const corporateAttentionTarget = 5000 / ((expectedAttainment * 0.65) / 100);
  const db = await database();
  await db.query('DELETE FROM performance_metric_alerts');
  await db.query("DELETE FROM notifications WHERE unique_key LIKE 'performance:%'");
  await asUser(commercialAdmin, (tx) =>
    tx.query(
      `UPDATE sales_target_segments
       SET revenue_target=CASE
             WHEN segment='FORMATURA' THEN 2500::numeric
             ELSE $4::numeric
           END,
           contracts_target=CASE WHEN segment='FORMATURA' THEN 10 ELSE NULL END
       WHERE seller_id=$1 AND year=$2 AND month=$3`,
      [commercialSeller.id, year, month, corporateAttentionTarget],
    ),
  );
  const settings = await getPerformanceAlertSettings(commercialAdmin);
  await savePerformanceAlertSettings(commercialAdmin, {
    enabled: false,
    starts_on_day: 5,
    on_track_min: 80,
    attention_min: 50,
    monitors: settings.monitors.map((monitor) => ({ ...monitor, enabled: true })),
  });
  const beforeStart = await listTargets(commercialAdmin, String(year), String(month));
  await savePerformanceAlertSettings(commercialAdmin, {
    enabled: true,
    starts_on_day: 5,
    on_track_min: 80,
    attention_min: 50,
    monitors: settings.monitors.map((monitor) => ({ ...monitor, enabled: true })),
  });
  await evaluatePerformanceAlerts(
    commercialAdmin,
    beforeStart.rows,
    year,
    month,
    new Date(`${year}-${String(month).padStart(2, '0')}-04T12:00:00-03:00`),
  );
  const beforeSeller = beforeStart.rows.find(
    (row) => row.seller_id === commercialSeller.id,
  )!;
  assert(beforeSeller.performance.every((item) => item.active_alert === null));
  assert.equal(
    (await db.query("SELECT id FROM notifications WHERE unique_key LIKE 'performance:%'"))
      .rows.length,
    0,
  );

  await savePerformanceAlertSettings(commercialAdmin, {
    enabled: true,
    starts_on_day: 1,
    on_track_min: 80,
    attention_min: 50,
    monitors: settings.monitors.map((monitor) => ({ ...monitor, enabled: true })),
  });
  const evaluated = await listTargets(commercialAdmin, String(year), String(month));
  const current = evaluated.rows.find(
    (row) => row.seller_id === commercialSeller.id,
  )!;
  const formRevenue = current.performance.find(
    (item) => item.segment === 'FORMATURA' && item.metric === 'FATURAMENTO',
  )!;
  const formContracts = current.performance.find(
    (item) => item.segment === 'FORMATURA' && item.metric === 'CONTRATOS',
  )!;
  const corporateRevenue = current.performance.find(
    (item) =>
      item.segment === 'CORPORATIVO_SOCIAL' && item.metric === 'FATURAMENTO',
  )!;
  assert.equal(formRevenue.status, 'CRITICO');
  assert.equal(formContracts.status, 'CRITICO');
  assert.equal(corporateRevenue.status, 'ATENCAO');
  assert(formRevenue.active_alert && formContracts.active_alert && corporateRevenue.active_alert);

  const initialNotifications = await asUser(commercialSeller, (tx) =>
    tx.query<{ id: string; read_at: string | null; unique_key: string }>(
      `SELECT id,read_at,unique_key FROM notifications
       WHERE unique_key LIKE 'performance:%' ORDER BY created_at`,
    ),
  );
  assert.equal(initialNotifications.rows.length, 3);
  assert(
    initialNotifications.rows.some(
      (row) =>
        row.unique_key ===
        `performance:${formRevenue.active_alert!.id}:CRITICO`,
    ),
  );
  assert(
    initialNotifications.rows.some(
      (row) =>
        row.unique_key ===
        `performance:${formContracts.active_alert!.id}:CRITICO`,
    ),
  );
  const attentionNotification = initialNotifications.rows.find(
    (row) =>
      row.unique_key ===
      `performance:${corporateRevenue.active_alert!.id}:ATENCAO`,
  )!;
  assert(attentionNotification);

  await listTargets(commercialSeller, String(year), String(month));
  assert.equal(
    (
      await asUser(commercialSeller, (tx) =>
        tx.query("SELECT id FROM notifications WHERE unique_key LIKE 'performance:%'"),
      )
    ).rows.length,
    3,
  );
  await asUser(commercialSeller, (tx) =>
    tx.query('UPDATE notifications SET read_at=now() WHERE id=$1', [
      attentionNotification.id,
    ]),
  );
  const afterNotificationRead = await listTargets(
    commercialSeller,
    String(year),
    String(month),
  );
  assert.equal(
    afterNotificationRead.rows[0].performance.find(
      (item) =>
        item.segment === 'CORPORATIVO_SOCIAL' &&
        item.metric === 'FATURAMENTO',
    )?.active_alert?.id,
    corporateRevenue.active_alert.id,
  );
  assert.equal(
    (
      await asUser(commercialOther, (tx) =>
        tx.query("SELECT id FROM notifications WHERE unique_key LIKE 'performance:%'"),
      )
    ).rows.length,
    0,
  );
  assert.equal(
    (
      await asUser(commercialOther, (tx) =>
        tx.query(
          'UPDATE notifications SET read_at=now() WHERE id=$1 RETURNING id',
          [attentionNotification.id],
        ),
      )
    ).rows.length,
    0,
  );

  const improved = structuredClone(evaluated.rows);
  const improvedForm = improved.find(
    (row) => row.seller_id === commercialSeller.id,
  )!.targets!.formatura.revenue;
  improvedForm.realized = 2000;
  improvedForm.attainment = 80;
  const retained = await evaluatePerformanceAlerts(
    commercialAdmin,
    improved,
    year,
    month,
    new Date(`${today}T12:00:00-03:00`),
  );
  assert.equal(
    retained.get(commercialSeller.id)?.find(
      (item) => item.segment === 'FORMATURA' && item.metric === 'FATURAMENTO',
    )?.active_alert?.id,
    formRevenue.active_alert.id,
  );

  await asUser(commercialAdmin, (tx) =>
    tx.query(
      `UPDATE sales_target_segments SET revenue_target=1000000
       WHERE seller_id=$1 AND year=$2 AND month=$3 AND segment='CORPORATIVO_SOCIAL'`,
      [commercialSeller.id, year, month],
    ),
  );
  const critical = await listTargets(
    commercialSeller,
    String(year),
    String(month),
  );
  const criticalCorporate = critical.rows[0].performance.find(
    (item) =>
      item.segment === 'CORPORATIVO_SOCIAL' && item.metric === 'FATURAMENTO',
  )!;
  assert.equal(criticalCorporate.status, 'CRITICO');
  assert.equal(
    criticalCorporate.active_alert?.id,
    corporateRevenue.active_alert.id,
  );
  assert.equal(
    (
      await asUser(commercialSeller, (tx) =>
        tx.query("SELECT id FROM notifications WHERE unique_key LIKE 'performance:%'"),
      )
    ).rows.length,
    4,
  );
  await listTargets(commercialSeller, String(year), String(month));
  assert.equal(
    (
      await asUser(commercialSeller, (tx) =>
        tx.query("SELECT id FROM notifications WHERE unique_key LIKE 'performance:%'"),
      )
    ).rows.length,
    4,
  );

  await asUser(commercialAdmin, (tx) =>
    tx.query(
      `UPDATE sales_target_segments SET revenue_target=4000
       WHERE seller_id=$1 AND year=$2 AND month=$3 AND segment='CORPORATIVO_SOCIAL'`,
      [commercialSeller.id, year, month],
    ),
  );

  await listTargets(commercialSeller, String(year), String(month));
  const corporateHistory = await listPerformanceAlerts(commercialAdmin, commercialSeller.id);
  assert.equal(
    corporateHistory.find((item) => item.id === corporateRevenue.active_alert!.id)
      ?.resolution,
    'ATINGIU_META',
  );
  const reachedNotifications = await asUser(commercialSeller, (tx) =>
    tx.query<{ unique_key: string }>(
      "SELECT unique_key FROM notifications WHERE unique_key LIKE 'performance:%'",
    ),
  );
  assert.equal(reachedNotifications.rows.length, 5);
  assert(
    reachedNotifications.rows.some(
      (row) =>
        row.unique_key ===
        `performance:${corporateRevenue.active_alert!.id}:META_ALCANCADA`,
    ),
  );
  await listTargets(commercialSeller, String(year), String(month));
  assert.equal(
    (
      await asUser(commercialSeller, (tx) =>
        tx.query("SELECT id FROM notifications WHERE unique_key LIKE 'performance:%'"),
      )
    ).rows.length,
    5,
  );

  await releasePerformanceAlert(commercialAdmin, formRevenue.active_alert.id);
  const afterManualRelease = await listTargets(
    commercialAdmin,
    String(year),
    String(month),
  );
  assert.equal(
    afterManualRelease.rows
      .find((row) => row.seller_id === commercialSeller.id)!
      .performance.find(
        (item) => item.segment === 'FORMATURA' && item.metric === 'FATURAMENTO',
      )?.active_alert,
    null,
  );
  assert.equal(
    afterManualRelease.rows
      .find((row) => row.seller_id === commercialSeller.id)!
      .performance.find(
        (item) => item.segment === 'FORMATURA' && item.metric === 'FATURAMENTO',
      )?.released_alert?.id,
    formRevenue.active_alert.id,
  );
  assert.equal(
    (
      await asUser(commercialSeller, (tx) =>
        tx.query("SELECT id FROM notifications WHERE unique_key LIKE 'performance:%'"),
      )
    ).rows.length,
    5,
  );
  const reactivated = await reactivatePerformanceAlert(
    commercialAdmin,
    formRevenue.active_alert.id,
  );
  assert.equal(reactivated.id, formRevenue.active_alert.id);
  const afterReactivation = await listTargets(
    commercialAdmin,
    String(year),
    String(month),
  );
  const reactivatedEvaluation = afterReactivation.rows
    .find((row) => row.seller_id === commercialSeller.id)!
    .performance.find(
      (item) => item.segment === 'FORMATURA' && item.metric === 'FATURAMENTO',
    )!;
  assert.equal(reactivatedEvaluation.active_alert?.id, formRevenue.active_alert.id);
  assert.equal(reactivatedEvaluation.released_alert, null);
  assert.equal(
    (
      await db.query(
        `SELECT id FROM performance_metric_alerts
         WHERE seller_id=$1 AND year=$2 AND month=$3
           AND segment='FORMATURA' AND metric='FATURAMENTO'`,
        [commercialSeller.id, year, month],
      )
    ).rows.length,
    1,
  );
  assert.equal(
    (
      await asUser(commercialSeller, (tx) =>
        tx.query("SELECT id FROM notifications WHERE unique_key LIKE 'performance:%'"),
      )
    ).rows.length,
    5,
  );
  await releasePerformanceAlert(commercialAdmin, formRevenue.active_alert.id);

  await asUser(commercialAdmin, (tx) =>
    tx.query(
      `UPDATE sales_target_segments
       SET revenue_target=6000,
           contracts_target=CASE WHEN segment='FORMATURA' THEN 0 ELSE NULL END
       WHERE seller_id=$1 AND year=$2 AND month=$3`,
      [commercialSeller.id, year, month],
    ),
  );
  const withoutTarget = await listTargets(
    commercialAdmin,
    String(year),
    String(month),
  );
  const finalPerformance = withoutTarget.rows.find(
    (row) => row.seller_id === commercialSeller.id,
  )!.performance;
  assert.equal(
    finalPerformance.find(
      (item) => item.segment === 'FORMATURA' && item.metric === 'CONTRATOS',
    )?.status,
    'META_NAO_DEFINIDA',
  );
  const corporateAfterRecovery = finalPerformance.find(
    (item) =>
      item.segment === 'CORPORATIVO_SOCIAL' && item.metric === 'FATURAMENTO',
  )!;
  assert.equal(corporateAfterRecovery.status, 'NO_RITMO');
  assert.equal(corporateAfterRecovery.active_alert, null);
  await listTargets(commercialAdmin, String(year - 1), String(month));
  assert.equal(
    (await listPerformanceAlerts(commercialAdmin)).some(
      (alert) => alert.year === year - 1,
    ),
    false,
  );
  await asUser(commercialAdmin, (tx) =>
    tx.query(
      `UPDATE sales_target_segments
       SET revenue_target=CASE WHEN segment='FORMATURA' THEN 2000 ELSE 2000 END,
           contracts_target=CASE WHEN segment='FORMATURA' THEN 10 ELSE NULL END
       WHERE seller_id=$1 AND year=$2 AND month=$3`,
      [commercialSeller.id, year, month],
    ),
  );
});

void test('performance engine honors disabled, calendar and exact rhythm boundaries', async () => {
  const year = 2027;
  const month = 6;
  await saveTarget(commercialAdmin, commercialSeller.id, {
    year,
    month,
    formatura: {
      adhesions_target: 10,
      contracts_target: 10,
      revenue_target: 100,
      version: null,
    },
    corporate_social: { revenue_target: 100, version: null },
  });
  const settings = await getPerformanceAlertSettings(commercialAdmin);
  await savePerformanceAlertSettings(commercialAdmin, {
    enabled: false,
    starts_on_day: 5,
    on_track_min: 90,
    attention_min: 70,
    monitors: settings.monitors.map((monitor) => ({ ...monitor, enabled: true })),
  });
  const seed = (
    await listTargets(commercialAdmin, String(year), String(month))
  ).rows.find((row) => row.seller_id === commercialSeller.id)!;
  const db = await database();
  const rowAtRhythm = (rhythm: number) => {
    const row = structuredClone(seed);
    const expected = 50;
    const attainment = (expected * rhythm) / 100;
    row.targets!.formatura.revenue.target = 100;
    row.targets!.formatura.revenue.realized = attainment;
    row.targets!.formatura.revenue.attainment = attainment;
    row.targets!.formatura.contracts!.target = 0;
    row.targets!.formatura.contracts!.realized = 0;
    row.targets!.formatura.contracts!.attainment = null;
    row.targets!.corporate_social.revenue.target = 0;
    row.targets!.corporate_social.revenue.realized = 0;
    row.targets!.corporate_social.revenue.attainment = null;
    row.performance = [];
    return row;
  };
  const statusAt = async (
    rhythm: number,
    asOf: string,
    periodYear = year,
    periodMonth = month,
  ) => {
    await db.query('DELETE FROM performance_metric_alerts');
    const evaluated = await evaluatePerformanceAlerts(
      commercialAdmin,
      [rowAtRhythm(rhythm)],
      periodYear,
      periodMonth,
      new Date(asOf),
    );
    return evaluated.get(commercialSeller.id)!.find(
      (item) =>
        item.segment === 'FORMATURA' && item.metric === 'FATURAMENTO',
    )!;
  };

  assert.equal(
    (await statusAt(10, '2027-06-15T12:00:00-03:00')).status,
    'NAO_AVALIADO',
  );
  await savePerformanceAlertSettings(commercialAdmin, {
    enabled: true,
    starts_on_day: 5,
    on_track_min: 90,
    attention_min: 70,
    monitors: settings.monitors.map((monitor) => ({ ...monitor, enabled: true })),
  });
  assert.equal(
    (await statusAt(10, '2027-06-04T12:00:00-03:00')).status,
    'NAO_AVALIADO',
  );
  assert.equal(
    (await statusAt(90, '2027-06-15T12:00:00-03:00')).status,
    'NO_RITMO',
  );
  assert.equal(
    (await statusAt(70, '2027-06-15T12:00:00-03:00')).status,
    'ATENCAO',
  );
  assert.equal(
    (await statusAt(69.9, '2027-06-15T12:00:00-03:00')).status,
    'CRITICO',
  );
  assert.equal(
    (await statusAt(10, '2027-06-15T12:00:00-03:00', 2027, 5)).status,
    'NAO_AVALIADO',
  );
  assert.equal(
    (await statusAt(10, '2027-06-15T12:00:00-03:00', 2027, 7)).status,
    'NAO_AVALIADO',
  );
  const zeroTarget = rowAtRhythm(10);
  zeroTarget.targets!.formatura.revenue.target = 0;
  zeroTarget.targets!.formatura.revenue.attainment = null;
  const zero = await evaluatePerformanceAlerts(
    commercialAdmin,
    [zeroTarget],
    year,
    month,
    new Date('2027-06-15T12:00:00-03:00'),
  );
  assert.equal(
    zero.get(commercialSeller.id)!.find(
      (item) =>
        item.segment === 'FORMATURA' && item.metric === 'FATURAMENTO',
    )!.status,
    'META_NAO_DEFINIDA',
  );
  assert.equal(
    (await statusAt(200, '2027-06-15T12:00:00-03:00')).status,
    'META_ALCANCADA',
  );
  assert.equal(
    (await statusAt(240, '2027-06-15T12:00:00-03:00')).status,
    'META_ALCANCADA',
  );
});

void test('legacy monthly target and history remain available without creating a General segment', async () => {
  await asUser(commercialAdmin, (tx) =>
    tx.query(
      `INSERT INTO sales_targets(seller_id,year,month,amount,created_by)
       VALUES($1,2028,3,9876.54,$2)`,
      [commercialSeller.id, commercialAdmin.id],
    ),
  );
  const legacy = await listTargets(commercialAdmin, '2028', '3');
  const row = legacy.rows.find(
    (item) => item.seller_id === commercialSeller.id,
  )!;
  assert.equal(row.amount, 9876.54);
  assert.equal(row.targets!.legacy_revenue_target, 9876.54);
  assert.equal(row.targets!.formatura.revenue.target, null);
  assert.equal(row.targets!.corporate_social.revenue.target, null);
  const history = await targetHistory(commercialAdmin, commercialSeller.id);
  assert(
    history.some(
      (item) =>
        item.source === 'LEGACY' && item.year === 2028 && item.month === 3,
    ),
  );
  const db = await database();
  assert.equal(
    (
      await db.query(
        `SELECT id FROM sales_targets
         WHERE seller_id=$1 AND year=2028 AND month=3 AND amount=9876.54`,
        [commercialSeller.id],
      )
    ).rows.length,
    1,
  );
  assert.equal(
    (
      await db.query(
        "SELECT id FROM sales_target_segments WHERE segment NOT IN ('FORMATURA','CORPORATIVO_SOCIAL')",
      )
    ).rows.length,
    0,
  );
  await assert.rejects(
    db.query(
      `INSERT INTO sales_target_segments(
         seller_id,year,month,segment,revenue_target,
         adhesions_target,contracts_target,created_by
       ) VALUES($1,2028,4,'GERAL',1,NULL,NULL,$2)`,
      [commercialSeller.id, commercialAdmin.id],
    ),
  );
  await saveTarget(commercialAdmin, commercialSeller.id, {
    year: 2028,
    month: 3,
    formatura: {
      adhesions_target: 2,
      contracts_target: 1,
      revenue_target: 1000,
      version: null,
    },
    corporate_social: { revenue_target: 500, version: null },
  });
  const segmented = await listTargets(commercialAdmin, '2028', '3');
  const segmentedRow = segmented.rows.find(
    (item) => item.seller_id === commercialSeller.id,
  )!;
  await archiveTargets(commercialAdmin, commercialSeller.id, {
    year: 2028,
    month: 3,
    versions: {
      formatura: segmentedRow.targets!.formatura.version!,
      corporate_social: segmentedRow.targets!.corporate_social.version!,
    },
  });
  const afterArchive = await listTargets(commercialAdmin, '2028', '3');
  const archivedRow = afterArchive.rows.find(
    (item) => item.seller_id === commercialSeller.id,
  )!;
  assert.equal(archivedRow.has_target, false);
  assert.equal(archivedRow.targets!.legacy_revenue_target, null);
  assert.equal(
    (
      await db.query(
        `SELECT id FROM sales_targets
         WHERE seller_id=$1 AND year=2028 AND month=3 AND amount=9876.54`,
        [commercialSeller.id],
      )
    ).rows.length,
    1,
  );
});

void test('realized target metrics separate Formatura from Corporativo and Social without duplicates', async () => {
  const db = await database();
  for (const area of ['FORMATURA', 'CASAMENTO', 'BATIZADO', 'ANIVERSARIO'])
    await db.query(
      'INSERT INTO profile_commercial_areas(profile_id,area) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [commercialSeller.id, area],
    );
  const sales = [
    ['Formatura', 100],
    ['Corporativo', 200],
    ['Casamento', 300],
    ['Batizado', 400],
    ['Aniversário', 500],
  ] as const;
  for (const [category, value] of sales)
    await db.query(
      `INSERT INTO appointments(
         client,category,type,starts_at,ends_at,owner_id,
         is_opportunity,opportunity_stage,opportunity_value,
         opportunity_closed_at
       ) VALUES($1,$2,'Reunião','2027-02-10T09:00:00-03:00',
                '2027-02-10T10:00:00-03:00',$3,true,'GANHO',$4,
                '2027-02-10T10:00:00-03:00')`,
      [`Venda ${category}`, category, commercialSeller.id, value],
    );
  const targets = await listTargets(commercialAdmin, '2027', '2');
  const row = targets.rows.find(
    (item) => item.seller_id === commercialSeller.id,
  )!;
  assert.equal(row.targets!.formatura.revenue.realized, 100);
  assert.equal(row.targets!.formatura.contracts!.realized, 1);
  assert.equal(row.targets!.formatura.adhesions!.realized, null);
  assert.equal(row.targets!.corporate_social.revenue.realized, 1400);
  assert.equal(row.targets!.total_revenue_realized, 1500);
  assert.equal(row.realized, 1500);
  assert.equal(targets.segment_summaries.FORMATURA.total_sold, 100);
  assert.equal(
    targets.segment_summaries.CORPORATIVO_SOCIAL.total_sold,
    1400,
  );
  assert.equal(targets.segment_summaries.GERAL.total_sold, 1500);
  assert.equal(targets.segment_summaries.FORMATURA.won_contracts, 1);
  assert.equal(
    targets.segment_summaries.CORPORATIVO_SOCIAL.won_contracts,
    4,
  );
  assert.equal(targets.segment_summaries.GERAL.won_contracts, 5);
  const report = await commercialSummary(
    commercialSeller,
    new URLSearchParams({ mode: 'month', year: '2027', month: '2' }),
  );
  assert.equal(report.total_sold, 1500);
  assert.equal(report.monthly_targets!.total_revenue_realized, 1500);
  assert.equal(report.monthly_targets!.formatura.contracts!.realized, 1);
  assert.equal(report.monthly_targets!.formatura.adhesions!.realized, null);
  assert.deepEqual(report.ranking, []);
  assert(report.sales.every((sale) => sale.owner_id === commercialSeller.id));

  await saveTarget(commercialAdmin, commercialSeller.id, {
    year: 2027,
    month: 2,
    formatura: {
      adhesions_target: 20,
      contracts_target: 10,
      revenue_target: 1000,
      version: row.targets!.formatura.version,
    },
    corporate_social: {
      revenue_target: 2000,
      version: row.targets!.corporate_social.version,
    },
  });
  const generalReport = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({
      mode: 'month',
      year: '2027',
      month: '2',
      owner: commercialSeller.id,
      group: 'GERAL',
    }),
  );
  const formaturaReport = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({
      mode: 'month',
      year: '2027',
      month: '2',
      owner: commercialSeller.id,
      group: 'FORMATURA',
    }),
  );
  const socialReport = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({
      mode: 'month',
      year: '2027',
      month: '2',
      owner: commercialSeller.id,
      group: 'CORPORATIVO_SOCIAL',
    }),
  );
  assert.equal(generalReport.total_sold, 1500);
  assert.equal(generalReport.team_target, 3000);
  assert.equal(formaturaReport.total_sold, 100);
  assert.equal(formaturaReport.team_target, 1000);
  assert.equal(formaturaReport.won_contracts, 1);
  assert(formaturaReport.sales.every((sale) => sale.category === 'Formatura'));
  assert.equal(formaturaReport.monthly_targets!.formatura.revenue.target, 1000);
  assert.equal(formaturaReport.monthly_targets!.formatura.revenue.realized, 100);
  assert.equal(formaturaReport.monthly_targets!.formatura.contracts!.target, 10);
  assert.equal(formaturaReport.monthly_targets!.formatura.contracts!.realized, 1);
  assert.equal(formaturaReport.monthly_targets!.formatura.adhesions!.realized, null);
  assert.equal(socialReport.total_sold, 1400);
  assert.equal(socialReport.team_target, 2000);
  assert.equal(socialReport.won_contracts, 4);
  assert(
    socialReport.sales.every((sale) =>
      ['Corporativo', 'Casamento', 'Batizado', 'Aniversário'].includes(
        sale.category,
      ),
    ),
  );
  assert.equal(
    formaturaReport.total_sold + socialReport.total_sold,
    generalReport.total_sold,
  );
  assert.equal(
    socialReport.monthly_targets!.corporate_social.revenue.target,
    2000,
  );
  assert.equal(
    socialReport.monthly_targets!.corporate_social.revenue.realized,
    1400,
  );
  await db.query(
    "DELETE FROM profile_commercial_areas WHERE profile_id=$1 AND area='FORMATURA'",
    [commercialSeller.id],
  );
  const rankingWithoutProfileArea = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({
      mode: 'month',
      year: '2027',
      month: '2',
      owner: commercialSeller.id,
      group: 'FORMATURA',
    }),
  );
  assert.equal(rankingWithoutProfileArea.active_sellers, 1);
  assert.equal(rankingWithoutProfileArea.ranking[0]?.seller_id, commercialSeller.id);
  await db.query(
    "INSERT INTO profile_commercial_areas(profile_id,area) VALUES($1,'FORMATURA')",
    [commercialSeller.id],
  );
  await assert.rejects(
    commercialSummary(
      commercialAdmin,
      new URLSearchParams({ mode: 'month', group: 'CASAMENTO' }),
    ),
  );
});

void test('commercial RLS blocks IDOR and forged owner changes', async () => {
  await assert.rejects(
    changeOpportunityStage(commercialOther, wonOpportunity.id, {
      stage: 'ORCAMENTO',
      value: 3000,
      reason: '',
      version: wonOpportunity.version,
    }),
    { status: 404 },
  );
  await assert.rejects(
    changeOpportunityStage(commercialSeller, wonOpportunity.id, {
      stage: 'ORCAMENTO',
      value: 3000,
      reason: '',
      version: wonOpportunity.version,
      owner_id: commercialOther.id,
    }),
  );
  await assert.rejects(
    commercialSummary(
      commercialSeller,
      new URLSearchParams({ mode: 'month', owner: commercialOther.id }),
    ),
    { status: 403 },
  );
});

void test('seller cannot rewrite or reopen a closed commercial outcome', async () => {
  await assert.rejects(
    changeOpportunityStage(commercialSeller, wonOpportunity.id, {
      stage: 'ORCAMENTO',
      value: wonOpportunity.opportunity_value,
      reason: '',
      version: wonOpportunity.version,
    }),
    { status: 403 },
  );
  await assert.rejects(
    saveAppointment(
      commercialSeller,
      {
        ...wonOpportunity,
        starts_at: new Date(wonOpportunity.starts_at).toISOString(),
        ends_at: new Date(wonOpportunity.ends_at).toISOString(),
        is_opportunity: false,
        opportunity_value: null,
        version: wonOpportunity.version,
      },
      wonOpportunity.id,
    ),
    { status: 403 },
  );
});

void test('commercial reports filter by seller, area, year, month and custom period', async () => {
  const today = dateKey();
  const common = {
    year: today.slice(0, 4),
    month: String(Number(today.slice(5, 7))),
  };
  const sellerReport = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({
      mode: 'month',
      ...common,
      owner: commercialSeller.id,
    }),
  );
  const areaReport = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({ mode: 'month', ...common, category: 'Corporativo' }),
  );
  const wrongArea = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({ mode: 'month', ...common, category: 'Casamento' }),
  );
  const yearReport = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({ mode: 'year', year: common.year }),
  );
  const customReport = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({ mode: 'custom', from: today, to: today }),
  );
  assert.equal(sellerReport.total_sold, 5000);
  assert.equal(areaReport.total_sold, 5000);
  assert.equal(wrongArea.total_sold, 0);
  assert(yearReport.total_sold >= 5000);
  assert(customReport.total_sold >= 5000);
});

void test('ranking uses target attainment, projections only cover the current open period', async () => {
  const today = dateKey();
  const current = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({
      mode: 'month',
      year: today.slice(0, 4),
      month: String(Number(today.slice(5, 7))),
    }),
  );
  const ranked = current.ranking.find(
    (row) => row.seller_id === commercialSeller.id,
  )!;
  assert.equal(Math.round(ranked.attainment!), 125);
  assert(
    current.projection !== null && current.projection >= current.total_sold,
  );
  const closed = await commercialSummary(
    commercialAdmin,
    new URLSearchParams({
      mode: 'custom',
      from: '2025-01-01',
      to: '2025-01-31',
    }),
  );
  assert.equal(closed.projection, null);
  assert.equal(closed.period.closed, true);
});

void test('database constraints independently enforce lost reason and won value', async () => {
  await assert.rejects(
    asUser(commercialSeller, (tx) =>
      tx.query(
        "UPDATE appointments SET opportunity_stage='PERDA',opportunity_loss_reason='' WHERE id=$1",
        [wonOpportunity.id],
      ),
    ),
    /valid_opportunity/,
  );
  await assert.rejects(
    asUser(commercialSeller, (tx) =>
      tx.query(
        "UPDATE appointments SET opportunity_stage='GANHO',opportunity_value=0 WHERE id=$1",
        [wonOpportunity.id],
      ),
    ),
    /valid_opportunity/,
  );
});

void test('opportunity stage, loss reason, actor and time remain auditable', async () => {
  const wonHistory = (await getAppointment(commercialAdmin, wonOpportunity.id))
    .history;
  assert(wonHistory.some((row) => row.changes.opportunity_stage));
  assert(wonHistory.some((row) => row.actor_name === commercialAdmin.name));
  const lostDetails = await getAppointment(commercialAdmin, lostOpportunity.id);
  assert.equal(lostDetails.appointment.opportunity_stage, 'PERDA');
  assert(
    lostDetails.history.some((row) => row.changes.opportunity_loss_reason),
  );
});

void test('seller commercial report is personal and does not expose ranking or team totals', async () => {
  const today = dateKey();
  const report = await commercialSummary(
    commercialSeller,
    new URLSearchParams({
      mode: 'month',
      year: today.slice(0, 4),
      month: String(Number(today.slice(5, 7))),
    }),
  );
  assert.equal(report.scope, 'PERSONAL');
  assert.equal(report.active_sellers, 0);
  assert.deepEqual(report.ranking, []);
  assert(report.sales.every((sale) => sale.owner_id === commercialSeller.id));
});

void test('ADMIN can be a commercial opportunity owner without losing administrative access', async () => {
  const opportunity = await saveAppointment(commercialAdmin, {
      ...base,
      client: 'Oportunidade sem vendedor',
      category: 'Corporativo',
      owner_id: commercialAdmin.id,
      starts_at: '2026-12-08T09:00:00-03:00',
      ends_at: '2026-12-08T10:00:00-03:00',
      is_opportunity: true,
    });
  assert.equal(opportunity.owner_id, commercialAdmin.id);
  assert.equal(opportunity.is_opportunity, true);
});

void test('seller supports multiple relational areas and can work in either assigned area', async () => {
  await saveMember(
    commercialAdmin,
    {
      name: commercialSeller.name,
      phone: commercialSeller.phone,
      email: commercialSeller.email,
      role: 'VENDEDOR',
      commercial_areas: ['CORPORATIVO', 'CASAMENTO'],
      status: 'ATIVO',
      confirmed: true,
    },
    commercialSeller.id,
  );
  commercialSeller = (await listTeam(commercialAdmin)).find(
    (person) => person.id === commercialSeller.id,
  )!;
  assert.deepEqual(
    new Set(commercialSeller.commercial_areas),
    new Set(['CORPORATIVO', 'CASAMENTO']),
  );
  const secondArea = await saveAppointment(commercialSeller, {
    ...base,
    client: 'Cliente segunda área',
    owner_id: commercialSeller.id,
    category: 'Casamento',
    starts_at: '2026-12-09T09:00:00-03:00',
    ends_at: '2026-12-09T10:00:00-03:00',
  });
  assert.equal(secondArea.category, 'Casamento');
});

void test('seller with multiple areas remains blocked from an unassigned third area', async () => {
  await assert.rejects(
    saveAppointment(commercialSeller, {
      ...base,
      owner_id: commercialSeller.id,
      category: 'Aniversário',
      starts_at: '2026-12-10T09:00:00-03:00',
      ends_at: '2026-12-10T10:00:00-03:00',
    }),
    { status: 403 },
  );
});

void test('Geral returns the consolidated allowed scope and is rejected as a forged stored category', async () => {
  const consolidated = await listAppointments(
    commercialSeller,
    new URLSearchParams(),
  );
  assert(
    consolidated.every((row) =>
      ['Corporativo', 'Casamento'].includes(row.category),
    ),
  );
  await assert.rejects(
    listAppointments(
      commercialSeller,
      new URLSearchParams({ category: 'Geral' }),
    ),
  );
});

void test('deleting an open appointment is a soft delete with an auditable actor', async () => {
  const row = await saveAppointment(commercialSeller, {
    ...base,
    client: 'Compromisso removível',
    owner_id: commercialSeller.id,
    category: 'Corporativo',
    starts_at: '2026-12-11T09:00:00-03:00',
    ends_at: '2026-12-11T10:00:00-03:00',
  });
  const deleted = await deleteAppointment(commercialSeller, row.id, {
    reason: 'Registro criado em duplicidade.',
    confirmed: true,
  });
  assert(deleted.deleted_at);
  assert.equal(deleted.deleted_by, commercialSeller.id);
  assert.equal(
    (await listAppointments(commercialSeller, new URLSearchParams())).some(
      (appointment) => appointment.id === row.id,
    ),
    false,
  );
  await assert.rejects(getAppointment(commercialSeller, row.id), {
    status: 404,
  });
  const db = await database();
  const audit = await db.query<{ changes: Record<string, unknown> }>(
    'SELECT changes FROM appointment_history WHERE appointment_id=$1 ORDER BY created_at DESC LIMIT 1',
    [row.id],
  );
  assert(audit.rows[0].changes.deleted_at);
});

void test('a won sale cannot disappear without ADMIN and a justification', async () => {
  await assert.rejects(
    deleteAppointment(commercialSeller, wonOpportunity.id, {
      reason: 'Tentativa indevida',
      confirmed: true,
    }),
    { status: 403 },
  );
  await assert.rejects(
    deleteAppointment(commercialAdmin, wonOpportunity.id, {
      reason: '',
      confirmed: true,
    }),
    { status: 400 },
  );
  const deleted = await deleteAppointment(commercialAdmin, wonOpportunity.id, {
    reason: 'Venda anulada em conferência administrativa.',
    confirmed: true,
  });
  assert.equal(deleted.deleted_at, null);
  assert(deleted.agenda_archived_at);
  assert.equal((await getOpportunity(commercialAdmin, wonOpportunity.id)).opportunity.opportunity_stage, 'GANHO');
});

void test('archiving a seller requires compatible reassignment, revokes sessions and preserves history', async () => {
  await saveMember(
    commercialAdmin,
    {
      name: commercialOther.name,
      phone: commercialOther.phone,
      email: commercialOther.email,
      role: 'VENDEDOR',
      commercial_areas: ['CASAMENTO', 'CORPORATIVO'],
      status: 'ATIVO',
      confirmed: true,
    },
    commercialOther.id,
  );
  const open = await saveAppointment(commercialAdmin, {
    ...base,
    client: 'Oportunidade a reatribuir',
    owner_id: commercialSeller.id,
    category: 'Corporativo',
    starts_at: '2026-12-12T09:00:00-03:00',
    ends_at: '2026-12-12T10:00:00-03:00',
    is_opportunity: true,
  });
  const rawSession = token();
  const db = await database();
  await db.query(
    "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
    [digest(rawSession), commercialSeller.id],
  );
  const preview = await archivePreview(commercialAdmin, commercialSeller.id);
  assert(preview.opportunities.some((item) => item.id === open.id));
  await assert.rejects(
    archiveMember(commercialAdmin, commercialSeller.id, {
      reason: 'Desligamento da equipe.',
      confirmed: true,
      reassignments: [],
    }),
    { status: 409 },
  );
  await archiveMember(commercialAdmin, commercialSeller.id, {
    reason: 'Desligamento da equipe.',
    confirmed: true,
    reassignments: preview.opportunities.map((item) => ({
      opportunity_id: item.id,
      seller_id: commercialOther.id,
    })),
  });
  assert.equal(await sessionUser(rawSession), null);
  await assert.rejects(
    saveAppointment(
      commercialSeller,
      {
        status: 'REALIZADA',
        reason: '',
        version: lostOpportunity.version,
      },
      lostOpportunity.id,
      true,
    ),
    { status: 401 },
  );
  const archived = (await listTeam(commercialAdmin)).find(
    (person) => person.id === commercialSeller.id,
  )!;
  assert.equal(archived.status, 'ARQUIVADO');
  assert.equal(archived.active, false);
  assert.equal(
    (await getAppointment(commercialAdmin, open.id)).appointment.owner_id,
    commercialOther.id,
  );
});

void test('independent opportunity supports multiple optional activities without duplicating sales', async () => {
  const deal = await saveOpportunity(commercialAdmin, {
    client:'Negociação independente QA', category:'Formatura',owner_id:commercialAdmin.id,
    opportunity_value:1200,
  });
  assert.equal(deal.record_kind,'OPPORTUNITY');
  assert.equal(deal.starts_at,null);
  const calendar = await listAppointments(commercialAdmin,new URLSearchParams());
  assert(!calendar.some(a=>a.id===deal.id));
  const activity = await saveAppointment(commercialAdmin,{
    ...base,owner_id:commercialAdmin.id,category:'Formatura',opportunity_id:deal.id,
    starts_at:'2028-03-05T09:00:00-03:00',ends_at:'2028-03-05T10:00:00-03:00',
  });
  const second = await saveAppointment(commercialAdmin,{
    ...base,owner_id:commercialAdmin.id,category:'Formatura',opportunity_id:deal.id,
    starts_at:'2028-03-06T09:00:00-03:00',ends_at:'2028-03-06T10:00:00-03:00',
  });
  assert.equal(activity.is_opportunity,false);
  assert.equal((await getOpportunity(commercialAdmin,deal.id)).activities.length,2);
  const won = await changeOpportunityStage(commercialAdmin,deal.id,{stage:'GANHO',value:1200,version:deal.version});
  assert.equal((await getAppointment(commercialAdmin,activity.id)).appointment.status,'PENDENTE');
  const beforeQuick=(await getAppointment(commercialAdmin,activity.id)).appointment;
  const quick={status:'CANCELADA',version:beforeQuick.version,reason:'Cliente remarcou'};
  await assert.rejects(saveAppointment(commercialAdmin,{...quick,reason:''},activity.id,true));
  const updated=await saveAppointment(commercialAdmin,quick,activity.id,true);
  await assert.rejects(saveAppointment(commercialAdmin,quick,activity.id,true),{status:409});
  assert.equal(updated.opportunity_id,deal.id);
  assert.equal(updated.client,beforeQuick.client);
  assert.equal(updated.notes,beforeQuick.notes);
  assert.equal((await getOpportunity(commercialAdmin,deal.id)).opportunity.version,won.version);
  assert.equal((await getAppointment(commercialAdmin,activity.id)).history[0].changes.status.after,'CANCELADA');
  await deleteAppointment(commercialAdmin,second.id,{confirmed:true});
  assert.equal((await getOpportunity(commercialAdmin,deal.id)).opportunity.opportunity_stage,'GANHO');
  const report = await commercialSummary(commercialAdmin,new URLSearchParams({mode:'year',year:dateKey().slice(0,4),owner:commercialAdmin.id}));
  assert.equal(report.sales.filter(s=>s.id===won.id).length,1);
  assert((await getOpportunity(commercialAdmin,deal.id)).history.length>=2);
});

void test('calendar can create an independent linked opportunity atomically and unlink without deleting it', async () => {
  const a=await saveAppointment(commercialAdmin,{
    ...base,owner_id:commercialAdmin.id,category:'Casamento',create_opportunity:true,opportunity_value:500,
    starts_at:'2028-04-05T09:00:00-03:00',ends_at:'2028-04-05T10:00:00-03:00',
  });
  assert(a.opportunity_id);
  assert.equal(a.is_opportunity,false);
  const edited=await saveAppointment(commercialAdmin,{
    ...a,starts_at:new Date(a.starts_at).toISOString(),ends_at:new Date(a.ends_at).toISOString(),opportunity_id:null,
  },a.id);
  assert.equal(edited.opportunity_id,null);
  assert.equal((await getOpportunity(commercialAdmin,a.opportunity_id)).opportunity.opportunity_stage,'PROSPECCAO');
});

void test('independent opportunity APIs and RLS reject foreign UUIDs and unauthorized commercial areas', async () => {
  const db=await database();
  const actor=(await db.query<Profile>(`INSERT INTO profiles(name,email,password_hash,role,commercial_area)
    VALUES('Isolated deal seller','isolated-deal@test.local','not-a-login','VENDEDOR','CASAMENTO')
    RETURNING id,name,role,active,status,commercial_area`)).rows[0];
  const deal=await saveOpportunity(commercialAdmin,{client:'Privada QA',owner_id:commercialAdmin.id,category:'Casamento'});
  await assert.rejects(getOpportunity(actor,deal.id),{status:404});
  await assert.rejects(saveOpportunity(actor,{client:'Forjado QA',owner_id:commercialAdmin.id,category:'Casamento'}),{status:403});
  await assert.rejects(saveOpportunity(actor,{client:'Área indevida',owner_id:actor.id,category:'Formatura'}),{status:403});
  await assert.rejects(saveAppointment(actor,{...base,owner_id:actor.id,opportunity_id:deal.id,
    starts_at:'2028-06-05T09:00:00-03:00',ends_at:'2028-06-05T10:00:00-03:00'}),{status:403});
  await assert.rejects(asUser(actor,tx=>tx.query(`INSERT INTO appointments(client,category,type,owner_id,starts_at,ends_at,opportunity_id)
    VALUES('UUID forjado','Casamento','Visita',$1,'2028-07-01 09:00-03','2028-07-01 10:00-03',$2)`,[actor.id,deal.id])));
  const own=await saveOpportunity(actor,{client:'Própria QA',owner_id:actor.id,category:'Casamento'});
  assert.equal((await getOpportunity(actor,own.id)).opportunity.id,own.id);
  await assert.rejects(saveOpportunity(actor,{client:'Outra QA',owner_id:actor.id,category:'Casamento',version:deal.version},deal.id),{status:404});
});

void test('changing linked appointment owner or area requires explicit compatible relinking or unlinking', async () => {
  const db=await database();
  const replacement=(await db.query<Profile>(`INSERT INTO profiles(name,email,password_hash,role,commercial_area)
    VALUES('Responsável vínculo QA','linked-owner@test.local','test-not-a-login','VENDEDOR','CASAMENTO')
    RETURNING id,name,role,active,status,commercial_area`)).rows[0];
  const deal=await saveOpportunity(commercialAdmin,{client:'Vínculo preservado QA',category:'Casamento',owner_id:commercialAdmin.id});
  const activity=await saveAppointment(commercialAdmin,{...base,category:'Casamento',owner_id:commercialAdmin.id,
    opportunity_id:deal.id,starts_at:'2029-03-01T09:00:00-03:00',ends_at:'2029-03-01T10:00:00-03:00'});
  const input={...activity,starts_at:new Date(activity.starts_at).toISOString(),ends_at:new Date(activity.ends_at).toISOString()};
  await assert.rejects(saveAppointment(commercialAdmin,{...input,owner_id:replacement.id},activity.id),{status:403});
  await assert.rejects(saveAppointment(commercialAdmin,{...input,category:'Formatura'},activity.id),{status:403});
  const unchanged=(await getAppointment(commercialAdmin,activity.id)).appointment;
  assert.equal(unchanged.owner_id,commercialAdmin.id);
  assert.equal(unchanged.category,'Casamento');
  assert.equal(unchanged.opportunity_id,deal.id);
  assert.equal(unchanged.version,activity.version);
  await assert.rejects(asUser(commercialAdmin,tx=>tx.query(
    'UPDATE appointments SET owner_id=$1 WHERE id=$2',[replacement.id,activity.id])));
  await assert.rejects(asUser(commercialAdmin,tx=>tx.query(
    "UPDATE appointments SET category='Formatura' WHERE id=$1",[activity.id])));
  const unlinked=await saveAppointment(commercialAdmin,{...input,opportunity_id:null,owner_id:replacement.id},activity.id);
  assert.equal(unlinked.owner_id,replacement.id);
  assert.equal(unlinked.opportunity_id,null);
  const preserved=(await getOpportunity(commercialAdmin,deal.id)).opportunity;
  assert.equal(preserved.owner_id,commercialAdmin.id);
  assert.equal(preserved.category,'Casamento');
  assert.equal(preserved.version,deal.version);
});

void test('BI dashboard counts independent deals once, includes commercial ADMINs and separates creation, closure and activity dates', async () => {
  const db=await database();
  const people:Profile[]=[];
  for(const role of ['ADMIN','VENDEDOR','VENDEDOR']){
    people.push((await db.query<Profile>(`INSERT INTO profiles(name,email,password_hash,role,commercial_area)
      VALUES($1,$2,'test-fixture-not-a-login',$3,'CASAMENTO') RETURNING id,name,role,active,status,commercial_area`,
      [`BI ${role}`,`${token()}@bi.test`,role])).rows[0]);
  }
  const [manager,agent,third]=people;
  const adminDeal=await saveOpportunity(manager,{client:'Admin comercial BI',category:'Casamento',owner_id:manager.id,opportunity_value:100});
  const sellerDeal=await saveOpportunity(agent,{client:'Vendedor BI',category:'Casamento',owner_id:agent.id,opportunity_value:200});
  const openDeal=await saveOpportunity(agent,{client:'Aberta BI',category:'Casamento',owner_id:agent.id,opportunity_value:50});
  await changeOpportunityStage(manager,adminDeal.id,{stage:'GANHO',value:100,version:adminDeal.version});
  await changeOpportunityStage(agent,sellerDeal.id,{stage:'GANHO',value:200,version:sellerDeal.version});
  await db.query(`UPDATE appointments SET created_at='2026-08-20 12:00-03',opportunity_closed_at='2026-09-02 12:00-03' WHERE id=$1`,[adminDeal.id]);
  await db.query(`UPDATE appointments SET created_at='2026-09-01 12:00-03',opportunity_closed_at='2026-09-03 12:00-03' WHERE id=$1`,[sellerDeal.id]);
  await db.query(`UPDATE appointments SET created_at='2026-09-02 12:00-03',updated_at='2026-09-02 12:00-03' WHERE id=$1`,[openDeal.id]);
  for(const day of ['20','21'])await saveAppointment(agent,{...base,owner_id:agent.id,category:'Casamento',opportunity_id:sellerDeal.id,
    starts_at:`2026-09-${day}T09:00:00-03:00`,ends_at:`2026-09-${day}T10:00:00-03:00`});
  await saveTarget(manager,agent.id,{year:2026,month:9,
    formatura:{adhesions_target:10,contracts_target:3,revenue_target:300,version:null},corporate_social:{revenue_target:200,version:null}});
  const query=new URLSearchParams({from:'2026-09-01',to:'2026-09-30'});
  // Owner slice gives deterministic assertions independent of previous fixtures.
  const personal=await commercialDashboard(manager,new URLSearchParams({...Object.fromEntries(query),scope:'personal'}));
  assert.equal(personal.totals.created,0);
  assert.equal(personal.totals.won,1);
  assert.equal(personal.totals.won_value,100);
  assert.equal(personal.owners[0].id,manager.id);
  const own=await commercialDashboard(agent,query);
  assert.equal(own.totals.created,2);
  assert.equal(own.totals.open,1);
  assert.equal(own.totals.won,1);
  assert.equal(own.totals.activities,2);
  assert.equal(own.totals.won_value,200);
  assert.equal(own.totals.conversion,100);
  assert.equal(own.totals.target,500);
  assert.deepEqual(own.owners,[]);
  assert(own.stale.every(d=>d.owner===agent.name));
  assert.equal(own.timeline[0].created,2);
  assert.equal(own.timeline[0].won,1);
  assert.equal(own.timeline[0].activities,2);
  assert(own.target_segments.every(t=>t.seller_id===agent.id));
  await assert.rejects(commercialDashboard(agent,new URLSearchParams({...Object.fromEntries(query),owner:manager.id})),{status:403});
  const empty=await commercialDashboard(third,query);
  assert.equal(empty.totals.created,0);
  assert.equal(empty.totals.won,0);
  assert.equal(empty.totals.target,null);
  assert.equal(empty.totals.conversion,null);
  const disallowed=await commercialDashboard(agent,new URLSearchParams({...Object.fromEntries(query),category:'Formatura'}));
  assert.equal(disallowed.totals.won_value,0);
  const category=await commercialDashboard(agent,new URLSearchParams({...Object.fromEntries(query),category:'Casamento'}));
  assert.equal(category.totals.target,null);
  const stage=await commercialDashboard(agent,new URLSearchParams({...Object.fromEntries(query),stage:'GANHO'}));
  assert.equal(stage.totals.created,1);
  assert.equal(stage.totals.activities,2);
  assert.equal(stage.totals.target,null);
  const opened=await commercialDashboard(agent,new URLSearchParams({...Object.fromEntries(query),status:'OPEN'}));
  assert.equal(opened.totals.open,1);
  assert.equal(opened.totals.won,0);
  await assert.rejects(commercialDashboard(agent,new URLSearchParams({from:'2026-10-01',to:'2026-09-01'})));
  const team=await commercialDashboard(manager,query);
  assert(team.owners.some(p=>p.id===manager.id&&p.won===1));
  assert.equal(team.owners.reduce((sum,p)=>sum+p.value,0),team.totals.won_value);
});

void test('Meu Dia calendar query includes today and future pending activities while preserving seller isolation', async () => {
  const db=await database();
  const actor=(await db.query<Profile>(`INSERT INTO profiles(name,email,password_hash,role,commercial_area)
    VALUES('Meu Dia QA','my-day@test.local','test-not-a-login','VENDEDOR','CASAMENTO')
    RETURNING id,name,role,active,status,commercial_area`)).rows[0];
  const today=dateKey();
  const nextDate=new Date(`${today}T12:00:00-03:00`);nextDate.setUTCDate(nextDate.getUTCDate()+2);
  const future=dateKey(nextDate);
  const current=await saveAppointment(actor,{...base,owner_id:actor.id,category:'Casamento',
    starts_at:`${today}T09:00:00-03:00`,ends_at:`${today}T10:00:00-03:00`});
  const next=await saveAppointment(actor,{...base,owner_id:actor.id,category:'Casamento',type:'Reunião',
    starts_at:`${future}T09:00:00-03:00`,ends_at:`${future}T10:00:00-03:00`});
  const opportunity=await saveOpportunity(actor,{client:'Sem agenda QA',owner_id:actor.id,category:'Casamento'});
  const personal=await listAppointments(actor,new URLSearchParams());
  assert.deepEqual(new Set(personal.map(a=>a.id)),new Set([current.id,next.id]));
  assert(personal.every(a=>a.owner_id===actor.id && a.status==='PENDENTE'));
  assert(!personal.some(a=>a.id===opportunity.id));
  const team=await listAppointments(commercialAdmin,new URLSearchParams());
  assert(team.some(a=>a.id===current.id));
  assert(team.some(a=>a.id===next.id));
  assert(!team.some(a=>a.id===opportunity.id));
  await deleteAppointment(actor,next.id,{confirmed:true});
  assert(!(await listAppointments(actor,new URLSearchParams())).some(a=>a.id===next.id));
});

void test('excluir oportunidade independente desvincula atividades sem apagar Agenda e guarda auditoria', async () => {
  const deal = await saveOpportunity(seller, {
    client: 'Teste excluir negócio',owner_id:seller.id,category:'Casamento',opportunity_value:850,
  });
  const activity = await saveAppointment(seller, {
    ...base,owner_id:seller.id,category:'Casamento',opportunity_id:deal.id,
    starts_at:'2032-04-01T09:00:00-03:00',ends_at:'2032-04-01T10:00:00-03:00',
  });
  await assert.rejects(deleteOpportunity(other,deal.id,{confirmed:true,version:deal.version}),{status:404});
  await assert.rejects(deleteOpportunity(seller,deal.id,{confirmed:true,version:deal.version+1}),{status:409});
  const result = await deleteOpportunity(seller,deal.id,{confirmed:true,version:deal.version,reason:'Cadastro duplicado'});
  assert.equal(result.ok,true);
  const retained = (await getAppointment(seller,activity.id)).appointment;
  assert.equal(retained.opportunity_id,null);
  assert.equal(retained.status,'PENDENTE');
  await assert.rejects(getOpportunity(seller,deal.id),{status:404});
  assert(!(await listAppointments(seller,new URLSearchParams({opportunity:'true'}))).some(a=>a.id===deal.id));
  const db = await database();
  const archived = (await db.query<{deleted_at:string|null;deleted_by:string}>(
    'SELECT deleted_at,deleted_by FROM appointments WHERE id=$1',[deal.id])).rows[0];
  assert(archived.deleted_at);
  assert.equal(archived.deleted_by,seller.id);
  const audit = (await db.query<{action:string;changes:Record<string,unknown>}>(
    "SELECT action,changes FROM appointment_history WHERE appointment_id=$1 AND action='Excluiu o compromisso'",[deal.id])).rows;
  assert.equal(audit.length,1);
  assert('deleted_at' in audit[0].changes);
});

void test('somente ADMIN pode excluir negócio fechado e GANHO exige justificativa', async () => {
  const deal = await saveOpportunity(seller,{
    client:'Ganho bloqueado QA',owner_id:seller.id,category:'Casamento',opportunity_value:1200,
  });
  const won = await changeOpportunityStage(commercialAdmin,deal.id,{stage:'GANHO',value:1200,version:deal.version});
  await assert.rejects(deleteOpportunity(seller,deal.id,{confirmed:true,version:won.version,reason:'Erro'}),{status:403});
  await assert.rejects(deleteOpportunity(commercialAdmin,deal.id,{confirmed:true,version:won.version,reason:''}),{status:400});
  await deleteOpportunity(commercialAdmin,deal.id,{confirmed:true,version:won.version,reason:'Venda lançada em duplicidade'});
  await assert.rejects(getOpportunity(commercialAdmin,deal.id),{status:404});
});

void test('excluir do Funil registro legado preserva compromisso original na Agenda', async () => {
  const legacy = await saveAppointment(commercialAdmin,{
    ...base,owner_id:seller.id,category:'Casamento',is_opportunity:true,opportunity_value:550,
    starts_at:'2032-05-02T09:00:00-03:00',ends_at:'2032-05-02T10:00:00-03:00',
  });
  assert.equal(legacy.record_kind,'APPOINTMENT');
  const outcome = await deleteOpportunity(commercialAdmin,legacy.id,{confirmed:true,version:legacy.version});
  assert.equal(outcome.agenda_preservada,true);
  const kept = (await getAppointment(commercialAdmin,legacy.id)).appointment;
  assert.equal(kept.is_opportunity,false);
  assert.equal(kept.record_kind,'APPOINTMENT');
  assert.equal(kept.opportunity_stage,null);
  assert((await listAppointments(commercialAdmin,new URLSearchParams())).some(a=>a.id===legacy.id));
  assert(!(await listAppointments(commercialAdmin,new URLSearchParams({opportunity:'true'}))).some(a=>a.id===legacy.id));
});

void test('filtro do Funil usa data de criação em Brasília e limites inclusivos', () => {
  const records = [
    { id: 'anterior', created_at: '2026-11-01T02:59:59Z' },
    { id: 'inicio', created_at: '2026-11-01T03:00:00Z' },
    { id: 'segunda', created_at: '2026-11-16T03:00:00Z' },
    { id: 'quarta', created_at: '2026-11-18T15:00:00Z' },
    { id: 'domingo', created_at: '2026-11-23T02:59:59Z' },
    { id: 'fim', created_at: '2026-12-01T02:59:59Z' },
    { id: 'proximo', created_at: '2026-12-01T03:00:00Z' },
  ];
  const ids = (mode: 'all'|'today'|'week'|'month'|'custom',
    dates = { from: '', to: '' }) =>
      filterFunnelByCreatedAt(records, mode, dates, '2026-11-18').map(r => r.id);
  assert.deepEqual(ids('all'), records.map(r => r.id));
  assert.deepEqual(ids('month'), ['inicio','segunda','quarta','domingo','fim']);
  assert.deepEqual(ids('week'), ['segunda','quarta','domingo']);
  assert.deepEqual(ids('today'), ['quarta']);
  assert.deepEqual(ids('custom', { from: '2026-11-01', to: '2026-11-01' }), ['inicio']);
  assert.deepEqual(ids('custom', { from: '2026-11-18', to: '' }), ['quarta','domingo','fim','proximo']);
  assert.deepEqual(ids('custom', { from: '', to: '2026-11-01' }), ['anterior','inicio']);
  assert.deepEqual(ids('custom', { from: '2026-12-01', to: '2026-11-01' }), []);
  assert.deepEqual(funnelCreatedRange('week', undefined, '2026-11-18'),
    { from: '2026-11-16', to: '2026-11-22' });
  assert.deepEqual(funnelCreatedRange('month', undefined, '2026-12-01'),
    { from: '2026-12-01', to: '2026-12-31' });
});

void test('metas mensais permitem só Corporativo, só Formatura e edições independentes',async()=>{
  const db=await database();
  const person=(await db.query<Profile>(
    `INSERT INTO profiles(name,email,password_hash,role,commercial_area)
     VALUES('Metas independentes QA','targets-independent@test.local','not-a-login','VENDEDOR','CASAMENTO')
     RETURNING id,name,role,active,status,commercial_area`)).rows[0];
  await saveTarget(commercialAdmin,person.id,{year:2034,month:3,corporate_social:{revenue_target:15000,version:null}});
  let row=(await listTargets(commercialAdmin,'2034','3')).rows.find(r=>r.seller_id===person.id)!;
  assert.equal(row.targets!.formatura.revenue.target,null);
  assert.equal(row.targets!.corporate_social.revenue.target,15000);
  await saveTarget(commercialAdmin,person.id,{year:2034,month:3,formatura:{
    adhesions_target:5,contracts_target:2,revenue_target:2000,version:null,
  }});
  row=(await listTargets(commercialAdmin,'2034','3')).rows.find(r=>r.seller_id===person.id)!;
  assert.equal(row.targets!.corporate_social.revenue.target,15000);
  assert.equal(row.targets!.formatura.revenue.target,2000);
  await assert.rejects(saveTarget(commercialAdmin,person.id,{year:2034,month:3}),/Selecione/);
  await assert.rejects(saveTarget(person,person.id,{year:2034,month:3,corporate_social:{revenue_target:10}}),{status:403});

  const only=(await db.query<Profile>(
    `INSERT INTO profiles(name,email,password_hash,role,commercial_area)
     VALUES('Formatura única QA','targets-form-only@test.local','not-a-login','VENDEDOR','FORMATURA')
     RETURNING id,name,role,active,status,commercial_area`)).rows[0];
  await saveTarget(commercialAdmin,only.id,{year:2034,month:4,
    formatura:{adhesions_target:1,contracts_target:2,revenue_target:3}});
  const onlyRow=(await listTargets(commercialAdmin,'2034','4')).rows.find(r=>r.seller_id===only.id)!;
  assert.equal(onlyRow.targets!.corporate_social.revenue.target,null);
  assert.equal((await archiveTargets(commercialAdmin,only.id,{year:2034,month:4,
    versions:{formatura:onlyRow.targets!.formatura.version!}})).archived,1);
});

void test('filtro de categorias aceita várias e combina com intervalo sem mudar permissão',()=>{
  const rows=[
    {category:'Casamento',created_at:'2026-11-18T09:00:00Z'},
    {category:'Corporativo',created_at:'2026-11-18T09:00:00Z'},
    {category:'Formatura',created_at:'2026-11-18T09:00:00Z'},
    {category:'Casamento',created_at:'2026-10-18T09:00:00Z'},
  ];
  const period=filterFunnelByCreatedAt(rows,'month',undefined,'2026-11-18');
  assert.equal(filterFunnelByAreas(period,[]).length,3);
  assert.deepEqual(filterFunnelByAreas(period,['Casamento','Corporativo']).map(x=>x.category),
    ['Casamento','Corporativo']);
  assert.equal(filterFunnelByAreas(period,['Formatura']).length,1);
  assert.equal(filterFunnelByAreas(period,['Batizado']).length,0);
});

void test('metas semanais são auditadas, editadas por ADMIN e lidas apenas no escopo autorizado',async()=>{
  const db=await database();
  const person=(await db.query<Profile>(
    `INSERT INTO profiles(name,email,password_hash,role,commercial_area)
     VALUES('Semana QA','weekly-goals@test.local','not-a-login','VENDEDOR','CASAMENTO')
     RETURNING id,name,role,active,status,commercial_area`)).rows[0];
  await assert.rejects(saveWeeklyTargets(person,person.id,{week_start:'2032-06-07',corporate_social:{revenue_target:5}}),{status:403});
  await assert.rejects(saveWeeklyTargets(commercialAdmin,person.id,{week_start:'2032-06-08',corporate_social:{revenue_target:5}}));
  await saveWeeklyTargets(commercialAdmin,person.id,{week_start:'2032-06-07',corporate_social:{revenue_target:5000}});
  let actual=await listWeeklyTargets(commercialAdmin,person.id,'2032-06-07');
  assert.equal(actual.rows.length,1);
  assert.equal(actual.rows[0].revenue_target,5000);
  assert.equal(actual.realized.corporate_social,0);
  await saveWeeklyTargets(commercialAdmin,person.id,{week_start:'2032-06-07',formatura:{
    adhesions_target:2,contracts_target:1,revenue_target:3000,
  }});
  actual=await listWeeklyTargets(commercialAdmin,person.id,'2032-06-07');
  assert.equal(actual.rows.length,2);
  assert.equal(actual.rows.find(x=>x.segment==='CORPORATIVO_SOCIAL')!.revenue_target,5000);
  const corporate=actual.rows.find(x=>x.segment==='CORPORATIVO_SOCIAL')!;
  await assert.rejects(saveWeeklyTargets(commercialAdmin,person.id,{week_start:'2032-06-07',
    corporate_social:{revenue_target:100,version:corporate.version+1}}),{status:409});
  const audit=(await db.query<{id:string}>(
    'SELECT id FROM sales_target_week_history WHERE seller_id=$1',[person.id])).rows;
  assert(audit.length>=2);
  assert.deepEqual(await listWeeklyTargets(person,person.id,'2032-06-07'),actual);
  await assert.rejects(listWeeklyTargets(person,seller.id,'2032-06-07'),{status:403});
});

void test('realizado semanal do vendedor agrupa ganhos pela data de fechamento em Brasília', async () => {
  const db = await database();
  const manager = (await db.query<Profile>(
    `INSERT INTO profiles(name,email,password_hash,role)
     VALUES('Admin de desempenho semanal','weekly-manager@test.local','not-a-login','ADMIN')
     RETURNING id,name,role,active,status,commercial_area`,
  )).rows[0];
  const person = (await db.query<Profile>(
    `INSERT INTO profiles(name,email,password_hash,role,commercial_area)
     VALUES('Desempenho semanal QA','weekly-progress@test.local','not-a-login','VENDEDOR','FORMATURA')
     RETURNING id,name,role,active,status,commercial_area`,
  )).rows[0];
  for (const area of ['FORMATURA', 'CASAMENTO'])
    await db.query('INSERT INTO profile_commercial_areas(profile_id,area) VALUES($1,$2) ON CONFLICT DO NOTHING', [person.id, area]);
  const deals = [
    { category: 'Formatura', value: 100, closed: '2032-06-07T03:00:00Z' },
    { category: 'Casamento', value: 200, closed: '2032-06-14T02:59:59Z' },
    { category: 'Formatura', value: 300, closed: '2032-06-14T03:00:00Z' },
    { category: 'Formatura', value: 400, closed: null },
  ];
  for (const { category, value, closed } of deals) {
    const deal = await saveOpportunity(manager, {
      client: `Ganho semanal QA ${value}`, category, owner_id: person.id, opportunity_value: value,
    });
    if (!closed) continue;
    await changeOpportunityStage(manager, deal.id, { stage: 'GANHO', value, version: deal.version });
    await db.query('UPDATE appointments SET opportunity_closed_at=$1 WHERE id=$2', [closed, deal.id]);
  }
  const current = await listWeeklyTargets(person, person.id, '2032-06-07');
  const next = await listWeeklyTargets(person, person.id, '2032-06-14');
  assert.deepEqual(current.realized, { formatura: 100, corporate_social: 200, formatura_contracts: 1 });
  assert.deepEqual(next.realized, { formatura: 300, corporate_social: 0, formatura_contracts: 1 });
});

void test('login de revisão só é habilitado no PGlite local e nunca em produção',()=>{
  const env={
    NODE_ENV:'development',
    MASTER_REVIEW_DEMO:'true',
    REVIEW_DEMO_PASSWORD: 'x'.repeat(43),
    REVIEW_DEMO_ADMIN_EMAIL:'admin@example.invalid',
    REVIEW_DEMO_SELLER_EMAIL:'seller@example.invalid',
    DATABASE_URL:'',
    PGLITE_PATH:'C:\\Users\\Teste\\AppData\\MasterStudioReportsReview20261125',
    APP_URL:'http://127.0.0.1:3100',
  } as NodeJS.ProcessEnv;
  assert.equal(isLocalReviewDemo(env),true);
  assert.equal(isLocalReviewDemo({...env,NODE_ENV:'production'}),false);
  assert.equal(isLocalReviewDemo({...env,DATABASE_URL:'postgresql://example.invalid'}),false);
  assert.equal(isLocalReviewDemo({...env,MASTER_REVIEW_DEMO:'false'}),false);
  assert.equal(isLocalReviewDemo({...env,REVIEW_DEMO_PASSWORD:''}),false);
  assert.equal(isLocalReviewDemo({...env,PGLITE_PATH:'C:\\Prod\\database'}),false);
  assert.equal(isLocalReviewDemo({...env,APP_URL:'https://example.com'}),false);
});

void test('redesign mantém menu completo e quatro atalhos móveis com Mais',async()=>{
  const workspace=await readFile('components/master/workspace.tsx','utf8');
  const css=await readFile('app/workspace-refresh.css','utf8');
  assert.match(workspace,/ADMINISTRAÇÃO/);
  assert.match(workspace,/MEU TRABALHO/);
  assert.match(workspace,/MobileMoreTrigger/);
  assert.match(workspace,/setOpenMobile\(true\)/);
  assert.match(css,/grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/);
  assert.match(css,/\.pipeline-board/);
  assert.match(css,/overflow-x: auto/);
  assert.match(css,/@media \(max-width: 395px\)/);
});

void test('atenção interna troca de semana no domingo e detecta 7 dias sem movimento',()=>{
  const sunday=attentionWeek(new Date('2026-11-22T15:00:00Z'));
  assert.equal(sunday.start,'2026-11-23');
  assert.equal(sunday.end,'2026-11-30');
  assert.equal(sunday.sunday,true);
  const monday=attentionWeek(new Date('2026-11-23T15:00:00Z'));
  assert.equal(monday.start,'2026-11-23');
  assert.equal(monday.sunday,false);
  assert.equal(inactiveOpportunityDays('2026-11-10T15:00:00Z',new Date('2026-11-18T15:00:00Z')),8);
});

void test('atenção interna respeita o escopo do vendedor e a visão de administração',async()=>{
  const now=new Date('2026-11-23T15:00:00Z');
  const sellerSummary=await getAttentionSummary(seller,now);
  assert.equal(sellerSummary.week_start,'2026-11-23');
  assert.equal(sellerSummary.week_end,'2026-11-29');
  assert.equal(sellerSummary.sellers_without_agenda,0);
  assert(Array.isArray(sellerSummary.opportunities));
  const adminSummary=await getAttentionSummary(admin,now);
  assert(adminSummary.sellers_without_agenda>=0);
  assert(adminSummary.weekly_appointments>=0);
  assert(adminSummary.at_risk_total>=sellerSummary.at_risk_total);
});

void test('tela de metas revela apenas uma área por vez e não mistura alertas',async()=>{
  const source=await readFile('components/master/team-performance.tsx','utf8');
  assert.match(source,/activeView === 'resumo'/);
  assert.match(source,/activeView === 'metas'/);
  assert.match(source,/activeView === 'alertas'/);
  assert.match(source,/performance-mode-tabs/);
  assert.match(source,/Formatura<\/span>/);
  assert.match(source,/Corporativo \/ Social<\/span>/);
  const css=await readFile('app/ux-simplify.css','utf8');
  assert.match(css,/target-segment-options label/);
  assert.match(css,/flex-direction: row !important/);
  assert.match(css,/attention-center/);
});

void test('Master Studio separa rotinas, relatórios e metas em modos distintos',async()=>{
  const [shell,home,funnel,goals,reports,css]=await Promise.all(['components/master/workspace.tsx','components/master/dashboard.tsx','components/master/funnel.tsx','components/master/team-performance.tsx','components/master/sales.tsx','app/master-studio.css'].map(path=>readFile(path,'utf8')));
  assert.match(shell,/workspace-v4/);
  assert.match(shell,/Minhas metas/);
  assert.match(home,/day-hub-grid/);
  assert.match(home,/AttentionCenter/);
  assert.match(funnel,/view==='board'/);
  assert.match(funnel,/v4-deals-list/);
  assert.match(goals,/goalPeriod==='monthly'/);
  assert.match(goals,/goalPeriod==='weekly'/);
  assert.match(reports,/reportView==='records'/);
  assert.match(css,/\.day-hub-grid/);
});

void test('relatório diário usa os limites de Brasília, inclusive após meia-noite UTC',async()=>{
  const db=await database();
  const deal=await saveOpportunity(commercialAdmin,{
    client:'QA limite Brasília',
    category:'Corporativo',
    owner_id:commercialAdmin.id,
    opportunity_value:777,
  });
  await changeOpportunityStage(commercialAdmin,deal.id,{stage:'GANHO',value:777,reason:'',version:deal.version});
  await db.query("UPDATE appointments SET opportunity_closed_at='2035-06-15T01:30:00Z' WHERE id=$1",[deal.id]);
  const prior=await commercialSummary(commercialAdmin,new URLSearchParams({
    mode:'custom',from:'2035-06-14',to:'2035-06-14',q:'QA limite Brasília',
  }));
  const next=await commercialSummary(commercialAdmin,new URLSearchParams({
    mode:'custom',from:'2035-06-15',to:'2035-06-15',q:'QA limite Brasília',
  }));
  assert.equal(prior.total_sold,777);
  assert.equal(next.total_sold,0);
});
