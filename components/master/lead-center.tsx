'use client';

import { useState, type SubmitEvent, type ReactNode } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowRight,
  ChartNoAxesCombined,
  CircleAlert,
  Clock3,
  History,
  Inbox,
  LoaderCircle,
  Search,
  Send,
  UserRound,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from './api';
import { useLeadRequest } from './use-lead-request';
import { LeadOverviewPanel } from './lead-overview';
import {
  leadDuration,
  leadEvents,
  leadInformation,
  leadIntegrationStates,
  leadPeriods,
  leadSegments,
  leadServices,
  leadSources,
  leadStates,
  leadTabs,
  type LeadDetail,
  type LeadHistoricalDetail,
  type LeadEntry,
  type LeadHistory,
  type LeadPage,
  type LeadPerson,
  type LeadTab,
  type LeadView,
} from '@/lib/commercial-leads';

const icons = {
  abertos: Inbox,
  'visao-geral': ChartNoAxesCombined,
  pendencias: Inbox,
  distribuidos: Send,
  'atendimento-proprio': UserRound,
  historico: History,
};
const descriptions = {
  abertos: 'Atendimentos comerciais abertos com responsável confirmado.',
  'visao-geral':
    'Recebimentos e distribuição no período. A fila mostra somente demandas comerciais com confirmação vigente.',
  pendencias:
    'Demandas abertas atribuídas à supervisão, em ordem de entrada na fila.',
  distribuidos:
    'Encaminhamentos confirmados ou detectados para vendedores no período selecionado.',
  'atendimento-proprio':
    'Demandas abertas classificadas pela supervisão para atendimento próprio.',
  historico:
    'Acontecimentos comerciais, observações da origem e classificações feitas na Master Agenda.',
};
const dateTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Fortaleza',
});
const formatDate = (value: string) => dateTime.format(new Date(value));
const shortDate = (value: string) => value.split('-').reverse().join('/');
const leadName = (name: string | null) => name || 'Cliente não identificado';
const actionLabel = {
  assumir: 'Assumir atendimento',
  retornar: 'Retornar às pendências',
};
const emptyFilters = {
  period: '30-dias',
  from: '',
  to: '',
  segment: '',
  service: '',
  seller: '',
  responsible: '',
  state: '',
  q: '',
};
type Filters = typeof emptyFilters;

