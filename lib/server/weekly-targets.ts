import { z } from 'zod';
import { asUser } from './db';
import { requireAdmin } from './auth';
import { HttpError } from './security';
import type { Profile } from '../domain';

const mondaySchema = z.iso.date().refine(
  (date) => new Date(`${date}T12:00:00Z`).getUTCDay() === 1,
  'A semana deve começar na segunda-feira.',
);
const formaturaSchema = z.object({
  adhesions_target:z.number().int().nonnegative(),
  contracts_target:z.number().int().nonnegative(),
  revenue_target:z.number().nonnegative().max(999999999999.99),
  version:z.number().int().positive().nullable().optional(),
}).strict();
const corporateSchema = z.object({
  revenue_target:z.number().nonnegative().max(999999999999.99),
  version:z.number().int().positive().nullable().optional(),
}).strict();
const weeklySchema = z.object({
  week_start:mondaySchema,
  formatura:formaturaSchema.optional(),
  corporate_social:corporateSchema.optional(),
}).strict().refine((v) => v.formatura || v.corporate_social, 'Selecione ao menos uma área.');

export type WeeklyTargetRow = {
  id:string;
  segment:'FORMATURA'|'CORPORATIVO_SOCIAL';
  revenue_target:number;
  adhesions_target:number|null;
  contracts_target:number|null;
  version:number;
};

export async function listWeeklyTargets(user:Profile, sellerId:string, start:string) {
  z.uuid().parse(sellerId);
  if (user.role !== 'ADMIN' && sellerId !== user.id)
    throw new HttpError(403, 'Você só pode consultar suas próprias metas.');
  const week=mondaySchema.parse(start);
  return asUser(user,async tx=>{
    const rows=(await tx.query<WeeklyTargetRow>(
      `SELECT id,segment,revenue_target::float8 AS revenue_target,
        adhesions_target,contracts_target,version
        FROM sales_target_weeks
        WHERE seller_id=$1 AND week_start=$2::date ORDER BY segment`,
      [sellerId,week])).rows;
    // O período de realizados é pelo fechamento, independentemente da criação.
    const won=(await tx.query<{category:string;amount:number}>(
      `SELECT category,opportunity_value::float8 AS amount FROM appointments
       WHERE owner_id=$1 AND deleted_at IS NULL AND is_opportunity
         AND opportunity_stage='GANHO'
         AND opportunity_closed_at >= ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
         AND opportunity_closed_at < (($2::date + 7)::timestamp AT TIME ZONE 'America/Sao_Paulo')`,
      [sellerId,week])).rows;
    const realized={
      formatura:won.filter(r=>r.category==='Formatura').reduce((v,r)=>v+Number(r.amount||0),0),
      corporate_social:won.filter(r=>r.category!=='Formatura').reduce((v,r)=>v+Number(r.amount||0),0),
      formatura_contracts:won.filter(r=>r.category==='Formatura').length,
    };
    return {week_start:week,rows,realized};
  });
}

export async function saveWeeklyTargets(user:Profile,sellerId:string,input:unknown){
  requireAdmin(user);
  z.uuid().parse(sellerId);
  const data=weeklySchema.parse(input);
  return asUser(user,async tx=>{
    const seller=(await tx.query<{id:string}>(
      "SELECT id FROM profiles WHERE id=$1 AND role='VENDEDOR' AND active AND status='ATIVO'",
      [sellerId])).rows[0];
    if(!seller)throw new HttpError(400,'Vendedor ativo não encontrado.');
    const previous=(await tx.query<WeeklyTargetRow>(
      `SELECT id,segment,revenue_target::float8 AS revenue_target,
       adhesions_target,contracts_target,version FROM sales_target_weeks
       WHERE seller_id=$1 AND week_start=$2::date FOR UPDATE`,
      [sellerId,data.week_start])).rows;
    const submitted=[
      ...(data.formatura?[{
        segment:'FORMATURA' as const,
        target:data.formatura,
        adhesions:data.formatura.adhesions_target,
        contracts:data.formatura.contracts_target,
      }]:[]),
      ...(data.corporate_social?[{
        segment:'CORPORATIVO_SOCIAL' as const,
        target:data.corporate_social,
        adhesions:null,
        contracts:null,
      }]:[]),
    ];
    const result:WeeklyTargetRow[]=[];
    for(const item of submitted){
      const current=previous.find(r=>r.segment===item.segment);
      if(current && current.version!==item.target.version)
        throw new HttpError(409,'Essa meta semanal foi atualizada. Recarregue a página.');
      if(current){
        const saved=await tx.query<WeeklyTargetRow>(
          `UPDATE sales_target_weeks SET revenue_target=$1,adhesions_target=$2,contracts_target=$3
          WHERE id=$4 RETURNING id,segment,revenue_target::float8 AS revenue_target,
          adhesions_target,contracts_target,version`,
          [item.target.revenue_target,item.adhesions,item.contracts,current.id]);
        result.push(saved.rows[0]);
      }else{
        const saved=await tx.query<WeeklyTargetRow>(
          `INSERT INTO sales_target_weeks(
            seller_id,week_start,segment,revenue_target,adhesions_target,contracts_target,created_by)
           VALUES($1,$2::date,$3,$4,$5,$6,$7)
           RETURNING id,segment,revenue_target::float8 AS revenue_target,
           adhesions_target,contracts_target,version`,
          [sellerId,data.week_start,item.segment,item.target.revenue_target,
            item.adhesions,item.contracts,user.id]);
        result.push(saved.rows[0]);
      }
    }
    return {week_start:data.week_start,seller_id:sellerId,rows:result};
  },true);
}
