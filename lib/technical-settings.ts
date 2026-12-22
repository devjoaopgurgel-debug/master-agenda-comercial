export const technicalTabs = {
  'visao-geral': { label: 'Visão geral', capability: 'technical:settings' },
  integracoes: { label: 'Integrações', capability: 'technical:integrations' },
  vinculos: {
    label: 'Vinculação de usuários',
    capability: 'technical:mapping',
  },
  sincronizacao: { label: 'Sincronização', capability: 'technical:sync' },
  permissoes: {
    label: 'Permissões técnicas',
    capability: 'technical:permissions',
  },
  seguranca: { label: 'Segurança', capability: 'technical:security' },
  auditoria: { label: 'Logs e auditoria', capability: 'technical:audit' },
  diagnostico: { label: 'Diagnóstico', capability: 'technical:diagnostics' },
} as const;

export type TechnicalTab = keyof typeof technicalTabs;

export function isTechnicalTab(value: string): value is TechnicalTab {
  return Object.hasOwn(technicalTabs, value);
}

export const plannedCompany = '210917';
export const technicalPageSize = 15;
export const technicalLastPage = 10_000;

export const auditActions = {
  CONFIGURACAO_ALTERADA: 'Configuração alterada',
  FONTE_APROVADA: 'Fonte aprovada',
  FONTE_DESABILITADA: 'Fonte desabilitada',
  MAPEAMENTO_CRIADO: 'Vínculo criado',
  MAPEAMENTO_ENCERRADO: 'Vínculo encerrado',
  MAPEAMENTO_EXCLUSIVIDADE_CONFIRMADA: 'Exclusividade comercial confirmada',
  MAPEAMENTO_SUSPENSO: 'Vínculo suspenso',
} as const;

export const connectionLabels = {
  NAO_CONFIGURADA: 'Não configurada',
  AGUARDANDO_HOMOLOGACAO: 'Aguardando homologação',
  OPERACIONAL: 'Operacional · execução real bloqueada',
  PAUSADA: 'Pausada',
  REAUTENTICACAO_NECESSARIA: 'Reautenticação necessária',
  DESCONECTADA: 'Desconectada',
  DESABILITADA_SEGURANCA: 'Desabilitada por segurança',
} as const;

export type IntegrationStatus = {
  connection_status: keyof typeof connectionLabels;
  enabled: boolean;
  source_approved: boolean;
  last_operation_at: string | null;
};

export type PagedRows<Row> = { rows: Row[]; page: number; hasNext: boolean };

export type MappingRow = {
  id: string;
  profile_id: string;
  display_name: string;
  external_id: string;
  company_id: string;
  classification: 'SUPERVISAO' | 'VENDEDOR' | 'FORA_OPERACAO';
  active: boolean;
  updated_at: string;
  exclusive_confirmed_at: string | null;
  suspended_at: string | null;
  ended_at: string | null;
};

export type PermissionRow = {
  display_name: string;
  access_kind: 'TECHNICAL_OWNER' | 'ADMIN';
  granted_at: string | null;
};

export type AuditRow = {
  id: string;
  action: keyof typeof auditActions;
  actor_name: string;
  recorded_at: string;
};

export type SyncSummary = {
  status: 'EXECUTANDO' | 'CONCLUIDA' | 'PARCIAL' | 'FALHA' | 'EXPIRADA';
  started_at: string;
  finished_at: string | null;
  observations: number;
  failures: number;
  discarded: number;
  pages: number;
};

export type TechnicalView =
  | {
      tab: 'visao-geral' | 'integracoes';
      integration: IntegrationStatus | null;
    }
  | {
      tab: 'diagnostico';
      integration: IntegrationStatus | null;
      mcp: {
        external: 'BLOQUEADA';
        historicalCount: number;
        candidateTools: readonly string[];
        realToolsAuthorized: 0;
        credentialStatus: 'NAO_INSPECIONADA';
        lifecycle: 'SOMENTE_SIMULACAO';
      };
      simulation: SyncSummary | null;
    }
  | {
      tab: 'sincronizacao';
      integration: IntegrationStatus | null;
      simulation: SyncSummary | null;
    }
  | { tab: 'vinculos'; mappings: PagedRows<MappingRow> }
  | { tab: 'permissoes'; permissions: PermissionRow[] }
  | { tab: 'seguranca' }
  | { tab: 'auditoria'; audit: PagedRows<AuditRow> };
