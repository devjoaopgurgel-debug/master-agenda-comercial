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
        description: 'Realizados, pendentes, cancelados e não realizados.',
      },
      {
        id: 'produtividade',
        label: 'Produtividade comercial',
        description: 'Compromissos e taxa de realização por responsável.',
      },
    ],
  },
  {
    label: 'Oportunidades',
    options: [
      {
        id: 'funil',
        label: 'Funil comercial',
        description: 'Oportunidades cadastradas no período, pela etapa atual.',
      },
      {
        id: 'etapas',
        label: 'Oportunidades por etapa',
        description: 'Quantidade e valor informado em cada etapa.',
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
    label: 'Resultados e metas',
    options: [
      {
        id: 'vendas-categoria',
        label: 'Vendas por categoria',
        description:
          'Valor de oportunidades ganhas, agrupado por área comercial.',
      },
      {
        id: 'conversao',
        label: 'Conversão',
        description:
          'Ganhos divididos pela soma de ganhos e perdas no período de fechamento.',
      },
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
          'Atividades e negócios fechados do responsável selecionado.',
      },
      {
        id: 'equipe',
        label: 'Desempenho consolidado da equipe',
        description:
          'Atividades e negócios fechados dos responsáveis incluídos no filtro.',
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
