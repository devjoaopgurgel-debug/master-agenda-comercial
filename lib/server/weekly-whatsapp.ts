import { z } from 'zod';
import { asUser, database } from './db';
import { addDays, dateKey, type Profile } from '../domain';
import { HttpError } from './security';
import { isLocalReviewDemo } from '../review-demo';

const preferencesSchema=z.object({
  phone_e164:z.string().regex(/^\+[1-9][0-9]{7,14}$/, 'Use o DDI, por exemplo +5584999999999.'),
  enabled:z.boolean(),
  consent:z.boolean(),
}).strict().refine(x=>!x.enabled||x.consent,'Confirme que você autoriza o lembrete por WhatsApp.');

export type WeeklyWhatsappPreference = {
  phone_e164:string;enabled:boolean;consent_at:string|null;
};

export async function getWeeklyWhatsappPreference(user:Profile){
  return asUser(user, async tx=>(await tx.query<WeeklyWhatsappPreference>(
    'SELECT phone_e164,enabled,consent_at FROM whatsapp_weekly_agenda_preferences WHERE user_id=$1',
    [user.id])).rows[0]??null);
}

export async function saveWeeklyWhatsappPreference(user:Profile,input:unknown){
  const data=preferencesSchema.parse(input);
  if (user.role!=='VENDEDOR')
    throw new HttpError(403,'O lembrete semanal é destinado a vendedores.');
  return asUser(user,async tx=>{
    await tx.query(
      `INSERT INTO whatsapp_weekly_agenda_preferences(user_id,phone_e164,enabled,consent_at)
       VALUES($1,$2,$3,CASE WHEN $3 THEN now() ELSE NULL END)
       ON CONFLICT(user_id) DO UPDATE SET
         phone_e164=excluded.phone_e164,enabled=excluded.enabled,consent_at=excluded.consent_at`,
      [user.id,data.phone_e164,data.enabled]);
    return {enabled:data.enabled};
  });
}


/**
 * Pré-visualização demonstrativa; NÃO faz chamadas HTTP nem representa entrega real.
 * O envio de produção utiliza um modelo de mensagem aprovado pela Meta,
 * cujo texto definitivo depende da configuração do provedor.
 */
export function buildWeeklyAgendaDemoMessage(
  name:string,
  today=dateKey(),
  baseUrl='http://127.0.0.1:3100',
){
  const weekday=new Date(`${today}T12:00:00Z`).getUTCDay();
  const monday=addDays(today,weekday===0 ? 1 : 8-weekday);
  const sunday=addDays(monday,6);
  const displayDate=(value:string)=>value.split('-').reverse().join('/');
  return {
    week_start:monday,
    week_end:sunday,
    message:`Olá, ${name}! 👋

Lembrete da Master Agenda: organize os compromissos da semana de ${displayDate(monday)} a ${displayDate(sunday)}.

Abra sua agenda: ${baseUrl}/agenda

Prévia demonstrativa: o texto final precisa corresponder ao modelo aprovado para WhatsApp Business.`,
  };
}

export async function simulateWeeklyAgendaReminder(user:Profile,now=new Date()){
  if(!isLocalReviewDemo())
    throw new HttpError(404,'O simulador existe somente na versão DEMO local.');
  if(user.role!=='VENDEDOR')
    throw new HttpError(403,'Entre como VENDEDOR DEMO para simular o lembrete.');
  const preference=await getWeeklyWhatsappPreference(user);
  if(!preference?.enabled||!preference.consent_at)
    throw new HttpError(400,'Ative o lembrete, marque o consentimento e salve as preferências antes de testar.');
  const result=buildWeeklyAgendaDemoMessage(user.name,dateKey(now),process.env.APP_URL);
  return {
    ...result,
    simulated:true as const,
    sent:false as const,
    recipient_masked:`••••${preference.phone_e164.slice(-4)}`,
    notice:'SIMULAÇÃO CONCLUÍDA. Nenhuma mensagem foi enviada ao WhatsApp e nenhuma API externa foi acionada.',
  };
}

