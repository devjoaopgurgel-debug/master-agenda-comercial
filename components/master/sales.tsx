'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Download,
  FileCheck2,
  LoaderCircle,
  Search,
  Target,
  TrendingUp,
  UserPlus,
  Users,
  WalletCards,
} from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api, Empty, Picker } from './shared';
import {
  AREA_LABEL,
  AREAS,
  dateKey,
  dayLabel,
  formatCurrency,
  profileAreas,
  type Appointment,
  type CommercialSummary,
  type MonthlyTargetProgress,
  type Profile,
  type PerformanceMetricAlert,
  type PerformanceMetricEvaluation,
  type SalesTarget,
  type TargetPerformanceScope,
  type TargetMetricProgress,
} from '@/lib/domain';

function useCommercialReport(query: string) {
  const [data, setData] = useState<CommercialSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    queueMicrotask(() => {
      if (current) {
        setLoading(true);
        setError('');
      }
    });
    api<CommercialSummary>(`/api/commercial/report?${query}`)
      .then((response) => current && setData(response))
      .catch((cause) => current && setError(cause.message))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [query, revision]);
  return {
    data,
    loading,
    error,
    retry: () => setRevision((value) => value + 1),
  };
}

function sellerOptions(team: Profile[]) {
  return [
    { value: '', label: 'Todos os vendedores' },
    ...team
      .filter((person) => person.role === 'VENDEDOR' && person.active)
      .map((person) => ({ value: person.id, label: person.name })),
  ];
}

function areaOptions(user: Profile) {
  const areas = user.role === 'ADMIN' ? AREAS : profileAreas(user);
  return [
    { value: '', label: 'Geral' },
    ...areas.map((area) => ({
      value: AREA_LABEL[area],
      label: AREA_LABEL[area],
    })),
  ];
}

const REPORT_AREA_OPTIONS: { value: TargetPerformanceScope; label: string }[] = [
  { value: 'GERAL', label: 'Geral' },
  { value: 'FORMATURA', label: 'Formatura' },
  { value: 'CORPORATIVO_SOCIAL', label: 'Corporativo / Social' },
];
const SELLER_SEGMENT_OPTIONS = REPORT_AREA_OPTIONS.filter(
  (option) => option.value !== 'GERAL',
);

function SummaryMetric({
  icon: Icon,
  label,
  value,
  help,
}: {
  icon: typeof Users;
  label: string;
  value: string;
  help?: string;
}) {
  return (
    <div className="commercial-metric">
      <i>
        <Icon size={22} />
      </i>
      <span>
        <small>{label}</small>
        <strong>{value}</strong>
        {help && <em>{help}</em>}
      </span>
    </div>
  );
}

function PersonalTargetMetric({
  icon: Icon,
  label,
  progress,
  currency = false,
  unavailable,
}: {
  icon: typeof Target;
  label: string;
  progress: TargetMetricProgress | null;
  currency?: boolean;
  unavailable?: string;
}) {
  const value = (number: number | null) =>
    number === null ? '—' : currency ? formatCurrency(number) : String(number);
  return (
    <div className="personal-target-row">
      <i>
        <Icon size={18} />
      </i>
      <span>
        <small>{label}</small>
        {unavailable ? (
          <strong className="target-unavailable">{unavailable}</strong>
        ) : (
          <strong>
            {value(progress?.realized ?? null)} /{' '}
            {value(progress?.target ?? null)}
          </strong>
        )}
      </span>
      {!unavailable &&
        progress?.attainment !== null &&
        progress?.attainment !== undefined && (
          <b>
            {progress.attainment.toLocaleString('pt-BR', {
              maximumFractionDigits: 1,
            })}
            %
          </b>
        )}
    </div>
  );
}

