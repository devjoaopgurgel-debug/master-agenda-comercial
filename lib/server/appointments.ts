import { z } from 'zod';
import { asUser } from './db';
import { requireAdmin } from './auth';
import { HttpError } from './security';
import { saveOpportunityInTransaction } from './opportunities';
import {
  AREA_LABEL,
  CATEGORIES,
  STATUSES,
  TYPES,
  appointmentSchema,
  statusSchema,
  profileAreas,
  type Profile,
  type Appointment,
  type History,
} from '../domain';
const appointmentColumns =
  'id,client,phone,category,type,starts_at,ends_at,owner_id,location,link,notes,reminder_minutes,status,reason,version,google_event_id,created_at,updated_at,is_opportunity,opportunity_stage,opportunity_value,opportunity_loss_reason,opportunity_closed_at,deleted_at,deleted_by,deletion_reason,record_kind,opportunity_id,agenda_archived_at';
const projection =
  appointmentColumns
    .split(',')
    .map((column) =>
      column === 'opportunity_value'
        ? 'a.opportunity_value::float8 AS opportunity_value'
        : `a.${column}`,
    )
    .join(',') + ',p.name AS owner_name';
export async function listAppointments(user: Profile, params: URLSearchParams) {
  const filters = ['a.deleted_at IS NULL'];
  if (params.get('opportunity') !== 'true')
    filters.push("a.record_kind='APPOINTMENT'", 'a.agenda_archived_at IS NULL');
  const values: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    values.push(value);
    filters.push(sql.replaceAll('?', `$${values.length}`));
  };
  const category = params.get('category');
  const type = params.get('type');
  const status = params.get('status');
  const owner = params.get('owner');
  if (category) add('a.category=?', z.enum(CATEGORIES).parse(category));
  if (type) add('a.type=?', z.enum(TYPES).parse(type));
  if (status) add('a.status=?', z.enum(STATUSES).parse(status));
  if (params.get('opportunity') === 'true')
    filters.push('a.is_opportunity=true');
  else if (params.has('opportunity') && params.get('opportunity') !== 'false')
    throw new HttpError(400, 'Filtro de oportunidade inválido.');
  if (owner) add('a.owner_id=?', z.uuid().parse(owner));
  const from = params.get('from');
  const to = params.get('to');
  if (from && to && from >= to)
    throw new HttpError(400, 'O período informado é inválido.');
  if (from)
    add(
      'a.starts_at>=?::timestamptz',
      `${z.iso.date().parse(from)}T00:00:00-03:00`,
    );
  if (to)
    add(
      'a.starts_at<?::timestamptz',
      `${z.iso.date().parse(to)}T00:00:00-03:00`,
    );
  if (params.get('q'))
    add(
      '(a.client ILIKE ? OR a.phone ILIKE ? OR a.location ILIKE ? OR a.notes ILIKE ? OR p.name ILIKE ?)',
      `%${params.get('q')!.slice(0, 150)}%`,
    );
  return asUser(
    user,
    async (tx) =>
      (
        await tx.query<Appointment>(
          `SELECT ${projection} FROM appointments a JOIN profiles p ON p.id=a.owner_id WHERE ${filters.join(' AND ')} ORDER BY a.starts_at,a.id`,
          values,
        )
      ).rows,
  );
}
export async function getAppointment(user: Profile, id: string) {
  z.uuid().parse(id);
  return asUser(user, async (tx) => {
    const { rows } = await tx.query<Appointment>(
      `SELECT ${projection} FROM appointments a JOIN profiles p ON p.id=a.owner_id WHERE a.id=$1 AND a.deleted_at IS NULL`,
      [id],
    );
    if (!rows[0]) throw new HttpError(404, 'Compromisso não encontrado.');
    const history = (
      await tx.query<History>(
        'SELECT id,actor_name,action,changes,created_at FROM appointment_history WHERE appointment_id=$1 ORDER BY created_at DESC',
        [id],
      )
    ).rows;
    return { appointment: rows[0], history };
  });
}
export async function saveAppointment(
  user: Profile,
  input: unknown,
  id?: string,
  statusOnly = false,
) {
  if (id) z.uuid().parse(id);
  return asUser(
    user,
    async (tx) => {
      let previous: Appointment | undefined;
      if (id) {
        previous = (
          await tx.query<Appointment>(
            `SELECT ${appointmentColumns} FROM appointments WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`,
            [id],
          )
        ).rows[0];
        if (!previous) throw new HttpError(404, 'Compromisso não encontrado.');
      }
      const statusData = statusOnly ? statusSchema.parse(input) : undefined;
      if (previous?.record_kind === 'OPPORTUNITY')
        throw new HttpError(400, 'Edite esta oportunidade pelo Funil Comercial.');
      const data = appointmentSchema.parse(
        statusData
          ? {
              ...previous,
              starts_at: new Date(previous!.starts_at).toISOString(),
              ends_at: new Date(previous!.ends_at).toISOString(),
              opportunity_value:
                previous!.opportunity_value == null
                  ? null
                  : Number(previous!.opportunity_value),
              ...statusData,
            }
          : input,
      );
      if (
        user.role !== 'ADMIN' &&
        !profileAreas(user).some((area) => AREA_LABEL[area] === data.category)
      )
        throw new HttpError(403, 'Você só pode acessar sua área comercial.');
      if (user.role !== 'ADMIN' && data.owner_id !== user.id)
        throw new HttpError(403, 'Você só pode agendar para si mesmo.');
      if (previous && data.version !== previous.version)
        throw new HttpError(
          409,
          'Este compromisso foi atualizado por outra pessoa. Feche e abra novamente.',
          { code: 'STALE_VERSION' },
        );
      if (
        previous?.is_opportunity &&
        ['GANHO', 'PERDA'].includes(previous.opportunity_stage || '') &&
        user.role !== 'ADMIN' &&
        !statusOnly &&
        (!data.is_opportunity ||
          data.category !== previous.category ||
          Number(data.opportunity_value || 0) !==
            Number(previous.opportunity_value || 0))
      )
        throw new HttpError(
          403,
          'O resultado comercial fechado só pode ser alterado pela administração.',
        );
      const owner = (
        await tx.query<Profile>(
          `SELECT p.id,p.name,p.role,p.active,p.status,p.commercial_area,
           ARRAY(SELECT pa.area FROM profile_commercial_areas pa WHERE pa.profile_id=p.id ORDER BY pa.area) AS commercial_areas
           FROM profiles p WHERE p.id=$1 AND (p.active=true OR p.id=$2::uuid)`,
          [data.owner_id, previous?.owner_id || null],
        )
      ).rows[0];
      if (!owner)
        throw new HttpError(400, 'Responsável inválido ou desativado.');
      const assignmentChanged =
        !previous ||
        previous.owner_id !== data.owner_id ||
        previous.category !== data.category;
      if (
        assignmentChanged &&
        owner.role === 'VENDEDOR' &&
        !profileAreas(owner).some((area) => data.category === AREA_LABEL[area])
      )
        throw new HttpError(
          400,
          'O responsável não possui acesso à área comercial escolhida.',
        );
     if (
  data.is_opportunity &&
  owner.role !== 'VENDEDOR' &&
  owner.role !== 'ADMIN'
)
  throw new HttpError(
    400,
    'Escolha um responsável válido pela oportunidade.',
  );
      const overlap = (
        await tx.query<{ id: string }>(
          `SELECT id FROM appointments WHERE owner_id=$1 AND deleted_at IS NULL AND agenda_archived_at IS NULL AND record_kind='APPOINTMENT' AND status='PENDENTE' AND starts_at<$3 AND ends_at>$2 AND ($4::uuid IS NULL OR id<>$4) LIMIT 1`,
          [data.owner_id, data.starts_at, data.ends_at, id || null],
        )
      ).rows[0];
      if (
        data.status === 'PENDENTE' &&
        overlap &&
        !(user.role === 'ADMIN' && data.override_conflict)
      )
        throw new HttpError(
          409,
          'Este vendedor já possui um compromisso neste horário.',
          { code: 'TIME_CONFLICT', canOverride: user.role === 'ADMIN' },
        );
      if (statusData && previous) {
        const updated = await tx.query<Appointment>(
          `UPDATE appointments SET status=$2, reason=$3, version=version+1, updated_at=now()
           WHERE id=$1 AND agenda_archived_at IS NULL RETURNING ${appointmentColumns}`,
          [previous.id, statusData.status, statusData.reason],
        );
        if (!updated.rows[0]) throw new HttpError(404, 'Compromisso indisponível na Agenda.');
        return { ...updated.rows[0], owner_name: owner.name,
          opportunity_value: previous.opportunity_value == null ? null : Number(previous.opportunity_value) };
      }
      if (data.is_opportunity && data.opportunity_id)
        throw new HttpError(400, 'Escolha criar ou vincular uma oportunidade, não ambos.');
      if (previous?.is_opportunity && !data.is_opportunity)
        throw new HttpError(400, 'O vínculo comercial histórico deve ser preservado. Edite a oportunidade pelo Funil.');
      if (data.create_opportunity && data.opportunity_id)
        throw new HttpError(400, 'Escolha criar ou vincular uma oportunidade, não ambos.');
      let opportunityId = data.opportunity_id;
      if (data.create_opportunity) {
        const opportunity = await saveOpportunityInTransaction(tx, user, {
          client:data.client, phone:data.phone, category:data.category,
          owner_id:data.owner_id, notes:data.notes, opportunity_value:data.opportunity_value,
        });
        opportunityId = opportunity.id;
      }
      if (opportunityId) {
        const linked = (await tx.query<Appointment>(`SELECT * FROM appointments
          WHERE id=$1 AND is_opportunity AND deleted_at IS NULL FOR UPDATE`,[opportunityId])).rows[0];
        if (!linked || linked.owner_id !== data.owner_id || linked.category !== data.category)
          throw new HttpError(403, 'Oportunidade indisponível para este responsável e área.');
      }
      const keys = [
        'client',
        'phone',
        'category',
        'type',
        'starts_at',
        'ends_at',
        'owner_id',
        'location',
        'link',
        'notes',
        'reminder_minutes',
        'status',
        'reason',
        'is_opportunity',
        'opportunity_stage',
        'opportunity_value',
        'opportunity_loss_reason',
        'opportunity_closed_at',
        'opportunity_id',
      ] as const;
      const opportunityStage = data.is_opportunity
        ? previous?.is_opportunity
          ? previous.opportunity_stage || 'PROSPECCAO'
          : 'PROSPECCAO'
        : null;
      const opportunityValue = data.is_opportunity
        ? data.opportunity_value
        : null;
      const rowData = {
        ...data,
        opportunity_id: opportunityId,
        opportunity_stage: opportunityStage,
        opportunity_value: opportunityValue,
        opportunity_loss_reason: data.is_opportunity
          ? previous?.opportunity_loss_reason || ''
          : '',
        opportunity_closed_at: data.is_opportunity
          ? previous?.opportunity_closed_at || null
          : null,
      };
      if (
        opportunityStage === 'GANHO' &&
        (!opportunityValue || opportunityValue <= 0)
      )
        throw new HttpError(
          400,
          'Informe um valor maior que zero para manter a oportunidade como ganha.',
        );
      const values: unknown[] = keys.map((key) => rowData[key]);
      let result: Appointment;
      if (id) {
        values.push(id);
        result = (
          await tx.query<Appointment>(
            `UPDATE appointments SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(',')},version=version+1,updated_at=now() WHERE id=$${values.length} RETURNING ${appointmentColumns}`,
            values,
          )
        ).rows[0];
      } else {
        result = (
          await tx.query<Appointment>(
            `INSERT INTO appointments(${keys.join(',')}) VALUES(${values.map((_, i) => `$${i + 1}`).join(',')}) RETURNING ${appointmentColumns}`,
            values,
          )
        ).rows[0];
      }
      return {
        ...result,
        opportunity_value:
          result.opportunity_value == null
            ? null
            : Number(result.opportunity_value),
        owner_name: owner.name,
      };
    },
    true,
  );
}

