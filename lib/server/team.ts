import { z } from 'zod';
import { asUser,database } from './db';
import { requireAdmin } from './auth';
import { hashPassword,HttpError } from './security';
import type { Profile } from '../domain';
export async function listTeam(user:Profile){return asUser(user,async tx=>(await tx.query<Profile>('SELECT id,name,email,role,active,demo,created_at FROM profiles ORDER BY name')).rows);}
export async function saveMember(user:Profile,input:unknown,id?:string){requireAdmin(user);const data=z.object({name:z.string().trim().min(2).max(100),email:z.email().max(250).transform(s=>s.toLowerCase()),role:z.enum(['ADMIN','VENDEDOR']),active:z.boolean().default(true),password:z.string().min(12,'A senha deve ter pelo menos 12 caracteres.').max(256).optional()}).parse(input);
 if(id===user.id&&(!data.active||data.role!=='ADMIN'))throw new HttpError(400,'Você não pode remover seu próprio acesso administrativo.');
 const db=await database();if(id){z.uuid().parse(id);await db.transaction(async tx=>{await tx.query('UPDATE profiles SET name=$1,email=$2,role=$3,active=$4 WHERE id=$5',[data.name,data.email,data.role,data.active,id]);await tx.query('DELETE FROM sessions WHERE user_id=$1',[id]);});}
 else{if(!data.password)throw new HttpError(400,'Informe uma senha inicial com pelo menos 12 caracteres.');await db.query('INSERT INTO profiles(name,email,password_hash,role,active,demo) VALUES($1,$2,$3,$4,$5,$6)',[data.name,data.email,await hashPassword(data.password),data.role,data.active,user.demo]);}return {ok:true};
}
