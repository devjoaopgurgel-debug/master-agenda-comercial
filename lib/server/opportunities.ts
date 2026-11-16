import { z } from 'zod';
import { CATEGORIES, AREA_LABEL, profileAreas, type Appointment, type Profile, type History } from '../domain';
import { asUser, type Db } from './db';
import { HttpError } from './security';

export const opportunityInput = z.object({
  client: z.string().trim().min(2).max(160),
  phone: z.string().trim().max(40).default(''),
  category: z.enum(CATEGORIES),
  owner_id: z.uuid(),
  notes: z.string().trim().max(5000).default(''),
  opportunity_value: z.number().min(0).max(999999999999.99).nullable().default(null),
  version: z.number().int().positive().optional(),
}).strict();

export async function saveOpportunityInTransaction(tx: Db, user: Profile, input: unknown, id?: string) {
  const data = opportunityInput.parse(input);
  if (user.role !== 'ADMIN' && (data.owner_id !== user.id ||
      !profileAreas(user).some(area => AREA_LABEL[area] === data.category)))
    throw new HttpError(403, 'Você só pode gerenciar oportunidades próprias das suas áreas.');
  const owner = (await tx.query<Profile>(`SELECT p.id,p.name,p.role,p.active,p.status,p.commercial_area,
    ARRAY(SELECT pa.area FROM profile_commercial_areas pa WHERE pa.profile_id=p.id) AS commercial_areas
    FROM profiles p WHERE p.id=$1 AND p.active AND p.status='ATIVO'`, [data.owner_id])).rows[0];
  if (!owner || (owner.role !== 'ADMIN' && !profileAreas(owner).some(area => AREA_LABEL[area] === data.category)))
    throw new HttpError(400, 'Responsável não autorizado para esta área.');
  let previous: Appointment | undefined;
  if (id) {
    z.uuid().parse(id);
    previous = (await tx.query<Appointment>(`SELECT * FROM appointments
      WHERE id=$1 AND is_opportunity AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
    if (!previous) throw new HttpError(404, 'Oportunidade não encontrada.');
    if (previous.version !== data.version) throw new HttpError(409, 'Oportunidade atualizada. Abra novamente.');
    if (user.role !== 'ADMIN' && ['GANHO','PERDA'].includes(previous.opportunity_stage || ''))
      throw new HttpError(403, 'Resultado fechado só pode ser alterado pela administração.');
    if (previous.opportunity_stage === 'GANHO' && !(data.opportunity_value && data.opportunity_value > 0))
      throw new HttpError(400, 'Uma oportunidade ganha exige valor positivo.');
  }
  const values: unknown[] = [data.client,data.phone,data.category,data.owner_id,data.notes,data.opportunity_value];
  const result = id
    ? await tx.query<Appointment>(`UPDATE appointments SET client=$1,phone=$2,category=$3,owner_id=$4,
        notes=$5,opportunity_value=$6,updated_at=now(),version=version+1 WHERE id=$7 RETURNING *`, [...values,id])
    : await tx.query<Appointment>(`INSERT INTO appointments(client,phone,category,owner_id,notes,opportunity_value,
        record_kind,type,starts_at,ends_at,reminder_minutes,is_opportunity,opportunity_stage)
        VALUES($1,$2,$3,$4,$5,$6,'OPPORTUNITY','Outro',NULL,NULL,'{}',true,'PROSPECCAO') RETURNING *`, values);
  const row = result.rows[0];
  return {...row, owner_name:owner.name, opportunity_value:row.opportunity_value == null ? null : Number(row.opportunity_value)};
}

export async function saveOpportunity(user: Profile, input: unknown, id?: string) {
  return asUser(user, tx => saveOpportunityInTransaction(tx,user,input,id), true);
}

export async function getOpportunity(user: Profile, id: string) {
  z.uuid().parse(id);
  return asUser(user, async tx => {
    const row = (await tx.query<Appointment>(`SELECT a.*,a.opportunity_value::float8 AS opportunity_value,p.name AS owner_name
      FROM appointments a JOIN profiles p ON p.id=a.owner_id
      WHERE a.id=$1 AND a.is_opportunity AND a.deleted_at IS NULL`, [id])).rows[0];
    if (!row) throw new HttpError(404,'Oportunidade não encontrada.');
    const history = (await tx.query<History>(`SELECT id,actor_name,action,changes,created_at
      FROM appointment_history WHERE appointment_id=$1 ORDER BY created_at DESC`,[id])).rows;
    const activities = (await tx.query<Appointment>(`SELECT * FROM appointments
      WHERE opportunity_id=$1 AND deleted_at IS NULL AND agenda_archived_at IS NULL ORDER BY starts_at`,[id])).rows;
    return {opportunity:row,history,activities};
  });
}
