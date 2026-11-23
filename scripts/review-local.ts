/**
 * Ambiente isolado de revisão. Não usa DATABASE_URL, Supabase, SMTP ou WhatsApp.
 * Uso: npx.cmd --yes pnpm@10 exec tsx scripts/review-local.ts
 */
import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { REVIEW_DEMO_EMAILS, REVIEW_DEMO_PASSWORD } from '../lib/review-demo';

const reviewPath=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.master-agenda'),
  'MasterAgendaReview20261123');
// Variáveis vazias, mas definidas: impedem carregar o DATABASE_URL do .env.local.
process.env.DATABASE_URL='';
process.env.DATABASE_PROVIDER='';
process.env.NETLIFY='';
process.env.PGLITE_PATH=reviewPath;
process.env.SMTP_HOST='';
process.env.APP_URL='http://127.0.0.1:3100';
Object.assign(process.env,{NODE_ENV:'test'});

const {database,closeDatabase}=await import('../lib/server/db');
const {hashPassword}=await import('../lib/server/security');
const {saveOpportunity}=await import('../lib/server/opportunities');
const {saveTarget}=await import('../lib/server/commercial');
const {saveWeeklyTargets}=await import('../lib/server/weekly-targets');
const {addDays,dateKey}=await import('../lib/domain');

const db=await database();
await db.exec(
  'CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())');
for(const name of (await readdir('db/migrations')).filter(s=>s.endsWith('.sql')).sort()){
  if(!(await db.query('SELECT name FROM schema_migrations WHERE name=$1',[name])).rows.length){
    await db.transaction(async tx=>{
      await tx.exec(await readFile(`db/migrations/${name}`,'utf8'));
      await tx.query('INSERT INTO schema_migrations(name) VALUES($1)',[name]);
    });
    console.log('Migração local:',name);
  }
}
const adminPassword=REVIEW_DEMO_PASSWORD;
const sellerPassword=REVIEW_DEMO_PASSWORD;
const adminEmail=REVIEW_DEMO_EMAILS.ADMIN;
const sellerEmail=REVIEW_DEMO_EMAILS.VENDEDOR;

const adminId=(await db.query<{id:string}>(`
 INSERT INTO profiles(name,email,password_hash,role,active,status,commercial_area)
 VALUES('Admin Revisão',$1,$2,'ADMIN',true,'ATIVO',NULL)
 ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash,active=true,status='ATIVO',
   role='ADMIN',commercial_area=NULL RETURNING id`,
 [adminEmail,await hashPassword(adminPassword)])).rows[0].id;
const sellerId=(await db.query<{id:string}>(`
 INSERT INTO profiles(name,email,password_hash,role,active,status,commercial_area)
 VALUES('Vendedor Revisão',$1,$2,'VENDEDOR',true,'ATIVO','CASAMENTO')
 ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash,active=true,status='ATIVO',
   role='VENDEDOR',commercial_area='CASAMENTO' RETURNING id`,
 [sellerEmail,await hashPassword(sellerPassword)])).rows[0].id;
const admin=(await db.query<import('../lib/domain').Profile>(
 'SELECT * FROM profiles WHERE id=$1',[adminId])).rows[0];

const examples=[
  {client:'Exemplo casamento - Lara',category:'Casamento',owner_id:sellerId,opportunity_value:7500},
  {client:'Exemplo corporativo - Empresa Azul',category:'Corporativo',owner_id:adminId,opportunity_value:13000},
  {client:'Exemplo formatura - Turma 2027',category:'Formatura',owner_id:adminId,opportunity_value:22000},
];
for(const item of examples){
  const exists=(await db.query<{id:string}>(
    'SELECT id FROM appointments WHERE client=$1 AND deleted_at IS NULL',[item.client])).rows[0];
  if(!exists) await saveOpportunity(admin,item);
}
// Exemplo isolado para testar avisos de venda parada, sem mexer em registros reais.
const staleClient='DEMO - negociação parada há 10 dias';
const staleExists=(await db.query<{id:string}>(
  'SELECT id FROM appointments WHERE client=$1 AND deleted_at IS NULL',[staleClient])).rows[0];
