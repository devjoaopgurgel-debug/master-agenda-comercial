'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  History,
  LoaderCircle,
  Save,
  Target,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api, Empty } from './shared';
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
} from '@/lib/domain';

type TargetResponse = {
  year: number;
  month: number;
  closed: boolean;
  rows: SalesTarget[];
  summary: CommercialSummary;
};

export function TeamPerformance({ onMessage }: { onMessage: (message: string) => void }) {
  const [period, setPeriod] = useState(dateKey().slice(0, 7));
  const [data, setData] = useState<TargetResponse | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState('');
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
        setValues(
          Object.fromEntries(
            response.rows.map((row) => [
              row.seller_id,
              row.has_target ? String(row.amount) : '',
            ]),
          ),
        );
      })
      .catch((cause) => current && setError(cause.message))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [period, revision]);

  const highlights = useMemo(
    () =>
      [...(data?.rows || [])]
        .filter((row) => row.attainment !== null)
        .sort((a, b) => (b.attainment || 0) - (a.attainment || 0))
        .slice(0, 3),
    [data],
  );

  async function save(row: SalesTarget) {
    const amount = Number(values[row.seller_id]);
    if (!Number.isFinite(amount) || amount < 0) {
      onMessage('Informe uma meta válida, igual ou maior que zero.');
      return;
    }
    setSaving(row.seller_id);
    try {
      await api(`/api/targets/${row.seller_id}`, {
        method: 'PUT',
        body: JSON.stringify({
          year: data!.year,
          month: data!.month,
          amount,
          version: row.version,
        }),
      });
      onMessage(`Meta de ${row.seller_name} salva com sucesso.`);
      setRevision((value) => value + 1);
    } catch (cause) {
      onMessage(cause instanceof Error ? cause.message : 'Não foi possível salvar a meta.');
    } finally {
      setSaving('');
    }
  }

  if (loading && !data)
    return (
      <div className="loading-state">
        <LoaderCircle className="spin" size={24} />
        <span>Carregando desempenho da equipe...</span>
      </div>
    );

  return (
    <>
      <div className="commercial-toolbar target-toolbar">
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
        {data?.closed && <span className="period-badge">Período encerrado</span>}
      </div>
      {error && (
        <p className="alert error" role="alert">
          {error}{' '}
          <button onClick={() => setRevision((value) => value + 1)}>Tentar novamente</button>
        </p>
      )}
      {data && (
        <>
          <section className="commercial-kpis team-kpis" aria-label="Indicadores da equipe">
            <CommercialMetric icon={Users} label="Vendedores ativos" value={String(data.summary.active_sellers)} />
            <CommercialMetric icon={Target} label="Meta total da equipe" value={data.summary.target_defined ? formatCurrency(data.summary.team_target) : 'Não definida'} />
            <CommercialMetric icon={TrendingUp} label="Realizado no mês" value={formatCurrency(data.summary.total_sold)} />
            <CommercialMetric icon={TrendingUp} label="Taxa de conversão" value={`${Math.round(data.summary.conversion_rate)}%`} help="Ganhos ÷ (ganhos + perdas)" />
          </section>

          <section className="panel target-panel">
            <div className="panel-heading">
              <div>
                <h2>Metas mensais por vendedor</h2>
                <p>Defina a meta individual e acompanhe o valor realizado no período.</p>
              </div>
            </div>
            {data.rows.length ? (
              <Table className="master-table targets-table">
                <TableHeader>
                  <TableRow>
                    {['Vendedor', 'Área comercial', 'Meta mensal', 'Realizado', 'Atingimento', 'Ações'].map((heading) => (
                      <TableHead key={heading}>{heading}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.map((row) => (
                    <TableRow key={row.seller_id}>
                      <TableCell>
                        <span className="seller-cell">
                          <i>{initials(row.seller_name)}</i>
                          <span><strong>{row.seller_name}</strong><small>{row.seller_email}</small></span>
                        </span>
                      </TableCell>
                      <TableCell><span className="area-pill">{AREA_LABEL[row.commercial_area]}</span></TableCell>
                      <TableCell>
                        <label className="money-input">
                          <span>R$</span>
                          <input
                            aria-label={`Meta mensal de ${row.seller_name}`}
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="0.01"
                            value={values[row.seller_id] ?? ''}
                            onChange={(event) => setValues((current) => ({ ...current, [row.seller_id]: event.target.value }))}
                            placeholder="Não definida"
                          />
                        </label>
                      </TableCell>
                      <TableCell><strong>{formatCurrency(row.realized)}</strong></TableCell>
                      <TableCell>
                        {row.attainment === null ? (
                          <span className="target-missing">Meta não definida</span>
                        ) : (
                          <span className="target-progress">
                            <strong>{Math.round(row.attainment)}%</strong>
                            <i><b style={{ width: `${Math.min(100, row.attainment)}%` }} /></i>
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className="table-actions">
                          <button className="icon-button" aria-label={`Salvar meta de ${row.seller_name}`} title="Salvar meta" disabled={saving === row.seller_id} onClick={() => void save(row)}>
                            {saving === row.seller_id ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />}
                          </button>
                          <button className="icon-button" aria-label={`Histórico de metas de ${row.seller_name}`} title="Histórico" onClick={() => setHistorySeller(row)}><History size={16} /></button>
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <Empty title="Nenhum vendedor ativo." description="Convide e ative vendedores para definir metas comerciais." />
            )}
          </section>

          <div className="team-performance-grid">
            <section className="panel">
              <div className="panel-heading"><div><h2>Desempenho da equipe no mês</h2><p>Comparativo entre meta e vendas ganhas.</p></div></div>
              {data.rows.length ? data.rows.map((row) => (
                <div className="performance-row" key={row.seller_id}>
                  <strong>{row.seller_name}</strong>
                  <div><span style={{ width: `${row.amount ? Math.min(100, row.attainment || 0) : 0}%` }} /></div>
                  <small>{formatCurrency(row.realized)}{row.has_target ? ` de ${formatCurrency(row.amount)}` : ' · meta não definida'}</small>
                </div>
              )) : <p className="muted">O desempenho aparecerá quando a equipe for formada.</p>}
            </section>
            <section className="panel">
              <div className="panel-heading"><div><h2>Destaques da equipe</h2><p>Maiores atingimentos de meta no mês.</p></div></div>
              {highlights.length ? highlights.map((row, index) => (
                <div className="highlight-row" key={row.seller_id}>
                  <span className="avatar">{initials(row.seller_name)}</span>
                  <div><strong>{row.seller_name}</strong><small>{Math.round(row.attainment || 0)}% da meta</small></div>
                  <b>{index + 1}º</b>
                </div>
              )) : <p className="muted">Defina metas para visualizar os destaques.</p>}
            </section>
          </div>
        </>
      )}
      {historySeller && <TargetHistoryDialog seller={historySeller} onClose={() => setHistorySeller(null)} />}
    </>
  );
}

function CommercialMetric({ icon: Icon, label, value, help }: { icon: typeof Users; label: string; value: string; help?: string }) {
  return <div className="commercial-metric"><i><Icon size={22} /></i><span><small>{label}</small><strong>{value}</strong>{help && <em>{help}</em>}</span></div>;
}

function TargetHistoryDialog({ seller, onClose }: { seller: SalesTarget; onClose: () => void }) {
  const [rows, setRows] = useState<TargetHistory[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<TargetHistory[]>(`/api/targets/${seller.seller_id}/history`).then(setRows).catch((cause) => setError(cause.message));
  }, [seller.seller_id]);
  return <Dialog open onOpenChange={(open) => !open && onClose()}><DialogContent className="master-dialog target-history-dialog"><DialogTitle>Histórico de metas</DialogTitle><DialogDescription>{seller.seller_name} · alterações registradas automaticamente.</DialogDescription>{error && <p className="alert error">{error}</p>}{rows === null ? <div className="loading-state"><LoaderCircle className="spin" size={20} />Carregando...</div> : rows.length ? <div className="target-history-list">{rows.map((row) => <div key={row.id}><strong>{String(row.month).padStart(2, '0')}/{row.year}</strong><span>{formatCurrency(Number(row.changes.amount?.before || 0))} → {formatCurrency(Number(row.changes.amount?.after || 0))}</span><small>{row.actor_name} · {dayLabel(row.created_at)} às {timeLabel(row.created_at)}</small></div>)}</div> : <p className="muted">Nenhuma meta registrada para este vendedor.</p>}<div className="editor-actions"><button className="secondary" onClick={onClose}>Fechar</button></div></DialogContent></Dialog>;
}
