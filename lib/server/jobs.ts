import { database } from './db';
import { syncEvent } from './google';
import type { Appointment } from '../domain';
export async function materializeReminders(userId?:string){const db=await database();await db.query(`INSERT INTO notifications(user_id,appointment_id,title,body,unique_key)
 SELECT a.owner_id,a.id,a.type||' · '||a.client,'Seu compromisso começa às '||to_char(a.starts_at AT TIME ZONE 'America/Sao_Paulo','HH24:MI')||'.',a.id::text||':'||a.owner_id::text||':'||a.version::text||':'||minutes::text
 FROM appointments a JOIN profiles p ON p.id=a.owner_id CROSS JOIN LATERAL unnest(a.reminder_minutes) minutes
 WHERE a.status='PENDENTE' AND p.active AND a.starts_at>=now() AND a.starts_at-make_interval(mins=>minutes)<=now() AND ($1::uuid IS NULL OR a.owner_id=$1)
 ON CONFLICT(unique_key) DO NOTHING`,[userId||null]);}
export async function processJobs(){const db=await database();await materializeReminders();let completed=0,failed=0;
 for(let i=0;i<20;i++){
  const job=await db.transaction(async tx=>(await tx.query<{id:string;appointment_id:string;user_id:string;action:string;attempts:number}>(`UPDATE integration_jobs SET locked_at=now() WHERE id=(SELECT id FROM integration_jobs WHERE completed_at IS NULL AND available_at<=now() AND (locked_at IS NULL OR locked_at<now()-interval '5 minutes') AND attempts<8 ORDER BY available_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`)).rows[0]);
  if(!job)break;
  try{const appointment=(await db.query<Appointment>('SELECT * FROM appointments WHERE id=$1',[job.appointment_id])).rows[0];if(appointment)await syncEvent(appointment,job.user_id,job.action==='delete');await db.query('UPDATE integration_jobs SET completed_at=now(),locked_at=NULL,last_error=NULL WHERE id=$1',[job.id]);completed++;}
  catch{await db.query("UPDATE integration_jobs SET attempts=attempts+1,locked_at=NULL,last_error='Falha na sincronização Google. Verifique a conexão.',available_at=now()+($2||' seconds')::interval WHERE id=$1",[job.id,String(Math.min(3600,60*2**job.attempts))]);failed++;}
 }
 if(process.env.SMTP_HOST){const nodemailer=await import('nodemailer');const transport=nodemailer.createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||587),secure:process.env.SMTP_PORT==='465',auth:process.env.SMTP_USER?{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD}:undefined,connectionTimeout:10000});
  for(let i=0;i<10;i++){const mail=await db.transaction(async tx=>(await tx.query<{id:string;recipient:string;subject:string;body:string}>(`UPDATE mail_outbox SET available_at=now()+interval '5 minutes',attempts=attempts+1 WHERE id=(SELECT id FROM mail_outbox WHERE sent_at IS NULL AND available_at<=now() AND attempts<5 ORDER BY available_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`)).rows[0]);if(!mail)break;try{await transport.sendMail({from:process.env.SMTP_FROM,to:mail.recipient,subject:mail.subject,text:mail.body,messageId:`<${mail.id}@master-agenda>`});await db.query('UPDATE mail_outbox SET sent_at=now(),body=$2,last_error=NULL WHERE id=$1',[mail.id,'Mensagem entregue.']);}catch{await db.query("UPDATE mail_outbox SET last_error='Falha no envio SMTP.' WHERE id=$1",[mail.id]);}}
 }
 await db.exec("DELETE FROM sessions WHERE expires_at<now(); DELETE FROM oauth_states WHERE expires_at<now(); DELETE FROM auth_attempts WHERE expires_at<now(); DELETE FROM password_resets WHERE expires_at<now()-interval '1 day'");
 return {completed,failed};
}
