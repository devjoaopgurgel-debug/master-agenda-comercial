'use client';

import { useState, type SyntheticEvent } from 'react';
import { Download, FileSpreadsheet, LoaderCircle, Search } from 'lucide-react';
import {
  CATEGORIES,
  dateKey,
  formatCurrency,
  OPPORTUNITY_STAGES,
  OPPORTUNITY_STAGE_LABEL,
  STATUSES,
  STATUS_LABEL,
  type Profile,
} from '@/lib/domain';
import {
  REPORT_GROUPS,
  REPORTS,
  type ReportCell,
  type ReportFormat,
  type ReportId,
  type ReportResult,
} from '@/lib/report-catalog';
import { api } from './shared';
import { ContextHelp } from './context-help';

const formats = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const brDateTime = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'short',
  timeStyle: 'short',
});
function display(value: ReportCell, format?: ReportFormat) {
  if (value === null) return '—';
  if (typeof value === 'number') {
    if (format === 'money') return formatCurrency(value);
    return formats.format(value) + (format === 'percent' ? '%' : '');
  }
  if (format === 'date') return value.split('-').reverse().join('/');
  return format === 'datetime' ? brDateTime.format(new Date(value)) : value;
}

export function ReportCenter({
  user,
  team,
}: {
  user: Profile;
  team: Profile[];
}) {
  const today = dateKey();
  const [kind, setKind] = useState<ReportId>('agenda');
  const [from, setFrom] = useState(today.slice(0, 7) + '-01');
  const [to, setTo] = useState(today);
  const [owner, setOwner] = useState('');
  const [area, setArea] = useState('');
  const [status, setStatus] = useState('');
  const [stage, setStage] = useState('');
  const [segment, setSegment] = useState('');
  const [pending, setPending] = useState<'preview' | 'download' | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{
    query: string;
    report: ReportResult;
  } | null>(null);
  const definition = REPORTS.find((report) => report.id === kind)!;
  const isAdmin = user.role === 'ADMIN';
  const showSegment = kind === 'metas-mensais' || kind === 'metas-semanais';
  const showStatus =
    kind === 'agenda' || kind === 'status' || kind === 'produtividade';
  const showStage =
    kind === 'funil' ||
    kind === 'etapas' ||
    kind === 'sem-acompanhamento' ||
    kind === 'ganhos-perdas';
  const query = new URLSearchParams({
    type: kind,
    from,
    to,
    ...(isAdmin && owner ? { owner } : {}),
    ...(showSegment && segment ? { segment } : {}),
    ...(!showSegment && area ? { area } : {}),
    ...(showStatus && status ? { status } : {}),
    ...(showStage && stage ? { stage } : {}),
  }).toString();
  const preview = result?.query === query ? result.report : null;

  async function showPreview(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending('preview');
    setError('');
    try {
      setResult({
        query,
        report: await api<ReportResult>(`/api/reports/center?${query}`),
      });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível consultar o relatório.',
      );
    } finally {
      setPending(null);
    }
  }

  async function download() {
    setPending('download');
    setError('');
    try {
      const response = await fetch(`/api/reports/xlsx?${query}`);
      if (!response.ok) {
        const failure = await response.json();
        throw new Error(
          failure.error || 'Não foi possível exportar o relatório.',
        );
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = `master-${kind}-${from}-${to}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível exportar o relatório.',
      );
    } finally {
      setPending(null);
    }
  }

  function selectReport(next: ReportId) {
    setKind(next);
    setError('');
    if (
      (next === 'metas-mensais' || next === 'metas-semanais') &&
      team.find((person) => person.id === owner)?.role === 'ADMIN'
    )
      setOwner('');
    const closedStage = stage === 'GANHO' || stage === 'PERDA';
    if (
      (next === 'sem-acompanhamento' && closedStage) ||
      (next === 'ganhos-perdas' && !closedStage)
    )
      setStage('');
  }

  return (
    <div className="studio-report-center">
      <form className="panel studio-report-filters" onSubmit={showPreview}>
        <header>
          <div>
            <h2>Dados do relatório</h2>
            <p>Escolha o que deseja consultar e defina o período.</p>
          </div>
          <ContextHelp title="Emissão de relatórios">
            O Excel inclui os dados que você pode consultar, com resumo e abas
            de detalhes. A prévia mostra uma amostra de cada aba.
          </ContextHelp>
        </header>
        <fieldset disabled={pending !== null} className="studio-report-fields">
          <label className="studio-report-kind">
            Relatório
            <select
              aria-label="Relatório"
              aria-describedby="report-kind-description"
              value={kind}
              onChange={(event) => selectReport(event.target.value as ReportId)}
            >
              {REPORT_GROUPS.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.options
                    .filter((option) => isAdmin || option.id !== 'equipe')
                    .map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <small id="report-kind-description">{definition.description}</small>
          </label>
          <div className="studio-report-period">
            <label>
              Data inicial
              <input
                required
                type="date"
                value={from}
                max={to || undefined}
                onChange={(event) => setFrom(event.target.value)}
              />
            </label>
            <label>
              Data final
              <input
                required
                type="date"
                value={to}
                min={from || undefined}
                onChange={(event) => setTo(event.target.value)}
              />
            </label>
            <ContextHelp title="Período do relatório">
              As datas inicial e final são inclusivas e seguem o horário de
              Brasília. O período máximo é de 731 dias.
            </ContextHelp>
          </div>
          {isAdmin && (
            <label>
              Responsável
              <select
                aria-label="Responsável"
                value={owner}
                required={kind === 'individual'}
                onChange={(event) => setOwner(event.target.value)}
              >
                <option value="">
                  {kind === 'individual'
                    ? 'Selecione um responsável'
                    : 'Toda a equipe'}
                </option>
                {team
                  .filter(
                    (person) => !showSegment || person.role === 'VENDEDOR',
                  )
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {showSegment ? (
            <label>
              Segmento
              <select
                aria-label="Segmento"
                value={segment}
                onChange={(event) => setSegment(event.target.value)}
              >
                <option value="">Todos os segmentos</option>
                <option value="FORMATURA">Formatura</option>
                <option value="CORPORATIVO_SOCIAL">Corporativo / Social</option>
              </select>
            </label>
          ) : (
            <label>
              Área comercial
              <select
                aria-label="Área comercial"
                value={area}
                onChange={(event) => setArea(event.target.value)}
              >
                <option value="">Todas as áreas autorizadas</option>
                {CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
          )}
          {showStatus && (
            <label>
              Situação
              <select
                aria-label="Situação"
                value={status}
                onChange={(event) => setStatus(event.target.value)}
              >
                <option value="">Todas as situações</option>
                {STATUSES.map((item) => (
                  <option key={item} value={item}>
                    {STATUS_LABEL[item]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {showStage && (
            <label>
              Etapa atual
              <select
                aria-label="Etapa atual"
                value={stage}
                onChange={(event) => setStage(event.target.value)}
              >
                <option value="">Todas as etapas aplicáveis</option>
                {OPPORTUNITY_STAGES.filter((item) => {
                  const closed = item === 'GANHO' || item === 'PERDA';
                  return kind === 'ganhos-perdas'
                    ? closed
                    : kind !== 'sem-acompanhamento' || !closed;
                }).map((item) => (
                  <option key={item} value={item}>
                    {OPPORTUNITY_STAGE_LABEL[item]}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
        <div className="studio-report-actions">
          <button className="primary" type="submit" disabled={pending !== null}>
            {pending === 'preview' ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Search size={16} />
            )}{' '}
            Visualizar resumo
          </button>
          <button
            className="secondary"
            type="button"
            disabled={!preview || pending !== null}
            onClick={() => void download()}
          >
            {pending === 'download' ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Download size={16} />
            )}{' '}
            Baixar Excel
          </button>
        </div>
        {error && (
          <p className="alert error" role="alert">
            {error}
          </p>
        )}
      </form>
      {preview ? (
        <section
          className="panel studio-report-preview"
          aria-label="Prévia do relatório"
        >
          <header>
            <div>
              <h2>{preview.title}</h2>
              <p>
                {display(preview.from, 'date')} a {display(preview.to, 'date')}{' '}
                · {preview.scope} · {preview.filters}
              </p>
            </div>
            <ContextHelp title="Totais e indicadores">
              O valor ganho soma oportunidades fechadas em Ganho. Ele não
              representa pagamentos recebidos.
            </ContextHelp>
          </header>
          <dl className="studio-report-metrics">
            {preview.metrics.map((item) => (
              <div key={item.label}>
                <dt>{item.label}</dt>
                <dd>{display(item.value, item.format)}</dd>
              </div>
            ))}
          </dl>
          {preview.tables.map((table) => (
            <details
              className="studio-report-table"
              key={table.title}
              open={table === preview.tables[0]}
            >
              <summary>
                {table.title}{' '}
                <span>{table.count ?? table.rows.length} registros</span>
              </summary>
              {table.rows.length > 0 ? (
                <div className="v4-table-scroll">
                  <table className="master-table">
                    <thead>
                      <tr>
                        {table.columns.map((column) => (
                          <th key={column.label} scope="col">
                            {column.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.slice(0, 8).map((row, index) => (
                        <tr key={index}>
                          {row.map((value, i) => (
                            <td key={table.columns[i].label}>
                              {display(value, table.columns[i].format)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="studio-report-empty">
                  Nenhum registro neste recorte.
                </p>
              )}
            </details>
          ))}
        </section>
      ) : (
        <section className="panel">
          <div className="empty-state">
            <FileSpreadsheet size={30} aria-hidden />
            <h3>Seu relatório aparecerá aqui</h3>
            <p>Escolha os filtros e clique em Visualizar resumo.</p>
          </div>
        </section>
      )}
    </div>
  );
}
