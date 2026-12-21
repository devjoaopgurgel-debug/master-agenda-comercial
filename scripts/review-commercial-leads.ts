/**
 * Local-only visual rehearsal of commercial leads. A fresh PGlite directory
 * is used on each execution, with no remote database or integration.
 * Run: pnpm.cmd exec tsx scripts/review-commercial-leads.ts
 */
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { seedCommercialLeadFixtures } from '../tests/fixtures/commercial-leads';

const port = '3101';
const folder = await mkdtemp(path.join(tmpdir(), 'master-commercial-preview-'));
const env = {
  ...process.env,
  DATABASE_URL: '',
  DATABASE_PROVIDER: '',
  NETLIFY: '',
  VERCEL: '',
  SMTP_HOST: '',
  PGLITE_PATH: folder,
  APP_URL: 'http://127.0.0.1:' + port,
  LEADS_LOCAL_PREVIEW: '1',
  NEXT_TELEMETRY_DISABLED: '1',
};
Object.assign(process.env, env, { NODE_ENV: 'test' });

const { database, closeDatabase } = await import('../lib/server/db');
const { hashPassword } = await import('../lib/server/security');
const db = await database();
for (const file of (await readdir('db/migrations'))
  .filter((f) => f.endsWith('.sql'))
  .sort())
  await db.transaction(async (tx) =>
    tx.exec(await readFile('db/migrations/' + file, 'utf8')),
  );

const password = await hashPassword('Somente-PrevIa-Ficticia-21!');
const people = Object.fromEntries(
  await Promise.all(
    (
      [
        ['owner', 'ADMIN'],
        ['supervisor', 'ADMIN'],
        ['seller', 'VENDEDOR'],
        ['secondSeller', 'VENDEDOR'],
      ] as const
    ).map(async ([name, role]) => {
      const {
        rows: [profile],
      } = await db.query<{ id: string }>(
        `INSERT INTO public.profiles(name,email,password_hash,role,commercial_area)
       VALUES($1,$2,$3,$4,CASE WHEN $4='VENDEDOR' THEN 'CASAMENTO' END) RETURNING id`,
        [
          'Revisão ' + name,
          name.toLowerCase() + '@preview.example',
          password,
          role,
        ],
      );
      return [name, profile.id];
    }),
  ),
) as Record<'owner' | 'supervisor' | 'seller' | 'secondSeller', string>;
await db.query(
  `INSERT INTO master_internal.special_access(profile_id,access_kind)
  VALUES($1,'TECHNICAL_OWNER')`,
  [people.owner],
);
// The technical owner has no commercial mapping in this fixture. Reuse that
// identity for the unverified event, without introducing a fifth preview user.
await seedCommercialLeadFixtures(
  db,
  { ...people, admin: people.owner },
  new Date(),
  true,
);
await closeDatabase();
console.log('Prévia comercial isolada: http://127.0.0.1:' + port);
console.log('Banco fictício separado: ' + folder);
const nextBin = path.join(
  process.cwd(),
  'node_modules',
  'next',
  'dist',
  'bin',
  'next',
);
const result = spawnSync(
  process.execPath,
  [nextBin, 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', port],
  {
    stdio: 'inherit',
    env: { ...env, NODE_ENV: 'development' },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 0;