const deleteSchema = z
  .object({
    reason: z.string().trim().max(2000).default(''),
    confirmed: z.literal(true),
  })
  .strict();

export async function deleteAppointment(
  user: Profile,
  id: string,
  input: unknown,
) {
  z.uuid().parse(id);
  const data = deleteSchema.parse(input);
  return asUser(
    user,
    async (tx) => {
      const row = (
        await tx.query<Appointment>(
          `SELECT ${appointmentColumns} FROM appointments
           WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (!row) throw new HttpError(404, 'Compromisso não encontrado.');
      if (row.record_kind === 'OPPORTUNITY')
        throw new HttpError(400, 'Oportunidades são gerenciadas no Funil Comercial.');
      if (user.role !== 'ADMIN' && row.owner_id !== user.id)
        throw new HttpError(
          403,
          'Você só pode excluir seus próprios compromissos.',
        );
      if (
        user.role !== 'ADMIN' &&
        ['GANHO', 'PERDA'].includes(row.opportunity_stage || '')
      )
        throw new HttpError(
          403,
          'Uma oportunidade fechada só pode ser excluída pela administração.',
        );
      if (row.opportunity_stage === 'GANHO' && user.role !== 'ADMIN')
        throw new HttpError(
          403,
          'Uma venda ganha só pode ser excluída pela administração.',
        );
      if (row.opportunity_stage === 'GANHO' && !data.reason)
        throw new HttpError(
          400,
          'Informe a justificativa para excluir uma venda ganha.',
        );
      const result = (
        await tx.query<Appointment>(
          `UPDATE appointments SET deleted_at=CASE WHEN is_opportunity THEN deleted_at ELSE now() END,
           agenda_archived_at=now(),agenda_archived_by=$1,agenda_archive_reason=$2,
           deleted_by=CASE WHEN is_opportunity THEN deleted_by ELSE $1 END,
           deletion_reason=CASE WHEN is_opportunity THEN deletion_reason ELSE $2 END,
           version=version+1,updated_at=now() WHERE id=$3 RETURNING ${appointmentColumns}`,
          [user.id, data.reason, id],
        )
      ).rows[0];
      return result;
    },
    true,
  );
}

export async function listDeletedAppointments(user: Profile) {
  requireAdmin(user);
  return asUser(
    user,
    async (tx) =>
      (
        await tx.query<Appointment & { deleted_by_name: string }>(
          `SELECT ${projection},d.name AS deleted_by_name
           FROM appointments a JOIN profiles p ON p.id=a.owner_id
           JOIN profiles d ON d.id=coalesce(a.agenda_archived_by,a.deleted_by)
           WHERE a.deleted_at IS NOT NULL OR a.agenda_archived_at IS NOT NULL
           ORDER BY coalesce(a.agenda_archived_at,a.deleted_at) DESC LIMIT 200`,
        )
      ).rows,
  );
}
