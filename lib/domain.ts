import { z } from 'zod';
export const CATEGORIES = [
  'Formatura',
  'Batizado',
  'Casamento',
  'Corporativo',
  'Aniversário',
] as const;
export const TYPES = ['Visita', 'Reunião', 'Call', 'Tarefa', 'Outro'] as const;
export const STATUSES = [
  'PENDENTE',
  'REALIZADA',
  'NAO_REALIZADA',
  'CANCELADA',
] as const;
export type Status = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<Status, string> = {
  PENDENTE: 'Pendente',
  REALIZADA: 'Realizada',
  NAO_REALIZADA: 'Não realizada',
  CANCELADA: 'Cancelada',
};
export const AREAS = [
  'FORMATURA',
  'BATIZADO',
  'CASAMENTO',
  'CORPORATIVO',
  'ANIVERSARIO',
] as const;
export type Area = (typeof AREAS)[number];
export const AREA_LABEL: Record<Area, (typeof CATEGORIES)[number]> = {
  FORMATURA: 'Formatura',
  BATIZADO: 'Batizado',
  CASAMENTO: 'Casamento',
  CORPORATIVO: 'Corporativo',
  ANIVERSARIO: 'Aniversário',
};
export const OPPORTUNITY_STAGES = [
  'PROSPECCAO',
  'ORCAMENTO',
  'NEGOCIACAO',
  'GANHO',
  'PERDA',
] as const;
export type OpportunityStage = (typeof OPPORTUNITY_STAGES)[number];
export const OPPORTUNITY_STAGE_LABEL: Record<OpportunityStage, string> = {
  PROSPECCAO: 'Prospecção',
  ORCAMENTO: 'Orçamento',
  NEGOCIACAO: 'Negociação',
  GANHO: 'Ganho',
  PERDA: 'Perda',
};
export const ACCOUNT_STATUSES = [
  'CONVITE_PENDENTE',
  'ATIVO',
  'BLOQUEADO',
  'DESATIVADO',
  'ARQUIVADO',
] as const;
export const ACCOUNT_LABEL = {
  CONVITE_PENDENTE: 'Convite pendente',
  ATIVO: 'Ativo',
  BLOQUEADO: 'Bloqueado',
  DESATIVADO: 'Desativado',
  ARQUIVADO: 'Excluído',
};
export type Profile = {
  id: string;
  name: string;
  phone: string;
  email: string;
  role: 'ADMIN' | 'VENDEDOR';
  commercial_area: Area | null;
  commercial_areas?: Area[];
  status: (typeof ACCOUNT_STATUSES)[number];
  active: boolean;
  created_at?: string;
  last_login_at?: string | null;
  archived_at?: string | null;
  archived_by?: string | null;
  avatar_updated_at?: string | null;
};
export const landingFor = (user: Pick<Profile, 'role'>) =>
  user.role === 'ADMIN' ? '/painel' : '/inicio';
