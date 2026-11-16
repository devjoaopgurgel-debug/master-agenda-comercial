import { z } from 'zod';
import { CATEGORIES, OPPORTUNITY_STAGES, dateKey, type Appointment, type Profile } from '../domain';
import { asUser } from './db';
import { HttpError } from './security';

const filtersSchema=z.object({
  from:z.iso.date(),to:z.iso.date(),owner:z.uuid().optional(),
  scope:z.enum(['team','personal']).default('team'),category:z.enum(CATEGORIES).optional(),
  stage:z.enum(OPPORTUNITY_STAGES).optional(),status:z.enum(['OPEN','WON','LOST']).optional(),
}).strict().refine(v=>v.from<=v.to && (Date.parse(v.to)-Date.parse(v.from))/86400000<=1850,
  'Selecione um período válido de até cinco anos.');

export async function commercialDashboard(user:Profile, params:URLSearchParams) {
  const filters=filtersSchema.parse(Object.fromEntries(params.entries()));
  if(user.role!=='ADMIN' && filters.owner && filters.owner!==user.id)
    throw new HttpError(403,'Você só pode consultar seu próprio desempenho.');
  const owner=user.role!=='ADMIN'||filters.scope==='personal'?user.id:filters.owner;
  const start=`${filters.from}T00:00:00-03:00`;
  const endDate=new Date(`${filters.to}T12:00:00-03:00`);endDate.setUTCDate(endDate.getUTCDate()+1);
  const end=`${dateKey(endDate)}T00:00:00-03:00`;
  return asUser(user,async tx=>{
    const values:unknown[]=[start,end];
    const conditions=['a.deleted_at IS NULL'];
    const add=(condition:string,value:unknown)=>{values.push(value);conditions.push(condition.replaceAll('?',`$${values.length}`));};
    if(owner)add('a.owner_id=?',owner);
    if(filters.category)add('a.category=?',filters.category);
    const baseConditions=conditions.join(' AND ');
    const commercialConditions:string[]=[];
    if(filters.stage){values.push(filters.stage);commercialConditions.push(`a.opportunity_stage=$${values.length}`);}
    if(filters.status==='OPEN')commercialConditions.push("a.opportunity_stage NOT IN ('GANHO','PERDA')");
    if(filters.status==='WON')commercialConditions.push("a.opportunity_stage='GANHO'");
    if(filters.status==='LOST')commercialConditions.push("a.opportunity_stage='PERDA'");
    const deals=(await tx.query<Appointment>(`SELECT a.id,a.client,a.category,a.owner_id,a.created_at,a.updated_at,
        a.opportunity_stage,a.opportunity_closed_at,a.opportunity_value::float8 AS opportunity_value,p.name AS owner_name
      FROM appointments a JOIN profiles p ON p.id=a.owner_id
      WHERE ${baseConditions} AND a.is_opportunity
        ${commercialConditions.length?'AND '+commercialConditions.join(' AND '):''}
        AND (a.created_at >= $1::timestamptz AND a.created_at < $2::timestamptz
          OR a.opportunity_closed_at >= $1::timestamptz AND a.opportunity_closed_at < $2::timestamptz)
      ORDER BY a.updated_at DESC,a.id`,values)).rows;
    // Activity filters never count a linked appointment as an opportunity.
    const activityConditions=[baseConditions,"a.record_kind='APPOINTMENT'",'a.agenda_archived_at IS NULL',
      'a.starts_at >= $1::timestamptz','a.starts_at < $2::timestamptz'];
    if(commercialConditions.length)activityConditions.push(`(a.is_opportunity AND ${commercialConditions.join(' AND ')}
      OR EXISTS(SELECT 1 FROM appointments o WHERE o.id=a.opportunity_id AND o.deleted_at IS NULL
        AND ${commercialConditions.join(' AND ').replaceAll('a.','o.')}))`);
    const activities=(await tx.query<Appointment>(`SELECT a.id,a.starts_at,a.owner_id,a.type,a.status
      FROM appointments a WHERE ${activityConditions.join(' AND ')}`,values)).rows;
    const inPeriod=(date:string|null)=>date!==null&&new Date(date)>=new Date(start)&&new Date(date)<new Date(end);
    const created=deals.filter(d=>inPeriod(d.created_at));
    const won=deals.filter(d=>d.opportunity_stage==='GANHO'&&inPeriod(d.opportunity_closed_at));
    const lost=deals.filter(d=>d.opportunity_stage==='PERDA'&&inPeriod(d.opportunity_closed_at));
    const open=created.filter(d=>!['GANHO','PERDA'].includes(d.opportunity_stage || ''));
    const sum=(rows:Appointment[])=>rows.reduce((total,d)=>total+Number(d.opportunity_value || 0),0);
    const timeline=new Map<string,{month:string;created:number;won:number;activities:number}>();
    const cursor=new Date(`${filters.from.slice(0,7)}-01T12:00:00-03:00`);
    while(dateKey(cursor).slice(0,7)<=filters.to.slice(0,7)){
      const month=dateKey(cursor).slice(0,7);timeline.set(month,{month,created:0,won:0,activities:0});cursor.setUTCMonth(cursor.getUTCMonth()+1);
    }
    created.forEach(d=>{const bucket=timeline.get(dateKey(new Date(d.created_at)).slice(0,7));if(bucket)bucket.created++;});
    won.forEach(d=>{const bucket=timeline.get(dateKey(new Date(d.opportunity_closed_at!)).slice(0,7));if(bucket)bucket.won++;});
    activities.forEach(d=>{const bucket=timeline.get(dateKey(new Date(d.starts_at)).slice(0,7));if(bucket)bucket.activities++;});
    const people=new Map<string,{id:string;name:string;created:number;won:number;lost:number;value:number}>();
    const createdIds=new Set(created.map(d=>d.id));
    const wonIds=new Set(won.map(d=>d.id));
    const lostIds=new Set(lost.map(d=>d.id));
    deals.forEach(d=>{
      const row=people.get(d.owner_id)||{id:d.owner_id,name:d.owner_name,created:0,won:0,lost:0,value:0};
      if(createdIds.has(d.id))row.created++;
      if(wonIds.has(d.id)){row.won++;row.value+=Number(d.opportunity_value||0);}
      if(lostIds.has(d.id))row.lost++;
      people.set(d.owner_id,row);
    });
    type Target={seller_id:string;year:number;month:number;segment:string;amount:number;name:string};
    const targets=(await tx.query<Target>(`SELECT t.seller_id,t.year,t.month,t.segment,t.revenue_target::float8 AS amount,p.name
      FROM sales_target_segments t JOIN profiles p ON p.id=t.seller_id
      WHERE t.archived_at IS NULL AND make_date(t.year,t.month,1)<$2::timestamptz::date
        AND make_date(t.year,t.month,1)+interval '1 month'>$1::timestamptz::date
        AND ($3::uuid IS NULL OR t.seller_id=$3)`,[start,end,owner||null])).rows;
    const legacy=(await tx.query<Target>(`SELECT t.seller_id,t.year,t.month,'LEGACY' AS segment,t.amount::float8 AS amount,p.name
      FROM sales_targets t JOIN profiles p ON p.id=t.seller_id
      WHERE make_date(t.year,t.month,1)<$2::timestamptz::date
        AND make_date(t.year,t.month,1)+interval '1 month'>$1::timestamptz::date
        AND ($3::uuid IS NULL OR t.seller_id=$3)
        AND NOT EXISTS(SELECT 1 FROM sales_target_segments s WHERE s.seller_id=t.seller_id AND s.year=t.year AND s.month=t.month)
        AND NOT EXISTS(SELECT 1 FROM sales_target_segment_history h WHERE h.seller_id=t.seller_id AND h.year=t.year AND h.month=t.month)`,[start,end,owner||null])).rows;
    // A social-area slice has no individual-area target. Never attribute the
    // entire Corporativo/Social target to one of its four constituent areas.
    const targetAvailable=!filters.stage&&!filters.status&&(!filters.category||filters.category==='Formatura');
    const selectedTargets=targetAvailable?[...targets,...(!filters.category?legacy:[])].filter(t=>!filters.category||t.segment==='FORMATURA'):[];
    const targetTotal=selectedTargets.reduce((total,t)=>{
      const first=new Date(Date.UTC(t.year,t.month-1,1));
      const next=new Date(Date.UTC(t.year,t.month,1));
      const lo=Math.max(first.getTime(),Date.parse(filters.from));
      const hi=Math.min(next.getTime(),Date.parse(filters.to)+86400000);
      return total+Number(t.amount)*Math.max(0,hi-lo)/(next.getTime()-first.getTime());
    },0);
    const cutoff=Date.now()-14*86400000;
    return {
      filters:{...filters,owner:owner||null},
      totals:{created:created.length,open:open.length,won:won.length,lost:lost.length,
        conversion:won.length+lost.length?won.length/(won.length+lost.length)*100:null,
        won_value:sum(won),pipeline_value:sum(open),activities:activities.length,
        target:targetAvailable&&selectedTargets.length?targetTotal:null},
      timeline:[...timeline.values()],
      stages:OPPORTUNITY_STAGES.map(stage=>({stage,count:created.filter(d=>d.opportunity_stage===stage).length})),
      distribution:[{status:'Abertas',count:open.length},{status:'Ganhas',count:created.filter(d=>d.opportunity_stage==='GANHO').length},
        {status:'Perdidas',count:created.filter(d=>d.opportunity_stage==='PERDA').length}],
      // Sellers never receive the managerial team comparison.
      owners:user.role==='ADMIN'?[...people.values()].sort((a,b)=>b.value-a.value):[],
      target_segments:targetAvailable?selectedTargets:[],
      stale:open.filter(d=>new Date(d.updated_at).getTime()<cutoff).map(d=>({id:d.id,client:d.client,owner:d.owner_name,
        stage:d.opportunity_stage,updated_at:d.updated_at})),
      rules:{conversion:'Ganhos ÷ (ganhos + perdas), por data de fechamento.',
        created:'Criação da negociação. Funil e distribuição mostram a etapa atual das oportunidades criadas no período.',
        value:'Valor de negócios GANHO; não representa recebimento financeiro ou adesões.',
        activity:'Data de início da atividade; vários compromissos nunca multiplicam uma oportunidade.',
        target:'Metas mensais proporcionais aos dias selecionados. Indisponíveis para recortes de etapa/status ou área social individual.',
        stale:'Oportunidades abertas criadas no período, sem atualização do registro há 14 dias.'},
    };
  });
}

export type CommercialDashboardData=Awaited<ReturnType<typeof commercialDashboard>>;
