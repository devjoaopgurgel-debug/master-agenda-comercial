'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  FileCheck2,
  History,
  LoaderCircle,
  Save,
  Target,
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
import {
  AREA_LABEL,
  dateKey,
  dayLabel,
  formatCurrency,
  initials,
  timeLabel,
  type CommercialSummary,
  type SalesTarget,
  type TargetHistory,
  type TargetMetricProgress,
} from '@/lib/domain';

type TargetResponse = {
  year: number;
  month: number;
  closed: boolean;
  rows: SalesTarget[];
  summary: CommercialSummary;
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
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [historySeller, setHistorySeller] = useState<SalesTarget | null>(null);

  useEffect(() => {
    let current = true;
    const [year, month] = period.split('-');
    queueMicrotask(() => {
      if (current) {
        setLoading(true);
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
            : (response.rows[0]?.seller_id ?? ''),
        );
      })
      .catch((cause) => current && setError(cause.message))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [period, revision]);

  const selected = data?.rows.find((row) => row.seller_id === selectedSeller);
  const draftKey = `${period}:${selectedSeller}`;
  const values = draft?.key === draftKey ? draft.values : valuesFor(selected);
  const updateValues = (change: Partial<FormValues>) =>
    setDraft({
      key: draftKey,
      values: { ...values, ...change },
    });
  const highlights = useMemo(
    () =>
      [...(data?.rows || [])]
        .filter((row) => row.attainment !== null)
        .sort((a, b) => (b.attainment || 0) - (a.attainment || 0))
        .slice(0, 3),
    [data],
  );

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
    const adhesions = numericValue(values.adhesions, true);
    const contracts = numericValue(values.contracts, true);
    const formaturaRevenue = numericValue(values.formaturaRevenue, false);
    const corporateSocialRevenue = numericValue(
      values.corporateSocialRevenue,
      false,
    );
    if (
      adhesions === null ||
      contracts === null ||
      formaturaRevenue === null ||
      corporateSocialRevenue === null
    ) {
      onMessage(
        'Preencha todas as metas com valores válidos. Adesões e contratos devem ser números inteiros iguais ou maiores que zero.',
      );
      return;
    }
    setSaving(true);
    try {
      await api(`/api/targets/${selected.seller_id}`, {
        method: 'PUT',
        body: JSON.stringify({
          year: data.year,
          month: data.month,
          formatura: {
            adhesions_target: adhesions,
            contracts_target: contracts,
            revenue_target: formaturaRevenue,
            version: selected.targets.formatura.version,
          },
          corporate_social: {
            revenue_target: corporateSocialRevenue,
            version: selected.targets.corporate_social.version,
          },
        }),
      });
      onMessage(`Metas de ${selected.seller_name} salvas com sucesso.`);
      setDraft(null);
      setRevision((value) => value + 1);
    } catch (cause) {
      onMessage(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível salvar as metas.',
      );
    } finally {
      setSaving(false);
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
      <div className="commercial-toolbar target-config-toolbar">
        <div className="filter-control">
          <span>Vendedor</span>
          <Picker
            label="Selecionar vendedor"
            value={selectedSeller}
            onChange={setSelectedSeller}
            options={(data?.rows || []).map((row) => ({
              value: row.seller_id,
              label: row.seller_name,
            }))}
          />
        </div>
        <label>
          Mês de referência
          <input
            type="month"
            min="2020-01"
            max="2200-12"
            value={period}
            onChange={(event) => setPeriod(event.target.value)}
          />
        </label>
        {data?.closed && (
          <span className="period-badge">Período encerrado</span>
        )}
      </div>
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
          <section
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
                data.summary.target_defined
                  ? formatCurrency(data.summary.team_target)
                  : 'Não definida'
              }
            />
            <CommercialMetric
              icon={TrendingUp}
              label="Faturamento realizado"
              value={formatCurrency(data.summary.total_sold)}
            />
            <CommercialMetric
              icon={TrendingUp}
              label="Taxa de conversão"
              value={`${Math.round(data.summary.conversion_rate)}%`}
              help="Ganhos ÷ (ganhos + perdas)"
            />
          </section>
          <section className="panel target-panel segmented-target-panel">
            <div className="panel-heading">
              <div>
                <h2>Metas comerciais</h2>
                <p>
                  Defina os objetivos mensais de Formatura e Corporativo /
                  Social.
                </p>
              </div>
              {selected && (
                <button
                  className="secondary"
                  onClick={() => setHistorySeller(selected)}
                >
                  <History size={16} /> Histórico
                </button>
              )}
            </div>
            {!selected ? (
              <Empty
                title="Nenhum vendedor ativo."
                description="Convide e ative vendedores para definir metas comerciais."
              />
            ) : (
              <>
                <div className="target-seller-summary">
                  <span className="avatar">
                    {initials(selected.seller_name)}
                  </span>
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
                <div className="segmented-target-grid">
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
                        label="Adesões realizadas"
                        progress={selected.targets?.formatura.adhesions || null}
                        unavailable="Aguardando definição da fonte de adesões"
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
                </div>
                <div className="target-save-row">
                  <span>
                    Meta total de faturamento:{' '}
                    <strong>
                      {formatCurrency(
                        (Number(values.formaturaRevenue) || 0) +
                          (Number(values.corporateSocialRevenue) || 0),
                      )}
                    </strong>
                  </span>
                  <button
                    className="primary"
                    disabled={saving}
                    onClick={() => void save()}
                  >
                    {saving ? (
                      <LoaderCircle className="spin" size={17} />
                    ) : (
                      <Save size={17} />
                    )}
                    {saving ? 'Salvando...' : 'Salvar metas'}
                  </button>
                </div>
              </>
            )}
          </section>
          <div className="team-performance-grid">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h2>Faturamento da equipe no mês</h2>
                  <p>Comparativo entre meta consolidada e vendas ganhas.</p>
                </div>
              </div>
              {data.rows.length ? (
                data.rows.map((row) => (
                  <div className="performance-row" key={row.seller_id}>
                    <strong>{row.seller_name}</strong>
                    <div>
                      <span
                        style={{
                          width: `${row.amount ? Math.min(100, row.attainment || 0) : 0}%`,
                        }}
                      />
                    </div>
                    <small>
                      {formatCurrency(row.realized)}
                      {row.has_target
                        ? ` de ${formatCurrency(row.amount)}`
                        : ' · meta não definida'}
                    </small>
                  </div>
                ))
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
                highlights.map((row, index) => (
                  <div className="highlight-row" key={row.seller_id}>
                    <span className="avatar">{initials(row.seller_name)}</span>
                    <div>
                      <strong>{row.seller_name}</strong>
                      <small>{Math.round(row.attainment || 0)}% da meta</small>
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
          </div>
        </>
      )}
      {historySeller && (
        <TargetHistoryDialog
          seller={historySeller}
          onClose={() => setHistorySeller(null)}
        />
      )}
    </>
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
  };
  return (
    <span className="target-history-changes">
      {Object.entries(row.changes).map(([key, change]) => {
        const currency = key === 'amount' || key === 'revenue_target';
        const display = (value: unknown) =>
          value == null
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