export function profileAreas(
  profile: Pick<Profile, 'commercial_area' | 'commercial_areas'>,
) {
  return profile.commercial_areas?.length
    ? profile.commercial_areas
    : profile.commercial_area
      ? [profile.commercial_area]
      : [];
}
export type Invitation = {
  id: string;
  user_id: string;
  name: string;
  phone: string;
  email: string;
  role: Profile['role'];
  commercial_area: Area | null;
  commercial_areas?: Area[];
  state: 'PENDENTE' | 'ACEITO' | 'EXPIRADO' | 'CANCELADO';
  created_at: string;
  expires_at: string;
  sent_at: string;
  creator_name: string;
};
export type Appointment = {
  record_kind?: 'APPOINTMENT' | 'OPPORTUNITY';
  opportunity_id?: string | null;
  agenda_archived_at?: string | null;
  id: string;
  client: string;
  phone: string;
  category: (typeof CATEGORIES)[number];
  type: (typeof TYPES)[number];
  starts_at: string;
  ends_at: string;
  owner_id: string;
  owner_name: string;
  location: string;
  link: string;
  notes: string;
  reminder_minutes: number[];
  status: Status;
  reason: string;
  version: number;
  created_at: string;
  updated_at: string;
  google_event_id?: string | null;
  is_opportunity: boolean;
  opportunity_stage: OpportunityStage | null;
  opportunity_value: number | null;
  opportunity_loss_reason: string;
  opportunity_closed_at: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  deletion_reason: string;
};
export type History = {
  id: string;
  actor_name: string;
  action: string;
  created_at: string;
  changes: Record<string, { before: unknown; after: unknown }>;
};
export type Notification = {
  id: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
  appointment_id: string | null;
};
export const appointmentSchema = z
  .object({
    client: z.string().trim().min(2, 'Informe o nome do cliente.').max(160),
    phone: z.string().trim().max(40).default(''),
    category: z.enum(CATEGORIES),
    type: z.enum(TYPES),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
    owner_id: z.uuid(),
    location: z.string().trim().max(300).default(''),
    link: z
      .union([
        z.literal(''),
        z
          .url()
          .max(1500)
          .refine((v) => v.startsWith('https://'), 'Use um link HTTPS.'),
      ])
      .default(''),
    notes: z.string().trim().max(5000).default(''),
    reminder_minutes: z
      .array(z.number().int().min(0).max(43200))
      .max(6)
      .default([30]),
    status: z.enum(STATUSES).default('PENDENTE'),
    reason: z.string().trim().max(2000).default(''),
    is_opportunity: z.boolean().default(false),
    opportunity_id: z.uuid().nullable().default(null),
    create_opportunity: z.boolean().default(false),
    opportunity_value: z
      .number()
      .min(0)
      .max(999999999999.99)
      .nullable()
      .default(null),
    override_conflict: z.boolean().default(false),
    version: z.number().int().positive().optional(),
  })
  .superRefine((a, ctx) => {
    if (new Date(a.ends_at) <= new Date(a.starts_at))
      ctx.addIssue({
        code: 'custom',
        message: 'O horário final deve ser posterior ao inicial.',
        path: ['ends_at'],
      });
    if (
      new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime() >
      86400000
    )
      ctx.addIssue({
        code: 'custom',
        message: 'A duração máxima é de 24 horas.',
        path: ['ends_at'],
      });
    if (['NAO_REALIZADA', 'CANCELADA'].includes(a.status) && !a.reason)
      ctx.addIssue({
        code: 'custom',
        message: 'Informe o motivo para continuar.',
        path: ['reason'],
      });
    if (
      a.is_opportunity &&
      a.opportunity_value !== null &&
      a.opportunity_value < 0
    )
      ctx.addIssue({
        code: 'custom',
        message: 'O valor da oportunidade não pode ser negativo.',
        path: ['opportunity_value'],
      });
  });
export const statusSchema = z
  .object({
    status: z.enum(STATUSES),
    reason: z.string().trim().max(2000).default(''),
    version: z.number().int().positive(),
    override_conflict: z.boolean().default(false),
  })
  .refine(
    (v) => !['NAO_REALIZADA', 'CANCELADA'].includes(v.status) || !!v.reason,
    { message: 'Informe o motivo para continuar.', path: ['reason'] },
  );
export const opportunityStageSchema = z
  .object({
    stage: z.enum(OPPORTUNITY_STAGES),
    value: z.number().min(0).max(999999999999.99).nullable().default(null),
    reason: z.string().trim().max(2000).default(''),
    version: z.number().int().positive(),
  })
  .superRefine((data, ctx) => {
    if (data.stage === 'GANHO' && (!data.value || data.value <= 0))
      ctx.addIssue({
        code: 'custom',
        message: 'Informe um valor maior que zero para concluir a venda.',
        path: ['value'],
      });
    if (data.stage === 'PERDA' && !data.reason)
      ctx.addIssue({
        code: 'custom',
        message: 'Informe a justificativa da perda.',
        path: ['reason'],
      });
  });
export type SalesTarget = {
  id: string | null;
  seller_id: string;
  seller_name: string;
  seller_email: string;
  seller_avatar_updated_at: string | null;
  commercial_area: Area;
  commercial_areas: Area[];
  year: number;
  month: number;
  amount: number;
  has_target: boolean;
  version: number | null;
  realized: number;
  won_contracts: number;
  attainment: number | null;
  targets: MonthlyTargetProgress | null;
  performance: PerformanceMetricEvaluation[];
};
export const TARGET_SEGMENTS = ['FORMATURA', 'CORPORATIVO_SOCIAL'] as const;
export type TargetSegment = (typeof TARGET_SEGMENTS)[number];
export type TargetPerformanceScope = 'GERAL' | TargetSegment;
export const PERFORMANCE_ALERT_METRICS = [
  'FATURAMENTO',
  'CONTRATOS',
] as const;
export type PerformanceAlertMetric = (typeof PERFORMANCE_ALERT_METRICS)[number];
export type PerformanceAlertMonitor = {
  segment: TargetSegment;
  metric: PerformanceAlertMetric;
  enabled: boolean;
};
export type PerformanceAlertSettings = {
  enabled: boolean;
  starts_on_day: number;
  on_track_min: number;
  attention_min: number;
  monitors: PerformanceAlertMonitor[];
  updated_at: string;
  updated_by: string | null;
};
export type PerformanceMetricAlert = {
  id: string;
  seller_id: string;
  target_id: string | null;
  year: number;
  month: number;
  segment: TargetSegment;
  metric: PerformanceAlertMetric;
  origin_status: 'ATENCAO' | 'CRITICO';
  origin_attainment: number;
  entered_at: string;
  active: boolean;
  released_at: string | null;
  released_by: string | null;
  resolution: 'ATINGIU_META' | 'LIBERADO_MANUALMENTE' | null;
};
export type PerformanceStatus =
  | 'NAO_AVALIADO'
  | 'META_NAO_DEFINIDA'
  | 'NO_RITMO'
  | 'ATENCAO'
  | 'CRITICO'
  | 'META_ALCANCADA';
