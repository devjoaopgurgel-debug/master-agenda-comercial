import { z } from 'zod';
import { asUser,database } from './db';
import { requireAdmin } from './auth';
import { hashPassword,HttpError } from './security';
import type { Profile } from '../domain';
export async function listTeam(user:Profile){return asUser(user,async tx=>(await tx.query<Profile>('SELECT id,name,email,role,active,demo,created_at FROM profiles ORDER BY name')).rows);}
export async function saveMember(user:Profile,input:unknown,id?:string){requireAdmin(user);const data=z.object({name:z.string().trim().min(2).max(100),email:z.email().max(250).transform(s=>s.toLowerCase()),role:z.enum(['ADMIN','VENDEDOR']),active:z.boolean().default(true),password:z.string().min(12,'A senha deve ter pelo menos 12 caracteres.').max(256).optional()}).parse(input);
 if(id===user.id&&(!data.active||data.role!=='ADMIN'))throw new HttpError(400,'Você não pode remover seu próprio acesso administrativo.');
 if(id)z.uuid().parse(id);
 if(!id&&!data.password)throw new HttpError(400,'Informe uma senha inicial com pelo menos 12 caracteres.');
 const passwordHash=data.password?await hashPassword(data.password):null;
 const db=await database();
 return db.transaction(async tx=>{
  let target=id;const changed:Record<string,unknown>={};
  if(id){
   const previous=(await tx.query<Profile>('SELECT id,name,email,role,active FROM profiles WHERE id=$1 FOR UPDATE',[id])).rows[0];
   if(!previous)throw new HttpError(404,'Pessoa não encontrada.');
   for(const key of ['name','email','role','active'] as const)if(previous[key]!==data[key])changed[key]={before:previous[key],after:data[key]};
   if(passwordHash)changed.password={changed:true};
   await tx.query('UPDATE profiles SET name=$1,email=$2,role=$3,active=$4,password_hash=coalesce($5,password_hash) WHERE id=$6',[data.name,data.email,data.role,data.active,passwordHash,id]);
   if(passwordHash||previous.role!==data.role||previous.active!==data.active||previous.email!==data.email)await tx.query('DELETE FROM sessions WHERE user_id=$1',[id]);
  }else{
   target=(await tx.query<{id:string}>('INSERT INTO profiles(name,email,password_hash,role,active,demo) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[data.name,data.email,passwordHash,data.role,data.active,user.demo])).rows[0].id;
   Object.assign(changed,{created:true,name:data.name,role:data.role,active:data.active});
  }
  if(Object.keys(changed).length)await tx.query('INSERT INTO team_history(user_id,actor_id,changes) VALUES($1,$2,$3)',[target,user.id,JSON.stringify(changed)]);
  return {ok:true};
 });
}