if(!staleExists){
  await saveOpportunity(admin,{
    client:staleClient,
    category:'Casamento',
    owner_id:sellerId,
    opportunity_value:8900,
  });
  await db.query(
    `UPDATE appointments SET updated_at=now()-interval '10 days'
     WHERE client=$1 AND owner_id=$2`,
    [staleClient,sellerId],
  );
}
const today=dateKey();
const year=Number(today.slice(0,4)),month=Number(today.slice(5,7));
const monthly=(await db.query<{id:string}>(
  'SELECT id FROM sales_target_segments WHERE seller_id=$1 AND year=$2 AND month=$3 AND archived_at IS NULL',
  [sellerId,year,month])).rows;
if(!monthly.length)
  await saveTarget(admin,sellerId,{
    year,month,corporate_social:{revenue_target:15000,version:null},
  });
const day=new Date(`${today}T12:00:00-03:00`).getUTCDay();
const monday=addDays(today,-((day+6)%7));
const weekly=(await db.query<{id:string}>(
  'SELECT id FROM sales_target_weeks WHERE seller_id=$1 AND week_start=$2::date',
  [sellerId,monday])).rows;
if(!weekly.length)
  await saveWeeklyTargets(admin,sellerId,{
    week_start:monday,corporate_social:{revenue_target:4000,version:null},
  });
// O mesmo fluxo de autenticação da tela é verificado antes de abrir o DEMO.
const { authenticate } = await import('../lib/server/auth');
for (const role of ['ADMIN','VENDEDOR'] as const) {
  const logged = await authenticate({
    email: REVIEW_DEMO_EMAILS[role],
    password: REVIEW_DEMO_PASSWORD,
    remember: false,
  });
  if (!logged.raw || !logged.redirect) throw new Error('Acesso DEMO inválido.');
}
// Confirma que as duas atenções aparecem com o vendedor fictício.
const { getAttentionSummary }=await import('../lib/server/attention');
const demoSeller=(await db.query<import('../lib/domain').Profile>(
  'SELECT * FROM profiles WHERE id=$1',[sellerId])).rows[0];
const attention=await getAttentionSummary(demoSeller);
if(attention.at_risk_total<1)
  throw new Error('A DEMO deveria ter uma negociação parada para conferir os avisos.');
await closeDatabase();

console.log('\n======== MASTER AGENDA - REVISÃO LOCAL ========');
console.log('Site: http://127.0.0.1:3100');
console.log('No login, clique em ENTRAR COMO ADMIN DEMO ou VENDEDOR DEMO.');
console.log('ADMIN:',adminEmail,'| Senha:',adminPassword);
console.log('VENDEDOR:',sellerEmail,'| Senha:',sellerPassword);
console.log('Dados fictícios em:',reviewPath);
console.log('Banco isolado, sem conexão com Supabase ou integrações externas.');
console.log('Para parar: Ctrl+C\n');

if (process.argv.includes('--setup-only')) {
  console.log('Base de revisão local criada com sucesso (sem servidor web).');
  process.exit(0);
}

const env={...process.env,NODE_ENV:'development',
 MASTER_REVIEW_DEMO:'true',NEXT_PUBLIC_MASTER_REVIEW_DEMO:'true',
 DATABASE_URL:'',DATABASE_PROVIDER:'',NETLIFY:'',PGLITE_PATH:reviewPath,
SMTP_HOST:'',APP_URL:'http://127.0.0.1:3100'};
const nextBin=path.join(process.cwd(),'node_modules','next','dist','bin','next');
const result=spawnSync(process.execPath,
  [nextBin,'dev','--hostname','127.0.0.1','--port','3100'],
  {stdio:'inherit',env:env as NodeJS.ProcessEnv});
if(result.error)throw result.error;
process.exitCode=result.status??0;
