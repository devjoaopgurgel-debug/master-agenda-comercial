import { loadEnvFile } from 'node:process';
import { readFile,readdir } from 'node:fs/promises';
import { database } from '../lib/server/db';
import { hashPassword } from '../lib/server/security';
import { seedDemo } from './seed';
try { loadEnvFile('.env.local'); } catch { /* Environment may be provided by the host. */ }
const db=await database();
await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())');
for(const name of (await readdir('db/migrations')).filter(s=>s.endsWith('.sql')).sort()){
 if(!(await db.query('SELECT name FROM schema_migrations WHERE name=$1',[name])).rows.length){await db.transaction(async tx=>{await tx.exec(await readFile(`db/migrations/${name}`,'utf8'));await tx.query('INSERT INTO schema_migrations(name) VALUES($1)',[name]);});console.log('Migration aplicada:',name);}
}
if(process.env.DEMO_MODE==='true')await seedDemo(db);
else if(!(await db.query('SELECT id FROM profiles LIMIT 1')).rows.length){
 const email=process.env.INITIAL_ADMIN_EMAIL;const password=process.env.INITIAL_ADMIN_PASSWORD;
 if(!email||!password||password.length<12)throw new Error('Defina INITIAL_ADMIN_EMAIL e INITIAL_ADMIN_PASSWORD (12+ caracteres) no ambiente local para criar Georginia.');
 await db.query("INSERT INTO profiles(name,email,password_hash,role) VALUES('Georginia',$1,$2,'ADMIN')",[email.toLowerCase(),await hashPassword(password)]);
}
console.log('Banco preparado.');process.exit(0);
