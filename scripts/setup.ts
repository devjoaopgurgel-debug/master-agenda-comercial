import { loadEnvFile } from 'node:process';
import { readFile, readdir } from 'node:fs/promises';
import { closeDatabase, database } from '../lib/server/db';
try {
  loadEnvFile('.env.local');
} catch {
  /* Environment may be provided by the host. */
}
const db = await database();
await db.exec(
  'CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())',
);
for (const name of (await readdir('db/migrations'))
  .filter((s) => s.endsWith('.sql'))
  .sort()) {
  if (
    !(
      await db.query('SELECT name FROM schema_migrations WHERE name=$1', [name])
    ).rows.length
  ) {
    await db.transaction(async (tx) => {
      await tx.exec(await readFile(`db/migrations/${name}`, 'utf8'));
      await tx.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
    });
    console.log('Migration aplicada:', name);
  }
}
console.log('Banco preparado.');
await closeDatabase();
