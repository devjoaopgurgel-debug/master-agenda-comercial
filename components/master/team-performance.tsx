'use client';
import { paceLevel } from '@/lib/performance-pace';
import { lastDayOfMonth } from '@/lib/report-catalog';
import { ExportReport } from './report-center';
import { useEffect, useState } from 'react';
import {
  BellRing,
  FileCheck2,
  History,
  LoaderCircle,
  Pencil,
  Save,
  ShieldAlert,
  Target,
  Trash2,
  TrendingUp,
  UserPlus,
  Users,
  WalletCards,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { api, Empty, Picker } from './shared';
import { ProfileAvatar } from './profile-photo';
import { WeeklyTargets } from './weekly-targets';
import { ContextHelp } from './context-help';
import { PerformanceMetricCard } from './performance-metric-card';
import {
  AREA_LABEL,
  dateKey,
  dayLabel,
  formatCurrency,
  timeLabel,
  type CommercialSummary,
  type PerformanceAlertMonitor,
  type PerformanceAlertSettings,
  type PerformanceMetricAlert,
  type SalesTarget,
  type TargetHistory,
  type TargetMetricProgress,
  type TargetPerformanceScope,
  type TargetPerformanceSummary,
} from '@/lib/domain';

type TargetResponse = {
  year: number;
  month: number;
  closed: boolean;
  rows: SalesTarget[];
  summary: CommercialSummary;
  segment_summaries: Record<TargetPerformanceScope, TargetPerformanceSummary>;
};
type FormValues = {
  adhesions: string;
  contracts: string;
  formaturaRevenue: string;
  corporateSocialRevenue: string;
};
const emptyValues: FormValues = {
  adhesions: '',
  contracts: '',
  formaturaRevenue: '',
  corporateSocialRevenue: '',
};
const monthOptions = [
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

function valuesFor(row: SalesTarget | undefined): FormValues {
  const targets = row?.targets;
  if (!targets) return emptyValues;
  return {
    adhesions:
      targets.formatura.adhesions?.target == null
        ? ''
        : String(targets.formatura.adhesions.target),
    contracts:
      targets.formatura.contracts?.target == null
        ? ''
        : String(targets.formatura.contracts.target),
    formaturaRevenue:
      targets.formatura.revenue.target == null
        ? ''
        : String(targets.formatura.revenue.target),
    corporateSocialRevenue:
      targets.corporate_social.revenue.target == null
        ? ''
        : String(targets.corporate_social.revenue.target),
  };
}

export function TeamPerformance({
  onMessage,
}: {
  onMessage: (message: string) => void;
}) {
  const [period, setPeriod] = useState(dateKey().slice(0, 7));
  const [data, setData] = useState<TargetResponse | null>(null);
  const [selectedSeller, setSelectedSeller] = useState('');
  const [draft, setDraft] = useState<{
    key: string;
    values: FormValues;
  } | null>(null);
  const [segments, setSegments] = useState<{key:string; formatura:boolean; corporateSocial:boolean}|null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [historySeller, setHistorySeller] = useState<SalesTarget | null>(null);
  const [performanceScope, setPerformanceScope] =
    useState<TargetPerformanceScope>('GERAL');
  const [editingTargets, setEditingTargets] = useState(false);
  const [activeView, setActiveView] = useState<'resumo' | 'metas' | 'alertas'>('resumo');
  const [goalPeriod,setGoalPeriod]=useState<'monthly'|'weekly'>('monthly');
  const [alertToRelease, setAlertToRelease] =
    useState<PerformanceMetricAlert | null>(null);
  const [releasingAlert, setReleasingAlert] = useState(false);
  const [alertToReactivate, setAlertToReactivate] =
    useState<PerformanceMetricAlert | null>(null);
  const [reactivatingAlert, setReactivatingAlert] = useState(false);

  useEffect(() => {
    let current = true;
    const [year, month] = period.split('-');
    queueMicrotask(() => {
      if (current) {
        setLoading(true);
        setData(null);
        setError('');
      }
    });
    api<TargetResponse>(`/api/targets?year=${year}&month=${Number(month)}`)
      .then((response) => {
        if (!current) return;
        setData(response);
        setSelectedSeller((selected) =>
          response.rows.some((row) => row.seller_id === selected)
            ? selected
            : '',
        );
      })
      .catch((cause) => current && setError(cause.message))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [period, revision]);

  const selected = data?.rows.find((row) => row.seller_id === selectedSeller);
  const hasActiveTargets = Boolean(
    selected?.targets?.formatura.id ||
      selected?.targets?.corporate_social.id,
  );
  const draftKey = `${period}:${selectedSeller}`;
  const values = draft?.key === draftKey ? draft.values : valuesFor(selected);
  const selectedSegments = segments?.key === draftKey
    ? segments
    : {
        key: draftKey,
        formatura: Boolean(selected?.targets?.formatura.id),
        corporateSocial: Boolean(selected?.targets?.corporate_social.id),
      };
  const toggleSegment = (name: 'formatura' | 'corporateSocial', checked: boolean) =>
    setSegments({ ...selectedSegments, [name]: checked });
  const updateValues = (change: Partial<FormValues>) =>
    setDraft({
      key: draftKey,
      values: { ...values, ...change },
    });
  const performanceFor = (row: SalesTarget) => {
    if (performanceScope === 'GERAL')
      return {
        target: row.amount,
        defined: row.has_target,
        realized: row.realized,
        attainment: row.attainment,
      };
    const segment =
      performanceScope === 'FORMATURA'
        ? row.targets!.formatura
        : row.targets!.corporate_social;
    const target = segment.revenue.target;
    const realized = segment.revenue.realized || 0;
    return {
      target: target || 0,
      defined: target !== null,
      realized,
      attainment:
        target !== null && target > 0 ? (realized / target) * 100 : null,
    };
  };
  const highlights = [...(data?.rows || [])]
    .map((row) => ({ row, performance: performanceFor(row) }))
    .filter(({ performance }) => performance.attainment !== null)
    .sort(
      (a, b) =>
        (b.performance.attainment || 0) - (a.performance.attainment || 0),
    )
    .slice(0, 3);
  const segmentSummary = data?.segment_summaries[performanceScope];
  const performanceLabel =
    performanceScope === 'GERAL'
      ? 'Geral'
      : performanceScope === 'FORMATURA'
        ? 'Formatura'
        : 'Corporativo / Social';

  function numericValue(value: string, integer: boolean) {
    if (!value.trim()) return null;
    const number = Number(value);
    if (
      !Number.isFinite(number) ||
      number < 0 ||
      (integer && !Number.isInteger(number))
    )
      return null;
    return number;
  }

  async function save() {
    if (!selected?.targets || !data) return;
    if (!selectedSegments.formatura && !selectedSegments.corporateSocial) {
      onMessage('Marque Formatura, Corporativo / Social ou ambos para salvar.');
      return;
    }
    const adhesions = selectedSegments.formatura ? numericValue(values.adhesions, true) : null;
    const contracts = selectedSegments.formatura ? numericValue(values.contracts, true) : null;
    const formaturaRevenue = selectedSegments.formatura ? numericValue(values.formaturaRevenue, false) : null;
    const corporateSocialRevenue = selectedSegments.corporateSocial ? numericValue(values.corporateSocialRevenue, false) : null;
    if ((selectedSegments.formatura && (adhesions === null || contracts === null || formaturaRevenue === null)) ||
        (selectedSegments.corporateSocial && corporateSocialRevenue === null)) {
      onMessage('Preencha apenas os campos das áreas marcadas com valores válidos. Utilize 0 somente quando a meta for realmente zero.');
      return;
    }
    setSaving(true);
    try {
      await api(`/api/targets/${selected.seller_id}`, {
        method: 'PUT',
        body: JSON.stringify({
          year: data.year,
          month: data.month,
          ...(selectedSegments.formatura ? {
            formatura: {
              adhesions_target: adhesions,
              contracts_target: contracts,
              revenue_target: formaturaRevenue,
              version: selected.targets.formatura.version,
            },
          } : {}),
          ...(selectedSegments.corporateSocial ? {
            corporate_social: {
              revenue_target: corporateSocialRevenue,
              version: selected.targets.corporate_social.version,
            },
          } : {}),
        }),
      });
      onMessage(`Metas de ${selected.seller_name} salvas com sucesso.`);
      setDraft(null);
      setSegments(null);
      setRevision((value) => value + 1);
    } catch (cause) {
      onMessage(
        cause instanceof Error ? cause.message : 'Não foi possível salvar as metas.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function archive() {
    if (!selected?.targets || !data || !hasActiveTargets) return;
    const formaturaVersion = selected.targets.formatura.version;
    const corporateSocialVersion = selected.targets.corporate_social.version;
    if ((selected.targets.formatura.id && formaturaVersion === null) ||
        (selected.targets.corporate_social.id && corporateSocialVersion === null)) {
      onMessage('Atualize a página antes de excluir estas metas.');
      return;
    }
    setArchiving(true);
    try {
      await api(`/api/targets/${selected.seller_id}`, {
        method: 'DELETE',
        body: JSON.stringify({
          year: data.year,
          month: data.month,
          versions: {
            ...(formaturaVersion !== null ? { formatura: formaturaVersion } : {}),
            ...(corporateSocialVersion !== null ? { corporate_social: corporateSocialVersion } : {}),
          },
        }),
      });
      onMessage(`Metas de ${selected.seller_name} excluídas com sucesso.`);
      setConfirmArchive(false);
      setDraft(null);
      setRevision((value) => value + 1);
    } catch (cause) {
      onMessage(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível excluir as metas.',
      );
    } finally {
      setArchiving(false);
    }
  }

  async function releaseAlert() {
    if (!alertToRelease) return;
    setReleasingAlert(true);
    try {
      await api(`/api/performance-alerts/${alertToRelease.id}`, {
        method: 'DELETE',
      });
      onMessage('Alerta removido para esta métrica.');
      setAlertToRelease(null);
      setRevision((value) => value + 1);
    } catch (cause) {
      onMessage(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível remover o alerta.',
      );
    } finally {
      setReleasingAlert(false);
    }
  }

  async function reactivateAlert() {
    if (!alertToReactivate) return;
    setReactivatingAlert(true);
    try {
      await api(`/api/performance-alerts/${alertToReactivate.id}/reactivate`, {
        method: 'POST',
      });
      onMessage('Alerta reativado para esta métrica.');
      setAlertToReactivate(null);
      setRevision((value) => value + 1);
    } catch (cause) {
      onMessage(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível reativar o alerta.',
      );
    } finally {
      setReactivatingAlert(false);
    }
  }

  if (loading && !data)
    return (
      <div className="loading-state">
        <LoaderCircle className="spin" size={24} />
        <span>Carregando metas comerciais...</span>
      </div>
    );

  return (
    <>
      <nav className="performance-mode-tabs" aria-label="Seções do acompanhamento">
        {([
          { id: 'resumo', label: 'Desempenho', period: null },
          { id: 'metas', label: 'Metas mensais', period: 'monthly' },
          { id: 'metas', label: 'Metas semanais', period: 'weekly' },
          { id: 'alertas', label: 'Configuração de alertas', period: null },
        ] as const).map(item => {
          const current = activeView === item.id && (!item.period || item.period === goalPeriod);
          return <button key={item.label} type="button" aria-current={current ? 'page' : undefined}
            className={current ? 'active' : ''} onClick={() => {
              setActiveView(item.id);
              if (item.period) {
                setGoalPeriod(item.period);
                setEditingTargets(true);
              }
            }}><strong>{item.label}</strong></button>;
        })}
      </nav>
      {activeView!=='alertas' && !(activeView==='metas' && goalPeriod==='weekly' && selected) && <ExportReport module="desempenho" defaults={{owner:selectedSeller,segment:performanceScope,from:period+'-01',to:lastDayOfMonth(Number(period.slice(0,4)),Number(period.slice(5))),kind:activeView==='metas' && goalPeriod==='weekly'?'metas-semanais':'metas-mensais'}}/>}
      {activeView!=='alertas' && <section className="panel target-selection-panel">
        <div className="target-selection-heading">
          <span>{activeView==='resumo'?'Consultar desempenho':'Escolher responsável'}</span>
        </div>
        <div className="commercial-toolbar target-config-toolbar">
        <div className="filter-control">
          <span>Vendedor</span>
          <Picker
            label="Selecionar vendedor"
            value={selectedSeller}
            onChange={(sellerId) => {
              setSelectedSeller(sellerId);
              setEditingTargets(activeView === 'metas');
            }}
            placeholder="Selecione um vendedor"
            options={(data?.rows || []).map((row) => ({
              value: row.seller_id,
              label: row.seller_name,
            }))}
          />
        </div>
        {(activeView==='resumo'||goalPeriod==='monthly') && <>
        <div className="filter-control">
          <span>Mês</span>
          <Picker
            label="Selecionar mês"
            value={String(Number(period.slice(5, 7)))}
            onChange={(month) =>
              setPeriod(`${period.slice(0, 4)}-${month.padStart(2, '0')}`)
            }
            options={monthOptions.map((label, index) => ({
              value: String(index + 1),
              label,
            }))}
          />
        </div>
        <div className="filter-control">
          <span>Ano</span>
          <Picker
            label="Selecionar ano"
            value={period.slice(0, 4)}
            onChange={(year) => setPeriod(`${year}-${period.slice(5, 7)}`)}
            options={Array.from(
              { length: new Date().getFullYear() + 11 - 2020 },
              (_, index) => {
                const year = String(2020 + index);
                return { value: year, label: year };
              },
            )}
          />
        </div>
        {data?.closed && (
          <span className="period-badge">Período encerrado</span>
        )}
        </>}
        </div>
        {data && activeView === 'resumo' && (
          <div className="team-performance-filter">
            <span>Segmento comercial</span>
            <nav aria-label="Grupo comercial do desempenho">
              {[
                { value: 'GERAL' as const, label: 'Geral' },
                { value: 'FORMATURA' as const, label: 'Formatura' },
                {
                  value: 'CORPORATIVO_SOCIAL' as const,
                  label: 'Corporativo / Social',
                },
              ].map((option) => (
                <button
                  key={option.value}
                  aria-pressed={performanceScope === option.value}
                  onClick={() => setPerformanceScope(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </nav>
          </div>
        )}
      </section>}
      {error && (
        <p className="alert error" role="alert">
          {error}{' '}
          <button onClick={() => setRevision((value) => value + 1)}>
            Tentar novamente
          </button>
        </p>
      )}
      {data && (
        <>
          {!selected && activeView === 'resumo' && <section
            className="commercial-kpis team-kpis"
            aria-label="Indicadores da equipe"
          >
            <CommercialMetric
              icon={Users}
              label="Vendedores ativos"
              value={String(data.summary.active_sellers)}
            />
            <CommercialMetric
              icon={Target}
              label="Meta total de faturamento"
              value={
                segmentSummary?.target_defined
                  ? formatCurrency(segmentSummary.team_target)
                  : 'Não definida'
              }
            />
            <CommercialMetric
              icon={TrendingUp}
              label="Faturamento realizado"
              value={formatCurrency(segmentSummary?.total_sold || 0)}
            />
            <CommercialMetric
              icon={TrendingUp}
              label="Taxa de conversão"
              value={`${Math.round(segmentSummary?.conversion_rate || 0)}%`}
              help="Ganhos ÷ (ganhos + perdas)"
            />
          </section>}
          {selected && activeView === 'resumo' && (
            <SellerPerformanceDashboard
              seller={selected}
              scope={performanceScope}
              period={`${monthOptions[data.month - 1]} de ${data.year}`}
              onRemoveAlert={setAlertToRelease}
              onReactivateAlert={setAlertToReactivate}
            />
          )}
          {activeView === 'metas' && goalPeriod==='monthly' && <section className="panel target-panel segmented-target-panel">
            <div className="panel-heading">
              <div>
                <h2 className="studio-heading-with-help">Metas mensais <ContextHelp title="Metas mensais">Cada segmento e mês é independente. Selecione apenas os segmentos que deseja editar. Uma meta semanal não muda a mensal.</ContextHelp></h2>
                <p>
                  {selected
                    ? `${selected.seller_name} · ${monthOptions[data.month - 1]} de ${data.year}`
                    : 'Defina objetivos mensais de Formatura e Corporativo / Social.'}
                </p>
              </div>
              {selected && (
                <div className="target-panel-actions">
                  <button
                    className="secondary"
                    onClick={() => setHistorySeller(selected)}
                  >
                    <History size={16} /> Histórico
                  </button>
                  <button
                    className="secondary"
                    aria-pressed={editingTargets}
                    onClick={() => setEditingTargets((open) => !open)}
                  >
                    <Pencil size={16} />
                    {editingTargets ? 'Ocultar formulário' : 'Editar metas'}
                  </button>
                </div>
              )}
            </div>
            {!data.rows.length ? (
              <Empty
                title="Nenhum vendedor ativo."
                description="Convide e ative vendedores para definir metas comerciais."
              />
            ) : !selected ? (
              <Empty
                title="Selecione uma vendedora."
                description="Escolha a vendedora, o mês e o ano para consultar ou definir as metas."
              />
            ) : !editingTargets ? (
              <TargetEditPrompt
                sellerName={selected.seller_name}
                hasActiveTargets={hasActiveTargets}
              />
            ) : (
              <>
                <div className="target-seller-summary">
                  <ProfileAvatar
                    person={{
                      id: selected.seller_id,
                      name: selected.seller_name,
                      avatar_updated_at: selected.seller_avatar_updated_at,
                    }}
                  />
                  <span>
                    <strong>{selected.seller_name}</strong>
                    <small>
                      {selected.commercial_areas
                        .map((area) => AREA_LABEL[area])
                        .join(' · ')}
                    </small>
                  </span>
                </div>
                {selected.targets?.legacy_revenue_target !== null &&
                  selected.targets?.legacy_revenue_target !== undefined && (
                    <p className="legacy-target-note">
                      A meta histórica consolidada de{' '}
                      <strong>
                        {formatCurrency(selected.targets.legacy_revenue_target)}
                      </strong>{' '}
                      permanece preservada. Ao salvar, os novos blocos passam a
                      orientar o acompanhamento deste mês.
                    </p>
                  )}
                <div className="target-segment-options">
                  <label><input type="checkbox" checked={selectedSegments.formatura}
                    onChange={event => toggleSegment('formatura',event.target.checked)}/>
                    <span>Formatura</span></label>
                  <label><input type="checkbox" checked={selectedSegments.corporateSocial}
                    onChange={event => toggleSegment('corporateSocial',event.target.checked)}/>
                    <span>Corporativo / Social</span></label>
                  <small>Escolha uma ou as duas áreas. Desmarcar não exclui metas já salvas.</small>
                </div>
                <div className="segmented-target-grid">
                  {selectedSegments.formatura && (
                  <TargetBlock
                    title="Formatura"
                    description="Adesões, contratos e faturamento da área de Formatura."
                  >
                    <TargetInput
                      label="Meta de adesões"
                      value={values.adhesions}
                      integer
                      onChange={(value) => updateValues({ adhesions: value })}
                    />
                    <TargetInput
                      label="Meta de contratos"
                      value={values.contracts}
                      integer
                      onChange={(value) => updateValues({ contracts: value })}
                    />
                    <TargetInput
                      label="Meta de faturamento"
                      value={values.formaturaRevenue}
                      currency
                      onChange={(value) =>
                        updateValues({ formaturaRevenue: value })
                      }
                    />
                    <div className="target-realized-list">
                      <ProgressRow
                        icon={UserPlus}
                        label="Meta de adesões"
                        progress={selected.targets?.formatura.adhesions || null}
                        unavailable={String(selected.targets?.formatura.adhesions?.target ?? 'Não definida')}
                      />
                      <ProgressRow
                        icon={FileCheck2}
                        label="Contratos realizados"
                        progress={selected.targets?.formatura.contracts || null}
                      />
                      <ProgressRow
                        icon={WalletCards}
                        label="Faturamento realizado"
                        progress={selected.targets?.formatura.revenue || null}
                        currency
                      />
                    </div>
                  </TargetBlock>
                  )}
                  {selectedSegments.corporateSocial && (
                  <TargetBlock
                    title="Corporativo / Social"
                    description="Faturamento de Corporativo, Casamento, Batizado e Aniversário."
                  >
                    <TargetInput
                      label="Meta de faturamento"
                      value={values.corporateSocialRevenue}
                      currency
                      onChange={(value) =>
                        updateValues({ corporateSocialRevenue: value })
                      }
                    />
                    <div className="target-realized-list">
                      <ProgressRow
                        icon={WalletCards}
                        label="Faturamento realizado"
                        progress={
                          selected.targets?.corporate_social.revenue || null
                        }
                        currency
                      />
                    </div>
                  </TargetBlock>
                  )}
                </div>
                <div className="target-save-row">
                  <span>
                    Meta total de faturamento:{' '}
                    <strong>
                      {formatCurrency(
                        (selectedSegments.formatura ? Number(values.formaturaRevenue) || 0 : 0) +
                          (selectedSegments.corporateSocial ? Number(values.corporateSocialRevenue) || 0 : 0),
                      )}
                    </strong>
                  </span>
                  <div className="target-save-actions">
                    {hasActiveTargets && (
                      <button
                        className="target-delete-button"
                        disabled={saving || archiving}
                        onClick={() => setConfirmArchive(true)}
                      >
                        <Trash2 size={17} /> Excluir metas do mês
                      </button>
                    )}
                    <button
                      className="primary"
                      disabled={saving || archiving}
                      onClick={() => void save()}
                    >
                      {saving ? (
                        <LoaderCircle className="spin" size={17} />
                      ) : (
                        <Save size={17} />
                      )}
                      {saving
                        ? 'Salvando...'
                        : hasActiveTargets
                          ? 'Salvar alterações'
                          : 'Salvar metas'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>}
          {activeView === 'metas' && goalPeriod==='weekly' &&
            (selected ? <WeeklyTargets sellerId={selected.seller_id} onMessage={onMessage} /> : <section className="panel"><Empty title="Escolha um vendedor" description="Selecione o responsável para cadastrar as metas semanais."/></section>)}
          {activeView === 'alertas' && <AlertConfiguration onMessage={onMessage} />}
          {!selected && activeView === 'resumo' && <div className="team-performance-grid">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h2>Faturamento da equipe no mês</h2>
                  <p>
                    {performanceLabel} · comparativo entre meta e vendas ganhas.
                  </p>
                </div>
              </div>
              {data.rows.length ? (
                data.rows.map((row) => {
                  const performance = performanceFor(row);
                  return (
                    <div className="performance-row" key={row.seller_id}>
                      <strong>{row.seller_name}</strong>
                      <div>
                        <span
                          style={{
                            width: `${performance.target ? Math.min(100, performance.attainment || 0) : 0}%`,
                          }}
                        />
                      </div>
                      <small>
                        {formatCurrency(performance.realized)}
                        {performance.defined
                          ? ` de ${formatCurrency(performance.target)}`
                          : ' · meta não definida'}
                      </small>
                    </div>
                  );
                })
              ) : (
                <p className="muted">
                  O desempenho aparecerá quando a equipe for formada.
                </p>
              )}
            </section>
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h2>Destaques da equipe</h2>
                  <p>Maiores atingimentos de faturamento no mês.</p>
                </div>
              </div>
              {highlights.length ? (
                highlights.map(({ row, performance }, index) => (
                  <div className="highlight-row" key={row.seller_id}>
                    <ProfileAvatar
                      person={{
                        id: row.seller_id,
                        name: row.seller_name,
                        avatar_updated_at: row.seller_avatar_updated_at,
                      }}
                    />
                    <div>
                      <strong>{row.seller_name}</strong>
                      <small>
                        {Math.round(performance.attainment || 0)}% da meta
                      </small>
                    </div>
                    <b>{index + 1}º</b>
                  </div>
                ))
              ) : (
                <p className="muted">
                  Defina metas para visualizar os destaques.
                </p>
              )}
            </section>
          </div>}
        </>
      )}
      {historySeller && (
        <TargetHistoryDialog
          seller={historySeller}
          onClose={() => setHistorySeller(null)}
        />
      )}
      {confirmArchive && selected && data && (
        <Dialog open onOpenChange={(open) => !open && setConfirmArchive(false)}>
          <DialogContent className="master-dialog confirmation-dialog">
            <DialogTitle>Excluir metas do mês?</DialogTitle>
            <DialogDescription>
              Deseja excluir as metas de {selected.seller_name} de{' '}
              {monthOptions[data.month - 1]}/{data.year}? Os valores deixarão de
              aparecer nas metas ativas, mas o histórico será preservado.
            </DialogDescription>
            <div className="editor-actions">
              <button
                className="secondary"
                disabled={archiving}
                onClick={() => setConfirmArchive(false)}
              >
                Cancelar
              </button>
              <button
                className="target-delete-confirm"
                disabled={archiving}
                onClick={() => void archive()}
              >
                {archiving ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <Trash2 size={17} />
                )}
                {archiving ? 'Excluindo...' : 'Excluir metas'}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {alertToRelease && (
        <Dialog
          open
          onOpenChange={(open) => !open && setAlertToRelease(null)}
        >
          <DialogContent className="master-dialog confirmation-dialog">
            <DialogTitle>Remover alerta?</DialogTitle>
            <DialogDescription>
              O alerta será liberado somente para esta métrica e este período.
              A meta e o histórico comercial não serão alterados.
            </DialogDescription>
            <div className="editor-actions">
              <button
                className="secondary"
                disabled={releasingAlert}
                onClick={() => setAlertToRelease(null)}
              >
                Cancelar
              </button>
              <button
                className="target-delete-confirm"
                disabled={releasingAlert}
                onClick={() => void releaseAlert()}
              >
                {releasingAlert ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <ShieldAlert size={17} />
                )}
                {releasingAlert ? 'Removendo...' : 'Remover alerta'}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {alertToReactivate && (
        <Dialog
          open
          onOpenChange={(open) => !open && setAlertToReactivate(null)}
        >
          <DialogContent className="master-dialog confirmation-dialog">
            <DialogTitle>Reativar alerta?</DialogTitle>
            <DialogDescription>
              Reativar o monitoramento desta métrica? O mesmo alerta voltará a
              ficar ativo neste período.
            </DialogDescription>
            <div className="editor-actions">
              <button
                className="secondary"
                disabled={reactivatingAlert}
                onClick={() => setAlertToReactivate(null)}
              >
                Cancelar
              </button>
              <button
                className="primary"
                disabled={reactivatingAlert}
                onClick={() => void reactivateAlert()}
              >
                {reactivatingAlert ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <BellRing size={17} />
                )}
                {reactivatingAlert ? 'Reativando...' : 'Reativar alerta'}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function AlertConfiguration({ onMessage }: { onMessage: (message: string) => void }) {
  const [settings, setSettings] = useState<PerformanceAlertSettings | null>(null);
  const [baseline,setBaseline]=useState('');
  const [expected,setExpected]=useState('100');
  const [actual,setActual]=useState('80');
  const [simMetric,setSimMetric]=useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    api<PerformanceAlertSettings>('/api/performance-alerts/settings')
      .then(value=>{if(current){setSettings(value);setBaseline(JSON.stringify(value));}})
      .catch((cause) => current && setError(cause.message || 'Não foi possível carregar a configuração de alertas.'))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, []);

  const update = (change: Partial<PerformanceAlertSettings>) =>
    setSettings((current) => (current ? { ...current, ...change } : current));
  const updateMonitor = (
    segment: PerformanceAlertMonitor['segment'],
    metric: PerformanceAlertMonitor['metric'],
    enabled: boolean,
  ) =>
    setSettings((current) =>
      current
        ? {
            ...current,
            monitors: current.monitors.map((monitor) =>
              monitor.segment === segment && monitor.metric === metric
                ? { ...monitor, enabled }
                : monitor,
            ),
          }
        : current,
    );

  async function save() {
    if (!settings) return;
    if (settings.attention_min > settings.on_track_min) {
      onMessage('Atenção não pode ser maior que No ritmo.');
      return;
    }
    setSaving(true);
    try {
      const saved = await api<PerformanceAlertSettings>(
        '/api/performance-alerts/settings',
        {
          method: 'PUT',
          body: JSON.stringify({
            enabled: settings.enabled,
            starts_on_day: Number(settings.starts_on_day),
            on_track_min: Number(settings.on_track_min),
            attention_min: Number(settings.attention_min),
            monitors: settings.monitors,
          }),
        },
      );
      setSettings(saved);
      setBaseline(JSON.stringify(saved));
      onMessage('Configuração de alertas salva.');
    } catch (cause) {
      onMessage(cause instanceof Error ? cause.message : 'Não foi possível salvar a configuração de alertas.');
    } finally {
      setSaving(false);
    }
  }

  const monitorEnabled = (
    segment: PerformanceAlertMonitor['segment'],
    metric: PerformanceAlertMonitor['metric'],
  ) => settings?.monitors.find((item) => item.segment === segment && item.metric === metric)?.enabled || false;

  const dirty=!!settings && JSON.stringify(settings)!==baseline;
  const valid=!!settings && settings.starts_on_day>=1 && settings.starts_on_day<=31 && Number.isInteger(settings.starts_on_day) &&
    settings.attention_min>=0 && settings.attention_min<=settings.on_track_min && settings.on_track_min<=100;
  const pace=expected!=='' && actual!=='' && Number(expected)>0 && Number(actual)>=0 ? Number(actual)*100/Number(expected):null;
  const level=settings && pace!==null && valid ? paceLevel(pace,settings):null;
  const levels={NO_RITMO:'No ritmo',ATENCAO:'Atenção',CRITICO:'Crítico'};
  const metrics:string[]=settings?.monitors.filter(m=>m.enabled).map(m=>m.metric==='CONTRATOS'?'Contratos de Formatura':m.segment==='FORMATURA'?'Faturamento de Formatura':'Faturamento Corporativo / Social') ?? [];
  const selectedMetric=metrics.includes(simMetric)?simMetric:metrics[0];
  return (
    <details className="panel alert-configuration-panel" open>
      <summary className="alert-configuration-summary">
        <span className="alert-configuration-title">
          <i><BellRing size={18} /></i>
          <strong>Configurar alertas</strong>
        </span>
        <span className="alert-configuration-description">
          Defina quando o acompanhamento sinaliza métricas abaixo do ritmo esperado.
        </span>
        <span className="alert-configuration-toggle" aria-hidden="true" />
      </summary>
      <div className="alert-configuration-body">
      {loading ? (
        <div className="alert-config-loading"><LoaderCircle className="spin" size={18} /> Carregando configuração...</div>
      ) : error ? (
        <p className="alert error" role="alert">{error}</p>
      ) : settings ? (
        <fieldset disabled={saving} className="alert-config-content">
          <label className="alert-master-switch">
            <input
              type="checkbox"
              aria-label="Sistema de alertas ativo"
              checked={settings.enabled}
              onChange={(event) => update({ enabled: event.target.checked })}
            />
            <span>
              <strong>Sistema de alertas ativo</strong>
              <small>Se desativar, o sistema deixa de iniciar alertas por desempenho abaixo do ritmo.</small>
            </span>
          </label>
          <div className="studio-alert-step">
            <h3>Métricas monitoradas</h3>
            <p>O vendedor recebe o aviso no sino da própria conta. A administração acompanha o alerta no painel da equipe.</p>
          </div>
          <div className="alert-monitor-grid">
            <AlertMonitor
              label="Faturamento de Formatura"
              checked={monitorEnabled('FORMATURA', 'FATURAMENTO')}
              onChange={(enabled) => updateMonitor('FORMATURA', 'FATURAMENTO', enabled)}
            />
            <AlertMonitor
              label="Contratos de Formatura"
              checked={monitorEnabled('FORMATURA', 'CONTRATOS')}
              onChange={(enabled) => updateMonitor('FORMATURA', 'CONTRATOS', enabled)}
            />
            <AlertMonitor
              label="Faturamento Corporativo / Social"
              checked={monitorEnabled('CORPORATIVO_SOCIAL', 'FATURAMENTO')}
              onChange={(enabled) => updateMonitor('CORPORATIVO_SOCIAL', 'FATURAMENTO', enabled)}
            />
          </div>
          <section className="studio-alert-step"><h3 className="studio-heading-with-help">Sensibilidade dos alertas <ContextHelp title="Ritmo esperado">Na metade do mês, o esperado é metade da meta. Se o esperado hoje for R$ 10 mil e a venda for R$ 8 mil, o ritmo é 80%.</ContextHelp></h3>
          <p>Compare o realizado com a parte da meta esperada até hoje.</p>
          <div className="pace-scale" aria-hidden><i style={{flex:settings.attention_min}}/><i style={{flex:Math.max(0,settings.on_track_min-settings.attention_min)}}/><i style={{flex:Math.max(0,100-settings.on_track_min)}}/></div>
          <p className="alert-config-help">No ritmo a partir de {settings.on_track_min}% do esperado.{' '}
            {settings.attention_min < settings.on_track_min
              ? `Atenção entre ${settings.attention_min}% e menos de ${settings.on_track_min}%.`
              : 'Sem faixa intermediária de Atenção.'}{' '}
            Abaixo de {settings.attention_min}%, o nível é Crítico.</p>
          <details className="pace-advanced"><summary>Ajustar dia de início e limites</summary>
          <div className="alert-config-fields">
            <TargetInput
              label="Primeiro dia da avaliação"
              value={String(settings.starts_on_day)}
              integer
              onChange={(value) => update({ starts_on_day: Number(value) })}
            />
            <TargetInput
              label="No ritmo (mínimo %)"
              value={String(settings.on_track_min)}
              onChange={(value) => update({ on_track_min: Number(value) })}
            />
            <TargetInput
              label="Atenção (mínimo %)"
              value={String(settings.attention_min)}
              onChange={(value) => update({ attention_min: Number(value) })}
            />
          </div>
          </details></section>
          <section className="studio-alert-step"><h3>Simular um resultado</h3>
            <p>Use a mesma unidade nos dois campos. A simulação compara o ritmo de hoje e não grava dados.</p>
            <div className="pace-inputs"><label>Esperado até hoje<input type="number" min="0.01" step="any" value={expected} onChange={e=>setExpected(e.target.value)}/></label>
              <label>Realizado até hoje<input type="number" min="0" step="any" value={actual} onChange={e=>setActual(e.target.value)}/></label>
              {metrics.length>0 && <label>Métrica da prévia<select value={selectedMetric} onChange={e=>setSimMetric(e.target.value)}>{metrics.map(m=><option key={m}>{m}</option>)}</select></label>}</div>
            <output>{level && pace!==null ? levels[level]+' · '+pace.toLocaleString('pt-BR',{maximumFractionDigits:1})+'% do esperado':'Confira os limites e informe um valor esperado positivo.'}</output>
          </section>
          <div className="studio-alert-preview" aria-live="polite"><strong>Prévia do aviso</strong>
            <p>{!settings.enabled?'Alertas desativados.':!selectedMetric?'Nenhuma métrica selecionada.':!level?'Confira os valores da simulação.':level==='NO_RITMO'?selectedMetric+' está no ritmo. Nenhum novo aviso.':levels[level]+' · '+selectedMetric+' está abaixo do ritmo esperado neste mês.'}</p>
            <small>A simulação considera a avaliação a partir do dia {settings.starts_on_day}, com meta em aberto. Um alerta já ativo continua até atingir a meta ou ser liberado pela administração.</small>
          </div>
          <details className="pace-advanced"><summary>Outros avisos internos</summary><p><strong>Agenda semanal.</strong> No domingo, o aviso considera a próxima semana. Nos demais dias, considera a semana atual.</p><p><strong>Oportunidades paradas.</strong> Negociações abertas há sete dias ou mais sem atualização aparecem na central de atenção.</p></details>
          <div className="alert-config-actions">
            <output>{!valid?'Confira o dia (1 a 31) e os limites (0 a 100, Atenção até No ritmo).':dirty?'Alterações não salvas':'Configuração salva'}</output>
            <button className="secondary" disabled={saving || !dirty || !valid} onClick={() => void save()}>
              {saving ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />}
              {saving ? 'Salvando...' : 'Salvar configuração'}
            </button>
          </div>
        </fieldset>
      ) : null}
      </div>
    </details>
  );
}

function AlertMonitor({ label, checked, onChange }: { label: string; checked: boolean; onChange: (enabled: boolean) => void }) {
  return (
    <label className="alert-monitor-option">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function SellerPerformanceDashboard({
  seller,
  scope,
  period,
  onRemoveAlert,
  onReactivateAlert,
}: {
  seller: SalesTarget;
  scope: TargetPerformanceScope;
  period: string;
  onRemoveAlert: (alert: PerformanceMetricAlert) => void;
  onReactivateAlert: (alert: PerformanceMetricAlert) => void;
}) {
  const targets = seller.targets;
  const scopeLabel =
    scope === 'GERAL'
      ? 'Visão consolidada'
      : scope === 'FORMATURA'
        ? 'Formatura'
        : 'Corporativo / Social';
  const activeAlertCount = seller.performance.filter(
    (evaluation) => evaluation.active_alert,
  ).length;
  if (!targets)
    return (
      <section className="panel seller-performance-panel seller-performance-empty">
        <div className="seller-performance-heading">
          <ProfileAvatar
            person={{
              id: seller.seller_id,
              name: seller.seller_name,
              avatar_updated_at: seller.seller_avatar_updated_at,
            }}
          />
          <div>
            <span>{scopeLabel}</span>
            <h2>{seller.seller_name}</h2>
            <p>{period}</p>
          </div>
        </div>
        <Empty
          title="Metas ainda não definidas."
          description="Use Editar metas para cadastrar os objetivos mensais desta vendedora."
        />
      </section>
    );
  return (
    <section className="panel seller-performance-panel">
      <div className="seller-performance-heading">
        <ProfileAvatar
          person={{
            id: seller.seller_id,
            name: seller.seller_name,
            avatar_updated_at: seller.seller_avatar_updated_at,
          }}
        />
        <div>
          <span>{scopeLabel}</span>
          <h2>Desempenho de {seller.seller_name}</h2>
          <p>{period} · resultados de oportunidades em Ganho</p>
          {activeAlertCount > 0 && (
            <output className="performance-alert-summary">
              {activeAlertCount} {activeAlertCount === 1 ? 'métrica em alerta' : 'métricas em alerta'}
            </output>
          )}
        </div>
      </div>
      <div className="seller-performance-segments">
        {(scope === 'GERAL' || scope === 'FORMATURA') && (
          <PerformanceSegment
            title="Formatura"
            description="Faturamento, contratos e adesões do período."
            revenue={targets.formatura.revenue}
            contracts={targets.formatura.contracts}
            adhesions={targets.formatura.adhesions}
            alerts={seller.performance}
            onRemoveAlert={onRemoveAlert}
            onReactivateAlert={onReactivateAlert}
          />
        )}
        {(scope === 'GERAL' || scope === 'CORPORATIVO_SOCIAL') && (
          <PerformanceSegment
            title="Corporativo / Social"
            description="Corporativo, Casamento, Batizado e Aniversário."
            revenue={targets.corporate_social.revenue}
            alerts={seller.performance}
            onRemoveAlert={onRemoveAlert}
            onReactivateAlert={onReactivateAlert}
          />
        )}
      </div>
    </section>
  );
}

function PerformanceSegment({
  title,
  description,
  revenue,
  contracts,
  adhesions,
  alerts,
  onRemoveAlert,
  onReactivateAlert,
}: {
  title: string;
  description: string;
  revenue: TargetMetricProgress;
  contracts?: TargetMetricProgress | null;
  adhesions?: TargetMetricProgress | null;
  alerts: SalesTarget['performance'];
  onRemoveAlert: (alert: PerformanceMetricAlert) => void;
  onReactivateAlert: (alert: PerformanceMetricAlert) => void;
}) {
  const alertFor = (metric: PerformanceMetricAlert['metric']) =>
    alerts.find(
      (evaluation) =>
        evaluation.segment === (title === 'Formatura' ? 'FORMATURA' : 'CORPORATIVO_SOCIAL') &&
        evaluation.metric === metric,
    )?.active_alert || null;
  const releasedAlertFor = (metric: PerformanceMetricAlert['metric']) =>
    alerts.find(
      (evaluation) =>
        evaluation.segment ===
          (title === 'Formatura' ? 'FORMATURA' : 'CORPORATIVO_SOCIAL') &&
        evaluation.metric === metric,
    )?.released_alert || null;
  return (
    <section className="seller-performance-segment">
      <header>
        <span>Meta mensal</span>
        <h3>{title}</h3>
        <p>{description}</p>
      </header>
      <div className="performance-evolution-heading">
        <span>Evolução no período</span>
        <small>Progresso em relação às metas mensais.</small>
      </div>
      <div className="seller-performance-metrics">
        <PerformanceMetricCard
          icon={WalletCards}
          label="Faturamento"
          progress={revenue}
          currency
          alert={alertFor('FATURAMENTO')}
          releasedAlert={releasedAlertFor('FATURAMENTO')}
          onRelease={onRemoveAlert}
          onReactivate={onReactivateAlert}
        />
        {contracts && (
          <PerformanceMetricCard
            icon={FileCheck2}
            label="Contratos"
            progress={contracts}
            alert={alertFor('CONTRATOS')}
            releasedAlert={releasedAlertFor('CONTRATOS')}
            onRelease={onRemoveAlert}
            onReactivate={onReactivateAlert}
          />
        )}
        {adhesions && (
          <div className="performance-target-only">
            <i>
              <UserPlus size={18} />
            </i>
            <span>
              <small>Meta de adesões</small>
              <strong>
                {adhesions.target === null
                  ? 'Não definida'
                  : `${adhesions.target} adesões`}
              </strong>
            </span>
          <p>Somente meta definida.</p>
          </div>
        )}
      </div>
    </section>
  );
}

function TargetEditPrompt({
  sellerName,
  hasActiveTargets,
}: {
  sellerName: string;
  hasActiveTargets: boolean;
}) {
  return (
    <div className="target-edit-prompt">
      <p>
        {hasActiveTargets
          ? `As metas de ${sellerName} estão disponíveis no painel acima. Use “Editar metas” para fazer alterações.`
          : `Ainda não há metas ativas para ${sellerName} neste período. Use “Editar metas” para cadastrar.`}
      </p>
    </div>
  );
}

function TargetBlock({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="target-segment-card">
      <header>
        <span>Meta mensal</span>
        <h3>{title}</h3>
        <p>{description}</p>
      </header>
      <div className="target-fields">{children}</div>
    </section>
  );
}

function TargetInput({
  label,
  value,
  onChange,
  integer = false,
  currency = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  integer?: boolean;
  currency?: boolean;
}) {
  return (
    <label className="target-field">
      <span>{label}</span>
      <div className={currency ? 'target-currency-input' : ''}>
        {currency && <span>R$</span>}
        <input
          type="number"
          inputMode={integer ? 'numeric' : 'decimal'}
          min="0"
          step={integer ? '1' : '0.01'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="0"
        />
      </div>
    </label>
  );
}

function ProgressRow({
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
    <div className="target-result-row">
      <i>
        <Icon size={17} />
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

function CommercialMetric({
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

function TargetHistoryDialog({
  seller,
  onClose,
}: {
  seller: SalesTarget;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<TargetHistory[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<TargetHistory[]>(`/api/targets/${seller.seller_id}/history`)
      .then(setRows)
      .catch((cause) => setError(cause.message));
  }, [seller.seller_id]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="master-dialog target-history-dialog">
        <DialogTitle>Histórico de metas</DialogTitle>
        <DialogDescription>
          {seller.seller_name} · alterações registradas automaticamente.
        </DialogDescription>
        {error && <p className="alert error">{error}</p>}
        {rows === null ? (
          <div className="loading-state">
            <LoaderCircle className="spin" size={20} /> Carregando...
          </div>
        ) : rows.length ? (
          <div className="target-history-list">
            {rows.map((row) => (
              <div key={`${row.source}-${row.id}`}>
                <strong>
                  {String(row.month).padStart(2, '0')}/{row.year} ·{' '}
                  {row.segment === 'FORMATURA'
                    ? 'Formatura'
                    : row.segment === 'CORPORATIVO_SOCIAL'
                      ? 'Corporativo / Social'
                      : 'Meta histórica'}
                </strong>
                {row.action && (
                  <span className="target-history-action">
                    {{
                      CRIACAO: 'Meta criada',
                      ALTERACAO: 'Meta alterada',
                      ARQUIVAMENTO: 'Meta excluída',
                      REATIVACAO: 'Meta reativada',
                    }[row.action]}
                  </span>
                )}
                <HistoryChanges row={row} />
                <small>
                  {row.actor_name} · {dayLabel(row.created_at)} às{' '}
                  {timeLabel(row.created_at)}
                </small>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted">Nenhuma meta registrada para este vendedor.</p>
        )}
        <div className="editor-actions">
          <button className="secondary" onClick={onClose}>
            Fechar
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function HistoryChanges({ row }: { row: TargetHistory }) {
  const labels: Record<string, string> = {
    amount: 'Faturamento histórico',
    revenue_target: 'Faturamento',
    adhesions_target: 'Adesões',
    contracts_target: 'Contratos',
    archived_at: 'Situação',
  };
  return (
    <span className="target-history-changes">
      {Object.entries(row.changes).map(([key, change]) => {
        const currency = key === 'amount' || key === 'revenue_target';
        const display = (value: unknown) =>
          key === 'archived_at'
            ? value == null
              ? 'ativa'
              : 'excluída'
            : value == null
              ? 'não definida'
              : currency
                ? formatCurrency(Number(value))
                : typeof value === 'string' ||
                    typeof value === 'number' ||
                    typeof value === 'boolean'
                  ? String(value)
                  : JSON.stringify(value);
        return (
          <span key={key}>
            {labels[key] || key}: {display(change.before)} →{' '}
            {display(change.after)}
          </span>
        );
      })}
    </span>
  );
}