function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Record<string, string>;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {Object.entries(options).map(([key, text]) => (
          <option value={key} key={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function LeadFilters({
  tab,
  sellers,
  responsibles,
  draft,
  onDraft,
  onApply,
  onClear,
}: {
  tab: LeadTab;
  sellers: LeadPerson[];
  responsibles: LeadPerson[];
  draft: Filters;
  onDraft: (filters: Filters) => void;
  onApply: (ev: SubmitEvent<HTMLFormElement>) => void;
  onClear: () => void;
}) {
  const current = tab === 'abertos' || tab === 'pendencias' || tab === 'atendimento-proprio';
  const set = (key: keyof Filters) => (value: string) =>
    onDraft({ ...draft, [key]: value });
  return (
    <form
      className="panel lead-filters"
      onSubmit={onApply}
      aria-label="Filtros de leads"
    >
      <div className="lead-filter-fields">
        {tab === 'abertos' && (
          <SelectField
            label="Responsável atual"
            value={draft.responsible}
            options={{
              '': 'Todos os responsáveis',
              ...Object.fromEntries(responsibles.map(({ id, name }) => [id, name])),
            }}
            onChange={set('responsible')}
          />
        )}
        {!current && (
          <SelectField
            label="Período"
            value={draft.period}
            options={leadPeriods}
            onChange={set('period')}
          />
        )}
        {!current && draft.period === 'personalizado' && (
          <>
            <label>
              <span>Data inicial</span>
              <input
                type="date"
                required
                value={draft.from}
                onChange={(e) => set('from')(e.target.value)}
              />
            </label>
            <label>
              <span>Data final</span>
              <input
                type="date"
                required
                value={draft.to}
                onChange={(e) => set('to')(e.target.value)}
              />
            </label>
          </>
        )}
        <SelectField
          label="Segmento"
          value={draft.segment}
          options={{ '': 'Todos', ...leadSegments }}
          onChange={set('segment')}
        />
        <SelectField
          label="Serviço"
          value={draft.service}
          options={{ '': 'Todos', ...leadServices }}
          onChange={set('service')}
        />
        {!current && (
          <>
            <SelectField
              label="Vendedor"
              value={draft.seller}
              options={{
                '': 'Todos',
                ...Object.fromEntries(
                  sellers.map((seller) => [seller.id, seller.name]),
                ),
              }}
              onChange={set('seller')}
            />
            <SelectField
              label="Estado atual"
              value={draft.state}
              options={{ '': 'Todos', ...leadStates }}
              onChange={set('state')}
            />
          </>
        )}
        <label className="lead-search">
          <span>Buscar cliente ou ID</span>
          <input
            type="search"
            minLength={2}
            maxLength={100}
            placeholder="Nome ou início do identificador"
            value={draft.q}
            onChange={(e) => set('q')(e.target.value)}
          />
        </label>
      </div>
      <div className="lead-filter-actions">
        <button className="primary" type="submit">
          <Search size={16} aria-hidden="true" /> Filtrar
        </button>
        <button className="secondary" type="button" onClick={onClear}>
          Limpar
        </button>
      </div>
    </form>
  );
}

function Pagination({
  page,
  hasNext,
  onPage,
}: {
  page: number;
  hasNext: boolean;
  onPage: (value: number) => void;
}) {
  if (page === 1 && !hasNext) return null;
  return (
    <nav className="lead-pages" aria-label="Paginação dos resultados">
      <button
        className="secondary"
        type="button"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
      >
        <ArrowLeft size={15} aria-hidden="true" /> Anterior
      </button>
      <span>Página {page}</span>
      <button
        className="secondary"
        type="button"
        disabled={!hasNext}
        onClick={() => onPage(page + 1)}
      >
        Próxima <ArrowRight size={15} aria-hidden="true" />
      </button>
    </nav>
  );
}

function Loading() {
  return (
    <output className="loading-state">
      <LoaderCircle size={20} className="spin" aria-hidden="true" /> Carregando…
    </output>
  );
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="lead-empty">
      <Inbox size={24} aria-hidden="true" />
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="lead-facts">
      {items.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function recordedTime(at: string | null, basis: LeadEntry['queue_basis']) {
  if (!at) return 'Sem horário conhecido';
  const source =
    basis === 'DETECTADO'
      ? 'detectado'
      : basis === 'LOCAL'
        ? 'registro local'
        : 'confirmado';
  return formatDate(at) + ' · ' + source;
}

function LeadFacts({
  lead,
  detail = false,
  showResponsible = false,
}: {
  lead: LeadEntry;
  detail?: boolean;
  showResponsible?: boolean;
}) {
  const queue =
    lead.state === 'PENDENCIA' || lead.state === 'ATENDIMENTO_PROPRIO';
  const distribution = lead.distribution_at !== null;
  const items: [string, ReactNode][] = [
    ['Recebimento', formatDate(lead.captured_at)],
    [
      'Serviços',
      lead.services.length
        ? lead.services.map((service) => leadServices[service]).join(', ')
        : 'Não informados',
    ],
  ];
  if (lead.event_date || detail)
    items.push([
      'Data do evento',
      lead.event_date ? shortDate(lead.event_date) : 'Não informada',
    ]);
  if (queue)
    items.push([
      'Entrada na fila',
      recordedTime(lead.queue_at, lead.queue_basis),
    ]);
  if (lead.state === 'PENDENCIA')
    items.push(['Espera desde o registro', leadDuration(lead.wait_minutes)]);
  if (lead.state === 'ATENDIMENTO_PROPRIO')
    items.push([
      'Assumido em',
      lead.assumed_at ? formatDate(lead.assumed_at) : 'Sem registro',
    ]);
  if (distribution)
    items.push(
      [
        'Vendedor no encaminhamento',
        lead.distribution_seller || 'Não informado',
      ],
      [
        'Data do encaminhamento',
        recordedTime(
          lead.distribution_at,
          lead.distribution_confirmed ? 'CONFIRMADO' : 'DETECTADO',
        ),
      ],
      ['Primeiro vendedor confirmado', lead.first_seller || 'Sem confirmação'],
      ['Encaminhamentos confirmados', lead.confirmed_changes],
    );
  if (distribution || detail || showResponsible)
    items.push(['Responsável atual', lead.responsible_name || 'Não informado']);
  if (detail)
    items.push([
      'Última observação',
      lead.last_observed_at
        ? formatDate(lead.last_observed_at)
        : 'Sem registro',
    ]);
  return <Facts items={items} />;
}

function LeadActionButton({
  lead,
  onAction,
}: {
  lead: LeadEntry;
  onAction: (lead: LeadEntry) => void;
}) {
  if (!lead.action) return null;
  return lead.operation_blocked ? (
    <span className="lead-blocked">
      <CircleAlert size={15} aria-hidden="true" />
      Atribuição precisa de confirmação atualizada.
    </span>
  ) : (
    <button type="button" className="secondary" onClick={() => onAction(lead)}>
      {actionLabel[lead.action]}
    </button>
  );
}

function LeadRows({
  tab,
  leads,
  onDetail,
  onAction,
}: {
  tab: LeadTab;
  leads: LeadEntry[];
  onDetail: (id: string) => void;
  onAction: (lead: LeadEntry) => void;
}) {
  return leads.length ? (
    <ul className="lead-list">
      {leads.map((lead) => (
        <li className="panel lead-record" key={lead.id}>
          <header>
            <div>
              <span>{leadSegments[lead.segment ?? 'SEM_SEGMENTO']}</span>
              <h3>{leadName(lead.display_name)}</h3>
            </div>
            <span className="lead-badge">{leadStates[lead.state]}</span>
          </header>
          <LeadFacts lead={lead} showResponsible={tab === 'abertos'} />
          <footer>
            <span
              className={
                'lead-quality ' +
                (lead.information_status === 'DESATUALIZADA' ? 'is-stale' : '')
              }
            >
              <Clock3 size={14} aria-hidden="true" />
              {leadInformation[lead.information_status]}
            </span>
            <div>
              <button
                className="secondary"
                type="button"
                onClick={() => onDetail(lead.id)}
              >
                Ver detalhes
              </button>
              {tab !== 'distribuidos' && (
                <LeadActionButton lead={lead} onAction={onAction} />
              )}
            </div>
          </footer>
        </li>
      ))}
    </ul>
  ) : (
    <Empty title="Nenhuma demanda nesta consulta">
      Confira os filtros. A Central exibe os registros comerciais disponíveis
      localmente.
    </Empty>
  );
}

function HistoryRows({
  events,
  onDetail,
}: {
  events: LeadHistory[];
  onDetail?: (id: string) => void;
}) {
  return events.length ? (
    <ol className="lead-history">
      {events.map((event) => (
        <li className="panel lead-record" key={event.id}>
          <header>
            <div>
              {onDetail && <span>{leadName(event.display_name)}</span>}
              <h3>{leadEvents[event.event_type]}</h3>
            </div>
            <span className="lead-badge">{leadSources[event.source]}</span>
          </header>
          <Facts
            items={[
              [
                event.occurred_at ? 'Horário registrado' : 'Horário detectado',
                formatDate(event.event_at),
              ],
              [
                'Confiabilidade',
                event.source === 'CLASSIFICACAO_LOCAL'
                  ? 'Registro local'
                  : event.source === 'CAPTACAO'
                    ? 'Registro de captação'
                    : event.occurred_at
                      ? 'Confirmado pela origem'
                      : 'Detectado, horário original desconhecido',
              ],
              ...(event.previous_name
                ? [
                    ['Responsável anterior', event.previous_name] as [
                      string,
                      string,
                    ],
                  ]
                : []),
              ...(event.next_name
                ? [['Novo responsável', event.next_name] as [string, string]]
                : []),
              ...(event.actor_name
                ? [['Autor registrado', event.actor_name] as [string, string]]
                : []),
            ]}
          />
          {onDetail && (
            <footer>
              <span className="lead-record-id">{event.lead_id}</span>
              <button
                type="button"
                className="secondary"
                onClick={() => onDetail(event.lead_id)}
              >
                Ver demanda
              </button>
            </footer>
          )}
        </li>
      ))}
    </ol>
  ) : (
    <Empty title="Nenhum acontecimento nesta consulta">
      Os registros aparecem aqui conforme a origem e a confiabilidade da
      informação.
    </Empty>
  );
}

function LeadDetailDialog({
  id,
  revision,
  onClose,
  onAction,
}: {
  id: string;
  revision: number;
  onClose: () => void;
  onAction: (lead: LeadEntry) => void;
}) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const { result } = useLeadRequest<LeadDetail>(
    '/api/leads/demandas/' + id + '?page=' + page,
    revision + retry,
  );
  const lead = result?.data?.lead;
  const events = result?.data?.events;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="master-dialog lead-detail">
        <DialogTitle>
          {lead ? leadName(lead.display_name) : 'Detalhes da demanda'}
        </DialogTitle>
        <DialogDescription>
          {lead
            ? leadStates[lead.state] +
              ' · ' +
              leadSegments[lead.segment ?? 'SEM_SEGMENTO']
            : 'Consulta do registro comercial'}
        </DialogDescription>
        {!result ? (
          <Loading />
        ) : result.error ? (
          <div className="alert error" role="alert">
            {result.error}
            <button type="button" onClick={() => setRetry(retry + 1)}>
              Tentar novamente
            </button>
          </div>
        ) : (
          lead &&
          events && (
            <>
              <span className="lead-record-id">{lead.id}</span>
              <LeadFacts lead={lead} detail />
              <LeadActionButton lead={lead} onAction={onAction} />
              <h3>Histórico da demanda</h3>
              <HistoryRows events={events.rows} />
              <Pagination {...events} onPage={setPage} />
            </>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}

function LeadHistoricalDialog({
  id,
  revision,
  onClose,
}: {
  id: string;
  revision: number;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const { result } = useLeadRequest<LeadHistoricalDetail>(
    '/api/leads/historico/' + id + '?page=' + page,
    revision + retry,
  );

  const lead = result?.data?.lead;
  const events = result?.data?.events;

  return (
    <Dialog open onOpenChange={(open) => {
      if (!open) onClose();
    }}>
      <DialogContent className="master-dialog lead-detail">
        <DialogTitle>
          {lead ? leadName(lead.display_name) : 'Histórico comercial'}
        </DialogTitle>
        <DialogDescription>
          Registro comercial preservado. Não representa o estado atual do cliente.
        </DialogDescription>

        {!result ? (
          <Loading />
        ) : result.error ? (
          <div className="alert error" role="alert">
            {result.error}
            <button type="button" onClick={() => setRetry(retry + 1)}>
              Tentar novamente
            </button>
          </div>
        ) : lead && events ? (
          <>
            <span className="lead-record-id">{lead.id}</span>
            <Facts items={[
              ['Segmento', leadSegments[lead.segment ?? 'SEM_SEGMENTO']],
              ['Serviços', lead.services.length
                ? lead.services.map((service) => leadServices[service]).join(', ')
                : 'Não informados'],
              ['Data do evento', lead.event_date
                ? shortDate(lead.event_date)
                : 'Não informada'],
              ['Registro comercial verificado em', formatDate(lead.scope_verified_at)],
            ]} />
            <h3>Histórico comercial da demanda</h3>
            <HistoryRows events={events.rows} />
            <Pagination {...events} onPage={setPage} />
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function LeadWorkspace({ tab }: { tab: LeadTab }) {
  const [draft, setDraft] = useState(emptyFilters);
  const [applied, setApplied] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [detail, setDetail] = useState('');
  const [command, setCommand] = useState<{
    leadId: string;
    requestId: string;
    lease: symbol;
  }>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    error?: string;
    success?: string;
  }>({});
  const current = tab === 'abertos' || tab === 'pendencias' || tab === 'atendimento-proprio';
  const params = new URLSearchParams();
  if (tab === 'abertos' && applied.responsible)
    params.set('responsible', applied.responsible);
  if (!current) {
    params.set('period', applied.period);
    if (applied.period === 'personalizado') {
      params.set('from', applied.from);
      params.set('to', applied.to);
    }
    if (applied.seller) params.set('seller', applied.seller);
    if (applied.state) params.set('state', applied.state);
  }
  for (const key of ['segment', 'service', 'q'] as const) {
    if (applied[key].trim()) params.set(key, applied[key].trim());
  }
  if (tab !== 'visao-geral') params.set('page', String(page));
  const { result, snapshot, isCurrent } = useLeadRequest<LeadView>(
    '/api/leads/' + tab + '?' + params,
    revision,
  );
  const data = result?.data;
  const lease = snapshot.status === 'ready' ? snapshot.lease : undefined;
  const currentRows = data && data.tab !== 'historico' && data.tab !== 'visao-geral'
    ? data.leads.rows : [];
  const commandLead = command && isCurrent(command.lease)
    ? currentRows.find((row) => row.id === command.leadId) : undefined;
  const validCommand = commandLead?.action && command ? { ...command, lead: commandLead } : undefined;
  const runAction = async () => {
    if (!validCommand?.lead.action || busy || !isCurrent(validCommand.lease)) return;
    const { lead, requestId } = validCommand;
    setBusy(true);
    setFeedback({});
    try {
      await api('/api/leads/demandas/' + lead.id + '/' + lead.action, {
        method: 'POST',
        body: JSON.stringify({
          version: lead.classification_version,
          requestId,
        }),
      });
      setFeedback({
        success:
          lead.action === 'assumir'
            ? 'Atendimento assumido na Master Agenda.'
            : 'Demanda retornada às pendências.',
      });
      setCommand(undefined);
      setRevision((value) => value + 1);
    } catch (error) {
      setFeedback({
        error:
          error instanceof Error
            ? error.message
            : 'Não foi possível atualizar a demanda.',
      });
      if ((error as { status?: number }).status === 409) {
        setCommand(undefined);
        setRevision((value) => value + 1);
      }
    } finally {
      setBusy(false);
    }
  };
  const begin = (lead: LeadEntry) => {
    setDetail('');
    setFeedback({});
    const currentLead = currentRows.find((row) => row.id === lead.id);
    if (!lease || !isCurrent(lease) || !currentLead?.action ||
        currentLead.classification_version !== lead.classification_version ||
        currentLead.action !== lead.action) return;
    setCommand({ leadId: currentLead.id, requestId: crypto.randomUUID(), lease });
  };
  let rows: LeadPage<LeadEntry> | LeadPage<LeadHistory> | undefined;
  if (data?.tab === 'historico') rows = data.events;
  else if (data && data.tab !== 'visao-geral') rows = data.leads;
  return (
    <>
      {data && (
        <aside className={'lead-integration ' + (data.demo ? 'is-demo' : '')}>
          <CircleAlert size={19} aria-hidden="true" />
          <div>
            <strong>
              {data.demo
                ? 'Ambiente de demonstração · dados fictícios'
                : leadIntegrationStates[data.integration]}
            </strong>
            <p>
              {data.demo
                ? 'Conjunto local de homologação. A captação e a sincronização reais estão desativadas.'
                : data.integration === 'OPERACIONAL'
                  ? 'Integração habilitada. Os dados exibidos dependem da última observação comercial verificada.'
                  : 'A ausência de registros locais não indica que a fila do BotConversa está vazia.'}
            </p>
          </div>
        </aside>
      )}
      <div className="lead-section-heading">
        <h2>{leadTabs[tab]}</h2>
        <p>{descriptions[tab]}</p>
      </div>
      <LeadFilters
        tab={tab}
        sellers={data?.sellers ?? []}
        responsibles={data?.tab === 'abertos' ? data.responsibles : []}
        draft={draft}
        onDraft={setDraft}
        onApply={(ev) => {
          ev.preventDefault();
          setApplied(draft);
          setPage(1);
        }}
        onClear={() => {
          setDraft(emptyFilters);
          setApplied(emptyFilters);
          setPage(1);
        }}
      />
      {feedback.success && (
        <output className="alert success">{feedback.success}</output>
      )}
      {feedback.error && !validCommand && (
        <div className="alert error" role="alert">
          {feedback.error}
        </div>
      )}
      {!result ? (
        <Loading />
      ) : result.error ? (
        <div className="alert error" role="alert">
          {result.error}
          <button
            type="button"
            onClick={() => setRevision((value) => value + 1)}
          >
            Tentar novamente
          </button>
        </div>
      ) : (
        data && (
          <>
            {!current && (
              <p className="lead-period-note">
                Período de {shortDate(data.from)} a {shortDate(data.to)} ·
                Horário de Fortaleza
              </p>
            )}
            {data.tab === 'visao-geral' ? (
              <LeadOverviewPanel overview={data.overview} />
            ) : data.tab === 'historico' ? (
              <HistoryRows events={data.events.rows} onDetail={setDetail} />
            ) : (
              <LeadRows
                tab={tab}
                leads={data.leads.rows}
                onDetail={setDetail}
                onAction={begin}
              />
            )}
            {rows && <Pagination {...rows} onPage={setPage} />}
          </>
        )
      )}
      {detail && tab === 'historico' && (
        <LeadHistoricalDialog
          key={detail}
          id={detail}
          revision={revision}
          onClose={() => setDetail('')}
        />
      )}
      {detail && tab !== 'historico' && (
        <LeadDetailDialog
          key={detail}
          id={detail}
          revision={revision}
          onClose={() => setDetail('')}
          onAction={begin}
        />
      )}
      {validCommand?.lead.action && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setCommand(undefined);
          }}
        >
          <DialogContent className="master-dialog confirmation-dialog">
            <DialogTitle>{actionLabel[validCommand.lead.action]}?</DialogTitle>
            <DialogDescription>
              {leadName(validCommand.lead.display_name)}. A classificação será
              alterada somente na Master Agenda.
            </DialogDescription>
            {feedback.error && (
              <div className="alert error" role="alert">
                {feedback.error}
              </div>
            )}
            <div className="editor-actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setCommand(undefined)}
              >
                Voltar
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={runAction}
              >
                {busy ? 'Salvando…' : 'Confirmar'}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

export function LeadCenter({ tab }: { tab: LeadTab }) {
  return (
    <div className="lead-center">
      <nav className="lead-nav" aria-label="Seções da Central de Leads">
        {(Object.keys(leadTabs) as LeadTab[]).map((key) => {
          const Icon = icons[key];
          return (
            <Link
              href={'?aba=' + key}
              key={key}
              prefetch={false}
              aria-current={tab === key ? 'page' : undefined}
            >
              <Icon size={17} aria-hidden="true" /> {leadTabs[key]}
            </Link>
          );
        })}
      </nav>
      <LeadWorkspace key={tab} tab={tab} />
    </div>
  );
}