/**
 * Executado somente em domingo, pelo cron autenticado.
 * O envio é OFF por padrão e exige opt-in e template previamente aprovado.
 * A chave única por vendedor/semana evita alertas repetidos no mesmo domingo.
 */
export async function processWeeklyWhatsappReminders(now=new Date()){
  if(process.env.WHATSAPP_WEEKLY_ENABLED!=='true')
    return {enabled:false,sent:0,failed:0,reason:'Envio desativado por padrão.'};
  const phoneId=process.env.WHATSAPP_PHONE_NUMBER_ID;
  const token=process.env.WHATSAPP_ACCESS_TOKEN;
  const template=process.env.WHATSAPP_TEMPLATE_NAME;
  const version=process.env.WHATSAPP_GRAPH_VERSION;
  const appUrl=process.env.WHATSAPP_APP_URL;
  if(!phoneId||!token||!template||!version||!appUrl)
    return {enabled:false,sent:0,failed:0,reason:'Integração do WhatsApp não configurada.'};
  if(!/^v\d+\.\d+$/.test(version)||!/^[a-z0-9_]+$/.test(template))
    throw new HttpError(500,'Configuração do provedor WhatsApp inválida.');
  const today=dateKey(now);
  if(new Date(`${today}T12:00:00Z`).getUTCDay()!==0)
    return {enabled:true,sent:0,failed:0,reason:'Os alertas só são enviados no domingo.'};
  const monday=addDays(today,1);
  const sunday=addDays(monday,6);
  const db=await database();
  const people=(await db.query<{user_id:string;phone_e164:string;name:string}>(
    `SELECT w.user_id,w.phone_e164,p.name FROM whatsapp_weekly_agenda_preferences w
     JOIN profiles p ON p.id=w.user_id
     WHERE w.enabled=true AND w.consent_at IS NOT NULL AND p.role='VENDEDOR'
       AND p.active=true AND p.status='ATIVO'`)).rows;
  let sent=0,failed=0;
  for(const person of people){
    // A reserva é atômica e impede uma segunda tentativa inadvertida.
    const reserved=(await db.query<{id:string}>(
      `INSERT INTO whatsapp_weekly_agenda_deliveries(user_id,week_start,status)
       VALUES($1,$2::date,'PENDING') ON CONFLICT(user_id,week_start)
       DO NOTHING RETURNING id`,[person.user_id,monday])).rows[0];
    if(!reserved)continue;
    try{
      const response=await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`,{
        method:'POST',
        headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
        body:JSON.stringify({
          messaging_product:'whatsapp',
          to:person.phone_e164.slice(1),
          type:'template',
          template:{
            name:template,
            language:{code:'pt_BR'},
            components:[{
              type:'body',
              parameters:[
                {type:'text',text:person.name.slice(0,80)},
                {type:'text',text:monday.split('-').reverse().join('/')},
                {type:'text',text:sunday.split('-').reverse().join('/')},
                {type:'text',text:appUrl.slice(0,300)},
              ],
            }],
          },
        }),
        signal:AbortSignal.timeout(15000),
      });
      if(!response.ok)throw new Error(`WhatsApp HTTP ${response.status}`);
      const payload=await response.json() as {messages?:Array<{id?:string}>};
      await db.query(
        `UPDATE whatsapp_weekly_agenda_deliveries
         SET status='SENT',sent_at=now(),provider_message_id=$2 WHERE id=$1`,
        [reserved.id,payload.messages?.[0]?.id??null]);
      sent++;
    }catch(err){
      // Não expor token, número ou resposta bruta do provedor nos logs.
      const status=err instanceof Error&&err.message.startsWith('WhatsApp HTTP ')
        ?err.message:'Falha de conexão com o provedor';
      await db.query(
        `UPDATE whatsapp_weekly_agenda_deliveries SET status='FAILED',last_error=$2 WHERE id=$1`,
        [reserved.id,status]);
      failed++;
    }
  }
  return {enabled:true,sent,failed,week_start:monday};
}
