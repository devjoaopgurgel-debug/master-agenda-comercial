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
  const technical = await getSpecialCapabilities(owner);
  assert.deepEqual(technical, [
    'leads:read',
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
  assert.deepEqual(await getSpecialCapabilities(supervisor), [
    'leads:read',
    'leads:self-service',
  ]);
  assert.deepEqual(await getSpecialCapabilities(seller), []);
  assert.deepEqual(await getSpecialCapabilities(admin), []);
  await assert.rejects(requireSpecialCapability(owner, 'leads:self-service'), {
    status: 403,
  });
  await assert.rejects(
    requireSpecialCapability(supervisor, 'technical:settings'),
    { status: 403 },
  );
  await assert.rejects(requireSpecialCapability(seller, 'leads:read'), {
    status: 403,
  });
  await assert.rejects(requireSpecialCapability(admin, 'technical:settings'), {
    status: 403,
  });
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

void test('a supervisão mantém recuperação própria sem expor a identidade à gestão de outros ADMINs', async () => {
  await assert.rejects(
    saveMember(
      admin,
      {
        name: supervisor.name,
        email: 'alterado@fixture.test',
        phone: supervisor.phone,
        role: 'ADMIN',
        status: 'ATIVO',
        confirmed: true,
      },
      supervisor.id,
    ),
    { status: 403 },
  );
  await assert.rejects(
    (await database()).query('UPDATE profiles SET email=$1 WHERE id=$2', [
      'alterado@fixture.test',
      supervisor.id,
    ]),
    { code: '42501' },
  );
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
    await getSpecialCapabilities((await sessionUser(logged.raw))!),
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
    await getSpecialCapabilities((await sessionUser(invited.raw))!),
    [],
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
  assert.deepEqual(await getSpecialCapabilities(owner), []);
  await assert.rejects(revokeSessions(supervisor, owner.id), { status: 403 });
});
