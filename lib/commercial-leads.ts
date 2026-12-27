export const leadTabs = {
  abertos: 'Todos os abertos',
  'visao-geral': 'Visão geral',
  pendencias: 'Pendências',
  distribuidos: 'Distribuídos',
  'atendimento-proprio': 'Atendimento próprio',
  historico: 'Histórico',
} as const;
export type LeadTab = keyof typeof leadTabs;
export const isLeadTab = (value: string): value is LeadTab =>
  Object.hasOwn(leadTabs, value);

export const leadPeriods = {
  hoje: 'Hoje',
  '7-dias': 'Últimos 7 dias',
  '30-dias': 'Últimos 30 dias',
  mes: 'Mês atual',
  'mes-anterior': 'Mês anterior',
  personalizado: 'Personalizado',
} as const;

export const leadStates = {
  PENDENCIA: 'Aguardando distribuição',
  DISTRIBUIDO: 'Distribuído',
  ATENDIMENTO_PROPRIO: 'Atendimento próprio',
  ENCERRADO: 'Encerrado',
  OUTRO_SETOR: 'Outro setor',
  SEM_CONFIRMACAO: 'Sem atribuição confirmada',
} as const;
export const leadSegments = {
  FORMATURA: 'Formatura',
  CASAMENTO: 'Casamento',
  BATIZADO: 'Batizado',
  CORPORATIVO: 'Corporativo',
  ANIVERSARIO: 'Aniversário',
  SEM_SEGMENTO: 'Não identificado',
} as const;
export const leadServices = {
  BUFFET: 'Buffet',
  LOCACAO: 'Locação',
  FOTOGRAFIA: 'Fotografia',
  OUTRO: 'Outro',
} as const;
export const leadEvents = {
  CAPTADO: 'Demanda captada',
  ATRIBUICAO_CONFIRMADA: 'Atribuição registrada',
  DISTRIBUIDO: 'Distribuição',
  REDISTRIBUIDO: 'Redistribuição',
  RETORNO_SUPERVISAO: 'Devolução à supervisão',
  ATENDIMENTO_PROPRIO: 'Atendimento assumido',
  RETORNO_PENDENCIA: 'Retorno às pendências',
  ENCAMINHADO_OUTRO_SETOR: 'Encaminhamento a outro setor',
  RESPONSAVEL_DESCONHECIDO: 'Responsável desconhecido',
  ENCERRADO: 'Encerramento',
  REABERTO: 'Reabertura',
} as const;
export const leadInformation = {
  CONFIRMADA: 'Último estado confirmado',
  AGUARDANDO_CONFIRMACAO: 'Aguardando confirmação',
  DESATUALIZADA: 'Informação desatualizada',
} as const;
export const leadSources = {
  CAPTACAO: 'Captação',
  EVENTO_ORIGEM: 'Evento de origem',
  OBSERVACAO: 'Observação da origem',
  CLASSIFICACAO_LOCAL: 'Classificação local',
} as const;

export type LeadState = keyof typeof leadStates;
export type LeadSegment = keyof typeof leadSegments;
export type LeadPerson = { id: string; name: string };
export type LeadAction = 'assumir' | 'retornar';
export type LeadEntry = {
  id: string;
  display_name: string | null;
  segment: LeadSegment | null;
  services: (keyof typeof leadServices)[];
  event_date: string | null;
  captured_at: string;
  last_observed_at: string | null;
  responsible_name: string | null;
  state: LeadState;
  information_status: keyof typeof leadInformation;
  classification_version: number;
  action: LeadAction | null;
  operation_blocked: boolean;
  queue_at: string | null;
  queue_basis: 'CONFIRMADO' | 'DETECTADO' | 'LOCAL' | null;
  wait_minutes: number | null;
  assumed_at: string | null;
  first_seller: string | null;
  distribution_at: string | null;
  distribution_confirmed: boolean | null;
  distribution_seller: string | null;
  confirmed_changes: number;
};
export type LeadHistory = {
  id: string;
  lead_id: string;
  display_name: string | null;
  event_type: keyof typeof leadEvents;
  source: keyof typeof leadSources;
  event_at: string;
  occurred_at: string | null;
  observed_at: string;
  previous_name: string | null;
  next_name: string | null;
  actor_name: string | null;
};
export type LeadPage<T> = { rows: T[]; page: number; hasNext: boolean };
export type LeadTiming = {
  count: number;
  average: number | null;
  median: number | null;
};
export type LeadOverview = {
  received: number;
  distributed: number;
  dispatches: number;
  returned: number;
  reassigned: number;
  closed: number;
  states: { state: LeadState; count: number }[];
  segments: { segment: LeadSegment; count: number }[];
  trend: { date: string; received: number; distributed: number }[];
  waiting: { range: number; count: number }[];
  waitConfirmed: LeadTiming;
  waitDetected: LeadTiming;
  waitLocal: LeadTiming;
  firstDelay: LeadTiming;
  sellers: {
    id: string;
    name: string;
    uniqueLeads: number;
    events: number;
    reassigned: number;
    returned: number;
    segments: LeadSegment[];
  }[];
};
export const leadIntegrationStates = {
  NAO_CONFIGURADA: 'Integração não configurada',
  AGUARDANDO_HOMOLOGACAO: 'Aguardando homologação',
  OPERACIONAL: 'Integração habilitada',
  PAUSADA: 'Integração pausada',
  REAUTENTICACAO_NECESSARIA: 'Reautenticação necessária',
  DESCONECTADA: 'Integração desconectada',
  DESABILITADA_SEGURANCA: 'Desabilitada por segurança',
  DESABILITADA: 'Integração desabilitada',
} as const;

export type LeadView = {
  integration: keyof typeof leadIntegrationStates;
  demo: boolean;
  sellers: LeadPerson[];
  from: string;
  to: string;
} & (
  | { tab: 'abertos'; responsibles: LeadPerson[]; leads: LeadPage<LeadEntry> }
  | { tab: 'visao-geral'; overview: LeadOverview }
  | { tab: 'historico'; events: LeadPage<LeadHistory> }
  | {
      tab: 'pendencias' | 'distribuidos' | 'atendimento-proprio';
      leads: LeadPage<LeadEntry>;
    }
);
export type LeadDetail = { lead: LeadEntry; events: LeadPage<LeadHistory> };

export type LeadHistoricalDetail = {
  historical: true;
  lead: {
    id: string;
    display_name: string | null;
    segment: LeadEntry['segment'];
    services: LeadEntry['services'];
    event_date: string | null;
    scope_verified_at: string;
  };
  events: LeadPage<LeadHistory>;
};

export function leadDuration(minutes: number | null) {
  if (minutes === null) return 'Sem horário conhecido';
  if (minutes < 60) return (minutes || '< 1') + ' min';
  if (minutes < 1440)
    return Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
  return (
    Math.floor(minutes / 1440) +
    ' d ' +
    Math.floor((minutes % 1440) / 60) +
    ' h'
  );
}