export type PerformanceMetricEvaluation = {
  segment: TargetSegment;
  metric: PerformanceAlertMetric;
  status: PerformanceStatus;
  target: number | null;
  realized: number | null;
  attainment: number | null;
  expected_attainment: number | null;
  rhythm_percent: number | null;
  active_alert: PerformanceMetricAlert | null;
  released_alert: PerformanceMetricAlert | null;
};
export type TargetPerformanceSummary = {
  team_target: number;
  target_defined: boolean;
  total_sold: number;
  won_contracts: number;
  lost_contracts: number;
  conversion_rate: number;
};
export type TargetMetricProgress = {
  target: number | null;
  realized: number | null;
  attainment: number | null;
};
export type TargetSegmentProgress = {
  id: string | null;
  segment: TargetSegment;
  version: number | null;
  revenue: TargetMetricProgress;
  adhesions: TargetMetricProgress | null;
  contracts: TargetMetricProgress | null;
};
export type MonthlyTargetProgress = {
  year: number;
  month: number;
  legacy_revenue_target: number | null;
  formatura: TargetSegmentProgress;
  corporate_social: TargetSegmentProgress;
  total_revenue_target: number;
  total_revenue_realized: number;
  revenue_target_defined: boolean;
};
export type TargetHistory = {
  id: string;
  actor_name: string;
  changes: Record<string, { before: unknown; after: unknown }>;
  created_at: string;
  year: number;
  month: number;
  segment: TargetSegment | null;
  source: 'SEGMENTED' | 'LEGACY';
  action: 'CRIACAO' | 'ALTERACAO' | 'ARQUIVAMENTO' | 'REATIVACAO' | null;
};
export type CommercialSummary = {
  scope: 'TEAM' | 'PERSONAL';
  period: { from: string; to: string; label: string; closed: boolean };
  total_sold: number;
  average_ticket: number;
  won_contracts: number;
  team_target: number;
  target_defined: boolean;
  conversion_rate: number;
  projection: number | null;
  active_sellers: number;
  opportunities: number;
  sales: Appointment[];
  ranking: SalesTarget[];
  monthly_targets: MonthlyTargetProgress | null;
};
export function dateKey(value: Date | string = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value));
}
export function timeLabel(value: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}
export function formatCurrency(value: number | null | undefined) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
  }).format(value || 0);
}
export function dayLabel(
  value: Date | string,
  options: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short' },
) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    ...options,
  }).format(
    new Date(
      typeof value === 'string' && value.length === 10
        ? `${value}T12:00:00-03:00`
        : value,
    ),
  );
}
export function addDays(key: string, days: number) {
  const d = new Date(`${key}T12:00:00-03:00`);
  d.setUTCDate(d.getUTCDate() + days);
  return dateKey(d);
}
export function appointmentFormDateTimes(
  date: string,
  start: string,
  end: string,
  endsNextDay: boolean,
) {
  return {
    starts_at: `${date}T${start}:00-03:00`,
    ends_at: `${endsNextDay ? addDays(date, 1) : date}T${end}:00-03:00`,
  };
}
export function appointmentEndsNextDay(
  appointment: Pick<Appointment, 'starts_at' | 'ends_at'>,
) {
  return dateKey(appointment.ends_at) > dateKey(appointment.starts_at);
}
export function appointmentEndLabel(
  appointment: Pick<Appointment, 'starts_at' | 'ends_at'>,
) {
  return `${timeLabel(appointment.ends_at)}${appointmentEndsNextDay(appointment) ? ' (+1 dia)' : ''}`;
}
export function weekStart(key: string) {
  const day = new Date(`${key}T12:00:00-03:00`).getUTCDay();
  return addDays(key, -((day + 6) % 7));
}
export function initials(name: string) {
  return name
    .split(' ')
    .slice(0, 2)
    .map((s) => s[0])
    .join('')
    .toUpperCase();
}
export function csvCell(value: unknown) {
  let s =
    typeof value === 'string'
      ? value
      : typeof value === 'number' ||
          typeof value === 'boolean' ||
          typeof value === 'bigint'
        ? value.toString()
        : value == null
          ? ''
          : JSON.stringify(value);
  if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}
