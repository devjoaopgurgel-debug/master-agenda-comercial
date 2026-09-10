import type { PGlite as PGliteType } from '@electric-sql/pglite';
import { Pool } from 'pg';
import { getConnectionString } from '@netlify/database';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import type { Profile } from '../domain';
export interface Db { query<T=Record<string,unknown>>(sql:string,params?:unknown[]):Promise<{rows:T[]}>; exec(sql:string):Promise<unknown>; transaction<T>(callback:(tx:Db)=>Promise<T>):Promise<T> }
const globalDb=globalThis as unknown as {masterDb?:Promise<Db>;masterClose?:()=>Promise<void>};
function secureSslMode(connectionString:string|undefined){
 if(!connectionString)return undefined;
 return connectionString.replace(/([?&])sslmode=(?:prefer|require|verify-ca)(?=&|$)/i,'$1sslmode=verify-full');
}
export async function database():Promise<Db>{
 if(!globalDb.masterDb)globalDb.masterDb=(async()=>{
   const hosted=process.env.DATABASE_PROVIDER==='netlify'||process.env.NETLIFY==='true';
   const connectionString=secureSslMode(process.env.DATABASE_URL||(hosted?getConnectionString():undefined));
   if(connectionString){
     const pool=new Pool({connectionString,max:3,connectionTimeoutMillis:15000,idleTimeoutMillis:10000,allowExitOnIdle:true});
     globalDb.masterClose=()=>pool.end();
     const adapt=(client:Pick<Pool,'query'>):Db=>({query:async<T>(sql:string,params:unknown[]=[])=>({rows:(await client.query(sql,params)).rows as T[]}),exec:async(sql)=>client.query(sql),transaction:async()=>{throw new Error('Transação aninhada não suportada.');}});
     return {...adapt(pool),transaction:async<T>(fn:(tx:Db)=>Promise<T>)=>{const client=await pool.connect();try{await client.query('BEGIN');const value=await fn(adapt(client));await client.query('COMMIT');return value;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}};
   }
   if(hosted||(process.env.DEMO_MODE!=='true'&&process.env.NODE_ENV!=='test'))throw new Error('Configure PostgreSQL persistente antes de utilizar o sistema.');
   const {PGlite}=await import('@electric-sql/pglite');
   const location=process.env.PGLITE_PATH||path.resolve('data/master-demo');
   if(location!==':memory:')await mkdir(path.dirname(path.resolve(/* turbopackIgnore: true */ location)),{recursive:true});
   const pg=new PGlite(location===':memory:'?undefined:location);
   await pg.waitReady;
   globalDb.masterClose=()=>pg.close();
   const adapt=(client:Pick<PGliteType,'query'|'exec'>):Db=>({query:async<T>(sql:string,params:unknown[]=[])=>({rows:(await client.query<T>(sql,params)).rows}),exec:sql=>client.exec(sql),transaction:async()=>{throw new Error('Transação aninhada não suportada.');}});
   return {...adapt(pg),transaction:<T>(fn:(tx:Db)=>Promise<T>)=>pg.transaction(tx=>fn(adapt(tx)))};
 })();
 return globalDb.masterDb;
}
export async function closeDatabase(){await globalDb.masterClose?.();delete globalDb.masterDb;delete globalDb.masterClose;}
export async function asUser<T>(user:Profile,fn:(tx:Db)=>Promise<T>,lock=false):Promise<T>{
 const db=await database(); return db.transaction(async tx=>{
   // Serialize scheduling changes to make overlap checks atomic across requests.
   if(lock)await tx.exec('LOCK TABLE appointments IN SHARE ROW EXCLUSIVE MODE');
   await tx.query("SELECT set_config('app.user_id',$1,true),set_config('app.role',$2,true)",[user.id,user.role]);
   await tx.exec('SET LOCAL ROLE master_app');
   return fn(tx);
 });
}