function PersonalMonthlyTargets({
  targets,
  scope,
  title = 'Minhas metas',
}: {
  targets: MonthlyTargetProgress;
  scope: TargetPerformanceScope;
  title?: string;
}) {
  const label = new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'America/Sao_Paulo',
  }).format(
    new Date(
      `${targets.year}-${String(targets.month).padStart(2, '0')}-01T12:00:00-03:00`,
    ),
  );
  return (
    <section className="panel personal-targets-panel">
      <div className="panel-heading">
        <div>
          <h2>{title}</h2>
          <p className="capitalize">Progresso mensal · {label}</p>
        </div>
      </div>
      {scope === 'GERAL' && targets.legacy_revenue_target !== null && (
        <p className="legacy-target-note">
          Sua meta histórica consolidada de{' '}
          <strong>{formatCurrency(targets.legacy_revenue_target)}</strong>{' '}
          permanece preservada. A divisão por bloco ainda não foi definida para
          este mês.
        </p>
      )}
      <div className="personal-target-grid">
        {(scope === 'GERAL' || scope === 'FORMATURA') && <section>
          <header>
            <span>Meta mensal</span>
            <h3>Formatura</h3>
          </header>
          <PersonalTargetMetric
            icon={UserPlus}
            label="Meta de adesões"
            progress={targets.formatura.adhesions}
            unavailable={String(targets.formatura.adhesions?.target ?? 'Não definida')}
          />
          <PersonalTargetMetric
            icon={FileCheck2}
            label="Contratos"
            progress={targets.formatura.contracts}
          />
          <PersonalTargetMetric
            icon={WalletCards}
            label="Faturamento"
            progress={targets.formatura.revenue}
            currency
          />
        </section>}
        {(scope === 'GERAL' || scope === 'CORPORATIVO_SOCIAL') && <section>
          <header>
            <span>Meta mensal</span>
            <h3>Corporativo / Social</h3>
          </header>
          <PersonalTargetMetric
            icon={WalletCards}
            label="Faturamento"
            progress={targets.corporate_social.revenue}
            currency
          />
        </section>}
      </div>
    </section>
  );
}

