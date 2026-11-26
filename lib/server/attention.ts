import { asUser } from './db';
import { addDays, dateKey, weekStart, type Profile } from '../domain';

export type OpportunityAttention = {
  id: string;
  client: string;
  owner_name: string;
  opportunity_stage: string;
  updated_at: string;
  days_without_update: number;
};

export type AttentionSummary = {
  week_start: string;
  week_end: string;
  weekly_appointments: number;
  sellers_without_agenda: number;
  sellers_without_agenda_names: string[];
  is_sunday: boolean;
  at_risk_total: number;
  opportunities: OpportunityAttention[];
};

export function attentionWeek(now = new Date()) {
  const today = dateKey(now);
  const sunday = new Date(`${today}T12:00:00Z`).getUTCDay() === 0;
  const start = sunday ? addDays(today, 1) : weekStart(today);
  return { start, end: addDays(start, 7), sunday };
}

/** "Em risco" significa apenas negociação sem atualização há pelo menos 7 dias. */
export function inactiveOpportunityDays(updatedAt: string, now = new Date()) {
  return Math.max(0, Math.floor(
    (now.getTime() - new Date(updatedAt).getTime()) / 86400000,
  ));
}

export async function getAttentionSummary(user: Profile, now = new Date()): Promise<AttentionSummary> {
  const week = attentionWeek(now);
  return asUser(user, async tx => {
    const atRisk = (await tx.query<Omit<OpportunityAttention, 'days_without_update'>>(
      `SELECT a.id,a.client,p.name AS owner_name,a.opportunity_stage,a.updated_at
       FROM appointments a
       JOIN profiles p ON p.id=a.owner_id
       WHERE a.is_opportunity=true AND a.deleted_at IS NULL
         AND a.opportunity_stage IN ('PROSPECCAO','ORCAMENTO','NEGOCIACAO')
         AND a.updated_at <= $1::timestamptz - interval '7 days'
       ORDER BY a.updated_at ASC LIMIT 100`,
      [now.toISOString()],
    )).rows;
    const appointments = (await tx.query<{total:number}>(
      `SELECT COUNT(*)::int AS total FROM appointments
       WHERE record_kind='APPOINTMENT' AND deleted_at IS NULL
         AND agenda_archived_at IS NULL AND status <> 'CANCELADA'
         AND starts_at >= ($1::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
         AND starts_at < ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
         AND ($3::uuid IS NULL OR owner_id=$3)`,
      [week.start,week.end,user.role==='VENDEDOR'?user.id:null],
    )).rows[0]?.total || 0;
    let missing: Array<{name:string}> = [];
    if(user.role==='ADMIN'){
      missing = (await tx.query<{name:string}>(
        `SELECT p.name FROM profiles p
         WHERE p.role='VENDEDOR' AND p.active=true AND p.status='ATIVO'
           AND NOT EXISTS (
             SELECT 1 FROM appointments a
             WHERE a.owner_id=p.id AND a.record_kind='APPOINTMENT'
               AND a.deleted_at IS NULL AND a.agenda_archived_at IS NULL
               AND a.status<>'CANCELADA'
               AND a.starts_at >= ($1::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
               AND a.starts_at < ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
           ) ORDER BY p.name LIMIT 100`,
        [week.start,week.end],
      )).rows;
    }
    return {
      week_start:week.start,
      week_end:addDays(week.end,-1),
      weekly_appointments:appointments,
      sellers_without_agenda:missing.length,
      sellers_without_agenda_names:missing.slice(0,4).map(item=>item.name),
      is_sunday:week.sunday,
      at_risk_total:atRisk.length,
      opportunities:atRisk.slice(0,5).map(item=>({
        ...item,
        days_without_update:inactiveOpportunityDays(item.updated_at,now),
      })),
    };
  });
}
