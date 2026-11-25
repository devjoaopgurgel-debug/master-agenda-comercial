'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import { Download, LoaderCircle, Search } from 'lucide-react';
import {
  CATEGORIES,
  dateKey,
  formatCurrency,
  OPPORTUNITY_STAGES,
  OPPORTUNITY_STAGE_LABEL,
  STATUSES,
  TYPES,
  STATUS_LABEL,
  type Profile,
} from '@/lib/domain';
import {
  REPORT_GROUPS,
  REPORT_PAGE_SIZE,
  SOCIAL_REPORT_AREAS,
  REPORTS,
  type ReportCell,
  type ReportFormat,
  type ReportId,
  type ReportResult,
} from '@/lib/report-catalog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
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

type Module = 'agenda' | 'funil' | 'vendas' | 'desempenho' | 'equipe';
type Defaults = Partial<
  Record<
    'from' | 'to' | 'owner' | 'area' | 'status' | 'segment' | 'q' | 'activity',
    string
  >
> & { kind?: ReportId; areas?: readonly string[] };
const groups = {
  agenda: 'Agenda',
  funil: 'Oportunidades',
  vendas: 'Vendas',
  desempenho: 'Desempenho',
  equipe: 'Desempenho',
};
const ExportContext = createContext<{ user: Profile; team: Profile[] } | null>(
  null,
);

export function ReportAccess({
  user,
  team,
  children,
}: {
  user: Profile;
  team: Profile[];
  children: ReactNode;
}) {
  return (
    <ExportContext.Provider value={{ user, team }}>
      {children}
    </ExportContext.Provider>
  );
}