function SellerMonthlyPerformance({
  targets,
  scope,
}: {
  targets: MonthlyTargetProgress;
  scope: TargetPerformanceScope;
}) {
  const [performance, setPerformance] = useState<PerformanceMetricEvaluation[]>(
    [],
  );
  useEffect(() => {
    let current = true;
    api<{ rows: SalesTarget[] }>(
      `/api/targets?year=${targets.year}&month=${targets.month}`,
    )
      .then((response) => current && setPerformance(response.rows[0]?.performance || []))
      .catch(() => current && setPerformance([]));
    return () => {
      current = false;
    };
  }, [targets.year, targets.month]);
  const label = new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'America/Sao_Paulo',
  }).format(
    new Date(
      `${targets.year}-${String(targets.month).padStart(2, '0')}-01T12:00:00-03:00`,
    ),
  );
  const isFormatura = scope === 'FORMATURA';
  const alertFor = (
    segment: 'FORMATURA' | 'CORPORATIVO_SOCIAL',
    metric: 'FATURAMENTO' | 'CONTRATOS',
  ) =>
    performance.find(
      (evaluation) =>
        evaluation.segment === segment && evaluation.metric === metric,
    )?.active_alert || null;
  return (
    <section className="panel seller-personal-performance">
      <div className="seller-personal-heading">
        <span>Meu desempenho</span>
        <h2>{isFormatura ? 'Formatura' : 'Corporativo / Social'}</h2>
        <p className="capitalize">Meta mensal · {label}</p>
      </div>
      <div className="seller-personal-metrics">
        <SellerPerformanceMetric
          icon={WalletCards}
          label="Faturamento"
          progress={
            isFormatura
              ? targets.formatura.revenue
              : targets.corporate_social.revenue
          }
          currency
          alert={alertFor(
            isFormatura ? 'FORMATURA' : 'CORPORATIVO_SOCIAL',
            'FATURAMENTO',
          )}
        />
        {isFormatura && (
          <SellerPerformanceMetric
            icon={FileCheck2}
            label="Contratos"
            progress={targets.formatura.contracts}
            alert={alertFor('FORMATURA', 'CONTRATOS')}
          />
        )}
        {isFormatura && (
          <div className="seller-adhesion-target">
            <i>
              <UserPlus size={19} />
            </i>
            <span>
              <small>Meta de adesões</small>
              <strong>
                {targets.formatura.adhesions?.target === null ||
                targets.formatura.adhesions?.target === undefined
                  ? 'Meta não definida'
                  : `${targets.formatura.adhesions.target} adesões`}
              </strong>
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

function SellerPerformanceMetric({
  icon: Icon,
  label,
  progress,
  currency = false,
  alert,
}: {
  icon: typeof Target;
  label: string;
  progress: TargetMetricProgress | null;
  currency?: boolean;
  alert?: PerformanceMetricAlert | null;
}) {
  const target = progress?.target ?? null;
  const realized = progress?.realized ?? 0;
  const attainment = progress?.attainment ?? null;
  const remaining = target === null ? null : Math.max(0, target - realized);
  const format = (value: number) => (currency ? formatCurrency(value) : String(value));
  return (
    <article
      className={`seller-performance-metric-card${alert ? ' seller-performance-alert' : ''}`}
    >
      <div className="seller-performance-metric-topline">
        <i>
          <Icon size={19} />
        </i>
        <span>{label}</span>
        {alert && <em>Alerta ativo</em>}
        {attainment !== null && (
          <b>
            {attainment.toLocaleString('pt-BR', {
              maximumFractionDigits: 1,
            })}
            %
          </b>
        )}
      </div>
      <strong>{format(realized)}</strong>
      <small>
        {target === null ? 'Meta não definida' : `de ${format(target)} de meta`}
      </small>
      <div className="seller-performance-metric-track" aria-hidden="true">
        <span style={{ width: `${Math.min(100, attainment || 0)}%` }} />
      </div>
      <p>
        {remaining === null
          ? 'Defina sua meta para acompanhar o progresso.'
          : remaining === 0
            ? 'Meta atingida'
            : currency
              ? `Faltam ${format(remaining)} para sua meta`
              : `Faltam ${remaining} contratos`}
      </p>
    </article>
  );
}

function SalesTable({
  rows,
  onOpen,
}: {
  rows: Appointment[];
  onOpen: (appointment: Appointment) => void;
}) {
  if (!rows.length)
    return (
      <Empty
        title="Nenhuma venda no período."
        description="As oportunidades movidas para Ganho aparecerão aqui."
      />
    );
  return (
    <div className="commercial-table-wrap">
      <Table className="master-table sales-table">
        <TableHeader>
          <TableRow>
            {[
              'Cliente',
              'Vendedor',
              'Área',
              'Evento',
              'Valor',
              'Data da venda',
              '',
            ].map((heading, index) => (
              <TableHead key={`${heading}-${index}`}>{heading}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((sale) => (
            <TableRow key={sale.id}>
              <TableCell>
                <button className="table-link" onClick={() => onOpen(sale)}>
                  {sale.client}
                </button>
                <span className="table-subtext">
                  {sale.phone || 'Sem telefone'}
                </span>
              </TableCell>
              <TableCell>{sale.owner_name}</TableCell>
              <TableCell>
                <span className="area-pill">{sale.category}</span>
              </TableCell>
              <TableCell>{sale.type}</TableCell>
              <TableCell>
                <strong>{formatCurrency(sale.opportunity_value)}</strong>
              </TableCell>
              <TableCell>
                {sale.opportunity_closed_at
                  ? dayLabel(sale.opportunity_closed_at, {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                    })
                  : '—'}
              </TableCell>
              <TableCell>
                <button
                  className="icon-button"
                  aria-label={`Abrir ${sale.client}`}
                  onClick={() => onOpen(sale)}
                >
                  <ArrowUpRight size={15} />
                </button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function SalesView({
  user,
  team,
  onOpen,
}: {
  user: Profile;
  team: Profile[];
  onOpen: (appointment: Appointment) => void;
}) {
  const today = dateKey();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [owner, setOwner] = useState('');
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const showAreaFilter = user.role === 'ADMIN' || profileAreas(user).length > 1;
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const valid = !!from && !!to && from <= to;
  const query = useMemo(() => {
    const params = new URLSearchParams({ mode: 'custom', from, to });
    if (user.role === 'ADMIN' && owner) params.set('owner', owner);
    if (category) params.set('category', category);
    if (debouncedSearch) params.set('q', debouncedSearch);
    return params.toString();
  }, [from, to, owner, category, debouncedSearch, user.role]);
  const { data, loading, error, retry } = useCommercialReport(query);
  return (
    <>
      <div className="commercial-filters sales-filters">
        {user.role === 'ADMIN' && (
          <div className="filter-control">
            <span>Vendedor</span>
            <Picker
              label="Filtrar vendas por vendedor"
              value={owner}
              onChange={setOwner}
              options={sellerOptions(team)}
            />
          </div>
        )}
        {showAreaFilter && (
          <div className="filter-control">
            <span>Área comercial</span>
            <Picker
              label="Filtrar vendas por área"
              value={category}
              onChange={setCategory}
              options={areaOptions(user)}
            />
          </div>
        )}
        <label>
          De
          <input
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
          />
        </label>
        <label>
          Até
          <input
            type="date"
            min={from}
            value={to}
            onChange={(event) => setTo(event.target.value)}
          />
        </label>
        <label className="sales-search">
          Cliente
          <span>
            <Search size={15} />
            <input
              maxLength={150}
              placeholder="Buscar cliente..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </span>
        </label>
      </div>
      {!valid && (
        <p className="alert error">
          A data final deve ser igual ou posterior à inicial.
        </p>
      )}
      {error && (
        <p className="alert error" role="alert">
          {error} <button onClick={retry}>Tentar novamente</button>
        </p>
      )}
      {loading && (
        <div className="refresh-indicator">
          <LoaderCircle size={14} className="spin" />
          Atualizando vendas…
        </div>
      )}
      {data && valid && (
        <>
          <section
            className="commercial-kpis sales-kpis"
            aria-label="Resumo de vendas"
          >
            <SummaryMetric
              icon={WalletCards}
              label="Total vendido"
              value={formatCurrency(data.total_sold)}
            />
            <SummaryMetric
              icon={FileCheck2}
              label="Contratos fechados"
              value={String(data.won_contracts)}
            />
            <SummaryMetric
              icon={TrendingUp}
              label="Ticket médio"
              value={formatCurrency(data.average_ticket)}
            />
            <SummaryMetric
              icon={Target}
              label="Conversão"
              value={`${Math.round(data.conversion_rate)}%`}
              help="Ganhos ÷ (ganhos + perdas)"
            />
          </section>
          <section className="panel sales-panel">
            <div className="panel-heading">
              <div>
                <h2>
                  {user.role === 'ADMIN' ? 'Vendas da equipe' : 'Minhas vendas'}
                </h2>
                <p>{data.period.label} · dados de oportunidades ganhas.</p>
              </div>
              <a
                className={`secondary ${data.sales.length ? '' : 'disabled'}`}
                aria-disabled={!data.sales.length}
                href={
                  data.sales.length ? `/api/commercial/csv?${query}` : undefined
                }
              >
                <Download size={16} />
                Exportar CSV
              </a>
            </div>
            <SalesTable rows={data.sales} onOpen={onOpen} />
          </section>
        </>
      )}
    </>
  );
}

export function SalesReport({
  user,
  team,
  onOpen,
}: {
  user: Profile;
  team: Profile[];
  onOpen: (appointment: Appointment) => void;
}) {
  const today = dateKey();
  const [mode, setMode] = useState<'year' | 'month' | 'custom'>('month');
  const [year, setYear] = useState(today.slice(0, 4));
  const [month, setMonth] = useState(String(Number(today.slice(5, 7))));
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [owner, setOwner] = useState('');
  const [reportScope, setReportScope] =
    useState<TargetPerformanceScope>(
      user.role === 'VENDEDOR' ? 'FORMATURA' : 'GERAL',
    );
  const valid = mode !== 'custom' || (!!from && !!to && from <= to);
  const query = useMemo(() => {
    const params = new URLSearchParams({ mode });
    if (mode === 'year') params.set('year', year);
    if (mode === 'month') {
      params.set('year', year);
      params.set('month', month);
    }
    if (mode === 'custom') {
      params.set('from', from);
      params.set('to', to);
    }
    if (user.role === 'ADMIN' && owner) params.set('owner', owner);
    params.set('group', reportScope);
    return params.toString();
  }, [mode, year, month, from, to, owner, reportScope, user.role]);
  const { data, loading, error, retry } = useCommercialReport(query);
  const years = Array.from({ length: 7 }, (_, index) =>
    String(Number(today.slice(0, 4)) - 4 + index),
  );
  const months = [
    'Janeiro',
    'Fevereiro',
    'Março',
    'Abril',
    'Maio',
    'Junho',
    'Julho',
    'Agosto',
    'Setembro',
    'Outubro',
    'Novembro',
    'Dezembro',
  ];
  const attainment =
    data?.target_defined && data.team_target > 0
      ? (data.total_sold / data.team_target) * 100
      : null;
  const scopeLabel = REPORT_AREA_OPTIONS.find(
    (option) => option.value === reportScope,
  )!.label;
  const selectedSeller = owner
    ? team.find((person) => person.id === owner) || null
    : null;
  const segmentOptions =
    user.role === 'VENDEDOR'
      ? SELLER_SEGMENT_OPTIONS
      : REPORT_AREA_OPTIONS;
  return (
    <>
      <section className="panel report-filter-panel">
        <div className="report-filter-heading">
          <div>
            <strong>
              {user.role === 'VENDEDOR'
                ? 'Meu desempenho mensal'
                : 'Filtros do relatório'}
            </strong>
            <p>
              {user.role === 'VENDEDOR'
                ? 'Escolha o segmento e o período para acompanhar suas metas.'
                : 'Os resultados são atualizados automaticamente.'}
            </p>
          </div>
          <span>{loading ? 'Atualizando…' : 'Dados atualizados'}</span>
        </div>
        <div className={`report-filter-grid report-mode-${mode}`}>
          {user.role === 'ADMIN' && (
            <div className="filter-control">
              <span>Vendedor</span>
              <Picker
                label="Filtrar relatório por vendedor"
                value={owner}
                onChange={setOwner}
                options={sellerOptions(team)}
              />
            </div>
          )}
          <div className="filter-control report-area-control">
            <span>
              {user.role === 'VENDEDOR' ? 'Segmento' : 'Área comercial'}
            </span>
            <Picker
              label={
                user.role === 'VENDEDOR'
                  ? 'Selecionar segmento de desempenho'
                  : 'Filtrar relatório por área'
              }
              value={reportScope}
              onChange={(value) =>
                setReportScope(value as TargetPerformanceScope)
              }
              options={segmentOptions}
            />
          </div>
          {user.role === 'ADMIN' && (
            <div className="filter-control period-control">
              <span>Período</span>
              <div className="period-modes">
                {(
                  [
                    ['year', 'Ano'],
                    ['month', 'Mês'],
                    ['custom', 'Personalizado'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    type="button"
                    aria-pressed={mode === value}
                    onClick={() => setMode(value)}
                    key={value}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {user.role === 'VENDEDOR' || mode !== 'custom' ? (
            <>
              <div className="filter-control">
                <span>Ano</span>
                <Picker
                  label="Ano do relatório"
                  value={year}
                  onChange={setYear}
                  options={years.map((value) => ({ value, label: value }))}
                />
              </div>
              {(user.role === 'VENDEDOR' || mode === 'month') && (
                <div className="filter-control">
                  <span>Mês</span>
                  <Picker
                    label="Mês do relatório"
                    value={month}
                    onChange={setMonth}
                    options={months.map((label, index) => ({
                      value: String(index + 1),
                      label,
                    }))}
                  />
                </div>
              )}
            </>
          ) : (
            <>
              <label className="report-date-control">
                Data inicial
                <input
                  type="date"
                  value={from}
                  onChange={(event) => setFrom(event.target.value)}
                />
              </label>
              <label className="report-date-control">
                Data final
                <input
                  type="date"
                  min={from}
                  value={to}
                  onChange={(event) => setTo(event.target.value)}
                />
              </label>
            </>
          )}
        </div>
      </section>
      {!valid && (
        <p className="alert error">
          A data final deve ser igual ou posterior à inicial.
        </p>
      )}
      {error && (
        <p className="alert error" role="alert">
          {error} <button onClick={retry}>Tentar novamente</button>
        </p>
      )}
      {loading && (
        <div className="refresh-indicator">
          <LoaderCircle size={14} className="spin" />
          Atualizando relatório…
        </div>
      )}
      {data && valid && (
        <>
          {user.role === 'ADMIN' && <section
            className="commercial-kpis report-summary"
            aria-label="Indicadores de vendas"
          >
            <SummaryMetric
              icon={WalletCards}
              label={
                user.role === 'ADMIN' ? 'Total vendido' : 'Vendido por mim'
              }
              value={formatCurrency(data.total_sold)}
            />
            <SummaryMetric
              icon={TrendingUp}
              label="Ticket médio"
              value={formatCurrency(data.average_ticket)}
            />
            <SummaryMetric
              icon={FileCheck2}
              label="Contratos fechados"
              value={String(data.won_contracts)}
            />
            <SummaryMetric
              icon={Target}
              label="Meta do período"
              value={
                data.target_defined
                  ? formatCurrency(data.team_target)
                  : 'Não definida'
              }
              help={
                attainment === null
                  ? 'Sem meta no período'
                  : `${Math.round(attainment)}% atingida`
              }
            />
          </section>}

          {user.role === 'ADMIN' && <div className="sales-section-heading">
            <div>
              <h2>
                Gestão de vendas
              </h2>
              <p>
                {`Visão de ${scopeLabel} no período selecionado.`}
              </p>
            </div>
          </div>}
          {user.role === 'ADMIN' && (
            <section className="management-cards">
              <SummaryMetric
                icon={Users}
                label="Equipe"
                value={String(data.active_sellers)}
                help="vendedores ativos"
              />
              <SummaryMetric
                icon={WalletCards}
                label="Vendido pela equipe"
                value={formatCurrency(data.total_sold)}
                help={data.period.label}
              />
              <SummaryMetric
                icon={Target}
                label="Meta da equipe"
                value={
                  data.target_defined
                    ? formatCurrency(data.team_target)
                    : 'Não definida'
                }
                help={
                  attainment === null
                    ? 'Sem meta no período'
                    : `${Math.round(attainment)}% de atingimento`
                }
              />
              <SummaryMetric
                icon={TrendingUp}
                label="Projeção da equipe"
                value={
                  data.projection === null
                    ? '—'
                    : formatCurrency(data.projection)
                }
                help={
                  data.period.closed
                    ? 'Período encerrado'
                    : data.projection === null
                      ? 'Disponível no período atual'
                      : 'Com base no ritmo atual'
                }
              />
            </section>
          )}

          {data.monthly_targets &&
            (user.role === 'VENDEDOR' ? (
              <SellerMonthlyPerformance
                targets={data.monthly_targets}
                scope={reportScope}
              />
            ) : selectedSeller ? (
              <PersonalMonthlyTargets
                targets={data.monthly_targets}
                scope={reportScope}
                title={`Metas de ${selectedSeller.name}`}
              />
            ) : null)}

          <div
            className={
              user.role === 'VENDEDOR'
                ? 'sales-report-grid seller-sales-report-grid'
                : 'sales-report-grid'
            }
          >
            {user.role === 'ADMIN' && (
              <section className="panel ranking-panel">
                <div className="panel-heading">
                  <div>
                    <h2>Ranking de vendedores</h2>
                    <p>Ordenado pelo atingimento da meta.</p>
                  </div>
                </div>
                {data.ranking.length ? (
                  <div className="commercial-table-wrap">
                    <Table className="master-table">
                      <TableHeader>
                        <TableRow>
                          {[
                            '#',
                            'Vendedor',
                            'Grupo',
                            'Vendido',
                            'Meta',
                            'Atingimento',
                          ].map((heading) => (
                            <TableHead key={heading}>{heading}</TableHead>
                          ))}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.ranking.map((row, index) => (
                          <TableRow key={row.seller_id}>
                            <TableCell>
                              <span className="rank-number">{index + 1}</span>
                            </TableCell>
                            <TableCell>
                              <strong>{row.seller_name}</strong>
                            </TableCell>
                            <TableCell>
                              {scopeLabel}
                            </TableCell>
                            <TableCell>
                              <strong>{formatCurrency(row.realized)}</strong>
                            </TableCell>
                            <TableCell>
                              {row.has_target ? (
                                formatCurrency(row.amount)
                              ) : (
                                <span className="target-missing">
                                  Meta não definida
                                </span>
                              )}
                            </TableCell>
                            <TableCell>
                              {row.attainment === null ? (
                                '—'
                              ) : (
                                <span className="ranking-progress">
                                  <i>
                                    <b
                                      style={{
                                        width: `${Math.min(100, row.attainment)}%`,
                                      }}
                                    />
                                  </i>
                                  <strong>{Math.round(row.attainment)}%</strong>
                                </span>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <Empty
                    title="Ranking ainda vazio."
                    description="Ative vendedores e defina suas metas para acompanhar o desempenho."
                  />
                )}
              </section>
            )}
            <section className="panel recent-sales-panel">
              <div className="panel-heading">
                <div>
                  <h2>
                    {user.role === 'ADMIN'
                      ? 'Contratos fechados'
                      : 'Minhas vendas'}
                  </h2>
                  <p>Vendas mais recentes do período.</p>
                </div>
              </div>
              {data.sales.length ? (
                data.sales.slice(0, 8).map((sale) => (
                  <button
                    className="recent-sale"
                    onClick={() => onOpen(sale)}
                    key={sale.id}
                  >
                    <span>
                      <strong>{sale.client}</strong>
                      <small>
                        {sale.owner_name} · {sale.category}
                      </small>
                    </span>
                    <span>
                      <b>{formatCurrency(sale.opportunity_value)}</b>
                      <small>
                        {sale.opportunity_closed_at
                          ? dayLabel(sale.opportunity_closed_at)
                          : '—'}
                      </small>
                    </span>
                    <ArrowUpRight size={15} />
                  </button>
                ))
              ) : (
                <p className="muted empty-inline">
                  Nenhum contrato fechado neste período.
                </p>
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}
