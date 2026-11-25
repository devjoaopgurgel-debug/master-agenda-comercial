export const REPORT_GROUPS = [
  {
    label: 'Agenda',
    options: [
      {
        id: 'agenda',
        label: 'Agenda completa',
        description:
          'Compromissos pelo dia de início, com situação e responsável.',
      },
      {
        id: 'status',
        label: 'Compromissos por situação',
        description:
          'Compromissos pela data de início, com totais por situação.',
      },
      {
        id: 'produtividade',
        label: 'Produtividade comercial',
        description:
          'Compromissos pela data de início e taxa de realização por responsável.',
      },
    ],
  },
  {
    label: 'Oportunidades',
    options: [
      {
        id: 'funil',
        label: 'Todas as oportunidades',
        description: 'Oportunidades cadastradas no período, pela etapa atual.',
      },
      {
        id: 'etapas',
        label: 'Oportunidades por etapa',
        description:
          'Oportunidades pela data de cadastro, com quantidade e valor por etapa.',
      },
      {
        id: 'sem-acompanhamento',
        label: 'Oportunidades sem acompanhamento',
        description:
          'Oportunidades abertas, cadastradas no período e sem atualização há pelo menos sete dias na data da consulta.',
      },
      {
        id: 'ganhos-perdas',
        label: 'Ganhos e perdas',
        description: 'Negócios ganhos e perdidos pela data de fechamento.',
      },
      {
        id: 'motivos',
        label: 'Motivos de perda',
        description:
          'Justificativas registradas nas perdas fechadas no período.',
      },
    ],
  },
  {
    label: 'Vendas',
    options: [
      {
        id: 'vendas',
        label: 'Vendas detalhadas',
        description: 'Uma linha por venda ganha, pela data de fechamento.',
      },
      {
        id: 'contratos',
        label: 'Contratos fechados',
        description:
          'Contratos representados por negócios ganhos no período de fechamento.',
      },
      {
        id: 'vendas-categoria',
        label: 'Vendas por categoria',
        description:
          'Vendas pela data de fechamento, com totais por área e responsável.',
      },
      {
        id: 'conversao',
        label: 'Conversão',
        description:
          'Ganhos divididos pela soma de ganhos e perdas no período de fechamento.',
      },
    ],
  },
  {
    label: 'Desempenho',
    options: [
      {
        id: 'metas-mensais',
        label: 'Metas mensais',
        description:
          'Metas ativas e ganhos dos meses que cruzam o intervalo. Realizado considera cada mês inteiro.',
      },
      {
        id: 'metas-semanais',
        label: 'Metas semanais',
        description:
          'Metas e ganhos das semanas que cruzam o intervalo. Realizado considera a semana inteira, de segunda a domingo.',
      },
      {
        id: 'individual',
        label: 'Desempenho individual',
        description:
          'Atividades pelo início e negócios pelo fechamento. Sem busca, o relatório inclui metas dos períodos completos para um segmento completo ou todas as áreas.',
      },
      {
        id: 'equipe',
        label: 'Desempenho consolidado da equipe',
        description:
          'Atividades pelo início e negócios pelo fechamento da equipe. Sem busca, inclui metas dos períodos completos para um segmento completo ou todas as áreas.',
      },
    ],
  },
] as const;

type ReportDefinition = (typeof REPORT_GROUPS)[number]['options'][number];
export const REPORTS = REPORT_GROUPS.flatMap<ReportDefinition>(
  (group) => group.options,
);
export type ReportId = (typeof REPORTS)[number]['id'];
export type ReportCell = string | number | null;
export type ReportFormat = 'money' | 'percent' | 'datetime' | 'date';
export type ReportColumn = {
  label: string;
  width: number;
  format?: ReportFormat;
};
export type ReportTable = {
  title: string;
  columns: ReportColumn[];
  count?: number;
  page?: number;
  rows: ReportCell[][];
};
export type ReportMetric = {
  label: string;
  value: ReportCell;
  format?: ReportFormat;
};
export type ReportResult = {
  title: string;
  description: string;
  from: string;
  to: string;
  issuedAt: string;
  scope: string;
  filters: string;
  metrics: ReportMetric[];
  tables: ReportTable[];
};

export const REPORT_PAGE_SIZE = 10;

export function previewPage(
  report: ReportResult,
  tableIndex: number,
  page: number,
): ReportResult {
  return {
    ...report,
    tables: report.tables.map((table, index) => {
      const lastPage = Math.max(
        1,
        Math.ceil(table.rows.length / REPORT_PAGE_SIZE),
      );
      const current = index === tableIndex ? Math.min(lastPage, page) : 1;
      const offset = (current - 1) * REPORT_PAGE_SIZE;
      return {
        ...table,
        page: current,
        count: table.rows.length,
        rows: table.rows.slice(offset, offset + REPORT_PAGE_SIZE),
      };
    }),
  };
}

export function lastDayOfMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

export const SOCIAL_REPORT_AREAS = [
  'Corporativo',
  'Casamento',
  'Batizado',
  'Aniversário',
] as const;