export function ExportReport({
  module,
  defaults = {},
}: {
  module: Module;
  defaults?: Defaults;
}) {
  const access = useContext(ExportContext);
  const [open, setOpen] = useState(false);
  if (!access || (module === 'equipe' && access.user.role !== 'ADMIN'))
    return null;
  const title =
    module === 'equipe'
      ? 'Exportar desempenho da equipe'
      : 'Exportar ' + module;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <button type="button" aria-label={title} className="secondary" />
        }
      >
        <Download size={15} />
        {title}
      </DialogTrigger>
      {open && (
        <DialogContent className="master-dialog report-dialog">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Confira os registros e baixe a planilha com os filtros desta janela.
          </DialogDescription>
          <ReportCenter {...access} module={module} defaults={defaults} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function ReportCenter({
  user,
  team,
  module,
  defaults,
}: {
  user: Profile;
  team: Profile[];
  module: Module;
  defaults: Defaults;
}) {
  const today = dateKey();
  const group = REPORT_GROUPS.find((item) => item.label === groups[module])!;
  const options = group.options.filter(
    (item) =>
      (module !== 'equipe' || item.id === 'equipe') &&
      (user.role === 'ADMIN' || item.id !== 'equipe'),
  );
  const [kind, setKind] = useState<ReportId>(defaults.kind ?? options[0].id);
  const [from, setFrom] = useState(defaults.from || today.slice(0, 7) + '-01');
  const [to, setTo] = useState(defaults.to || today);
  const [owner, setOwner] = useState(defaults.owner || '');
  const selectedAreas =
    defaults.areas ??
    (defaults.segment === 'CORPORATIVO_SOCIAL' ? SOCIAL_REPORT_AREAS : []);
  const [area, setArea] = useState(
    selectedAreas.length
      ? 'selected'
      : defaults.area || (defaults.segment === 'FORMATURA' ? 'Formatura' : ''),
  );
  const [search, setSearch] = useState(defaults.q || '');
  const [activity, setActivity] = useState(defaults.activity || '');
  const [status, setStatus] = useState(defaults.status || '');
  const [stage, setStage] = useState('');
  const [segment, setSegment] = useState(
    defaults.segment === 'GERAL' ? '' : defaults.segment || '',
  );
  const [tableIndex, setTableIndex] = useState(0);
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
  const params = new URLSearchParams({
    type: kind,
    from,
    to,
    ...(isAdmin && owner ? { owner } : {}),
    ...(showSegment && segment ? { segment } : {}),
    ...(!showSegment && area && area !== 'selected' ? { area } : {}),
    ...(!showSegment && search ? { q: search } : {}),
    ...(showStatus && activity ? { activity } : {}),
    ...(showStatus && status ? { status } : {}),
    ...(showStage && stage ? { stage } : {}),
  });
  if (!showSegment && area === 'selected')
    selectedAreas.forEach((value) => params.append('areas', value));
  const query = params.toString();
  const preview = result?.query === query ? result.report : null;

  async function showPreview(index = 0, page = 1) {
    setPending('preview');
    setError('');
    try {
      setResult({
        query,
        report: await api<ReportResult>(
          `/api/reports/center?${query}&table=${index}&page=${page}`,
        ),
      });
      setTableIndex(index);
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
    if (next === 'individual' && !owner && defaults.owner)
      setOwner(defaults.owner);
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
      {!preview && (
        <form
          className="studio-report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              (event.nativeEvent as SubmitEvent).submitter?.getAttribute(
                'value',
              ) === 'download'
            )
              void download();
            else void showPreview();
          }}
        >
          <fieldset
            disabled={pending !== null}
            className="studio-report-fields"
          >
            <label className="studio-report-kind">
              Relatório
              <select
                aria-label="Relatório"
                aria-describedby="report-kind-description"
                value={kind}
                onChange={(event) =>
                  selectReport(event.target.value as ReportId)
                }
              >
                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              <small id="report-kind-description">
                {definition.description}
              </small>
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
                  <option value="CORPORATIVO_SOCIAL">
                    Corporativo / Social
                  </option>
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
                  {selectedAreas.length ? (
                    <option value="selected">
                      {selectedAreas.join(' + ')}
                    </option>
                  ) : null}
                  {CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!showSegment && (
              <label>
                Busca
                <input
                  value={search}
                  maxLength={150}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
            )}
            {showStatus && (
              <label>
                Tipo de compromisso
                <select
                  value={activity}
                  onChange={(event) => setActivity(event.target.value)}
                >
                  <option value="">Todos os tipos</option>
                  {TYPES.map((item) => (
                    <option key={item}>{item}</option>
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
            <button
              className="primary"
              type="submit"
              disabled={pending !== null}
            >
              {pending === 'preview' ? (
                <LoaderCircle size={16} className="spin" />
              ) : (
                <Search size={16} />
              )}{' '}
              Visualizar relatório
            </button>
            <button
              className="secondary"
              type="submit"
              value="download"
              disabled={pending !== null}
            >
              <Download size={16} />
              {pending === 'download' ? 'Baixando…' : 'Baixar Excel'}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {preview &&
        (() => {
          const table = preview.tables[tableIndex];
          const count = table.count ?? table.rows.length;
          const page = table.page ?? 1;
          const pages = Math.max(1, Math.ceil(count / REPORT_PAGE_SIZE));
          return (
            <section
              className="studio-report-preview"
              aria-label="Prévia do relatório"
            >
              <header>
                <div>
                  <h2>{preview.title}</h2>
                  <p>
                    {display(preview.from, 'date')} a{' '}
                    {display(preview.to, 'date')} · {preview.scope} ·{' '}
                    {preview.filters}
                  </p>
                  <small>{preview.description}</small>
                </div>
              </header>
              <div className="studio-report-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={!!pending}
                  onClick={() => {
                    setResult(null);
                    setError('');
                  }}
                >
                  Ajustar filtros
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!!pending}
                  onClick={() => void download()}
                >
                  <Download size={15} />
                  {pending === 'download' ? 'Baixando…' : 'Baixar Excel'}
                </button>
              </div>
              <div className="report-table-picker">
                <strong>
                  {count}{' '}
                  {count === 1
                    ? 'registro encontrado'
                    : 'registros encontrados'}
                </strong>
                {preview.tables.length > 1 && (
                  <select
                    aria-label="Tabela do relatório"
                    value={tableIndex}
                    disabled={!!pending}
                    onChange={(event) =>
                      void showPreview(Number(event.target.value))
                    }
                  >
                    {preview.tables.map((t, i) => (
                      <option key={t.title} value={i}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {count ? (
                <div
                  className="v4-table-scroll studio-report-table"
                  aria-label={table.title}
                >
                  <table className="master-table">
                    <caption className="sr-only">{table.title}</caption>
                    <thead>
                      <tr>
                        {table.columns.map((c) => (
                          <th scope="col" key={c.label}>
                            {c.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.map((row, i) => (
                        <tr key={i}>
                          {row.map((v, j) => (
                            <td key={j}>
                              {display(v, table.columns[j].format)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="studio-report-empty">
                  Nenhum registro encontrado para os filtros escolhidos.
                </p>
              )}
              {pages > 1 && (
                <nav
                  className="report-table-picker"
                  aria-label="Paginação do relatório"
                >
                  <button
                    className="secondary"
                    disabled={!!pending || page <= 1}
                    onClick={() => void showPreview(tableIndex, page - 1)}
                  >
                    Anterior
                  </button>
                  <span>
                    Página {page} de {pages} · {REPORT_PAGE_SIZE} por página
                  </span>
                  <button
                    className="secondary"
                    disabled={!!pending || page >= pages}
                    onClick={() => void showPreview(tableIndex, page + 1)}
                  >
                    Próxima
                  </button>
                </nav>
              )}
              <details>
                <summary>Indicadores do período</summary>
                <dl className="studio-report-metrics">
                  {preview.metrics.map((item) => (
                    <div key={item.label}>
                      <dt>{item.label}</dt>
                      <dd>{display(item.value, item.format)}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </section>
          );
        })()}
    </div>
  );
}
