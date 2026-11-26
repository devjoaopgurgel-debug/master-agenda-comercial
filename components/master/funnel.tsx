'use client';
import { ExportReport } from './report-center';
import { useState, type ReactNode } from 'react';
import {
  Baby,
  BriefcaseBusiness,
  CakeSlice,
  GraduationCap,
  Ellipsis,
  ArrowUpRight,
  Pencil,
  ArrowRightLeft,
  CalendarPlus,
  Clock3,
  HeartHandshake,
  LayoutGrid,
  List,
  Plus,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { canManageOpportunity, OpportunityDeleteDialog, OpportunityStageDialog, OpportunityStagePicker, updateOpportunityStage } from './opportunity-actions';
import { ContextHelp } from './context-help';
import { ProfileAvatar } from './profile-photo';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { filterFunnelByCreatedAt, funnelCreatedRange, type FunnelDatePreset, type FunnelDateRange } from '@/lib/funnel-date-filter';
import { filterFunnelByAreas } from '@/lib/funnel-area-filter';
import {
  AREA_LABEL,
  OPPORTUNITY_STAGES,
  OPPORTUNITY_STAGE_LABEL,
  dayLabel,
  formatCurrency,
  dateKey,
  profileAreas,
  type Appointment,
  type OpportunityStage,
  type Profile,
} from '@/lib/domain';

const opportunityDragType = 'application/x-master-opportunity';

const areaFilters = [
  { value: '', label: 'Geral', icon: LayoutGrid },
  { value: 'Corporativo', label: 'Corporativo', icon: BriefcaseBusiness },
  { value: 'Batizado', label: 'Batizado', icon: Baby },
  { value: 'Casamento', label: 'Casamento', icon: HeartHandshake },
  { value: 'Aniversário', label: 'Aniversário', icon: CakeSlice },
  { value: 'Formatura', label: 'Formatura', icon: GraduationCap },
];

export function Funnel({
  appointments,
  user,
  onOpen,
  onSchedule,
  team,
  searchControls,
  activeSearchFilters, ownerFilter, searchFilter,
  onClearSearch,
  onCreate,
  onReload,
  onMessage,
}: {
  appointments: Appointment[];
  user: Profile;
  onOpen: (appointment: Appointment, edit?: boolean) => void;
  onSchedule: (appointment: Appointment) => void;
  team: Profile[];
  searchControls: ReactNode;
  activeSearchFilters: number; ownerFilter:string; searchFilter:string;
  onClearSearch: () => void;
  onCreate: () => void;
  onReload: () => void;
  onMessage: (message: string) => void;
}) {
  const [datePreset, setDatePreset] = useState<FunnelDatePreset>('all');
  const [customDates, setCustomDates] = useState<FunnelDateRange>({ from: '', to: '' });
  const allRows = appointments.filter((appointment) => appointment.is_opportunity);
  const [selectedAreas, setSelectedAreas] = useState<string[]>([]);
  const [view, setView] = useState<'board'|'list'>('board');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterCount = activeSearchFilters + selectedAreas.length + Number(datePreset !== 'all');
  const rows = filterFunnelByAreas(filterFunnelByCreatedAt(allRows, datePreset, customDates), selectedAreas);
  const selectedRange = funnelCreatedRange(datePreset, customDates);
  const invalidRange = !!selectedRange.from && !!selectedRange.to &&
    selectedRange.from > selectedRange.to;
  const allowedCategories =
    user.role === 'ADMIN'
      ? null
      : new Set(profileAreas(user).map((area) => AREA_LABEL[area]));
  const visibleAreaFilters = areaFilters.filter(
    (filter) =>
      !filter.value ||
      !allowedCategories ||
      allowedCategories.has(filter.value as never),
  );
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<OpportunityStage | null>(null);
  const [mobileStage, setMobileStage] =
    useState<OpportunityStage>('PROSPECCAO');
  const [pending, setPending] = useState<{
    appointment: Appointment;
    stage: 'GANHO' | 'PERDA';
  } | null>(null);
  const [deleteChoice, setDeleteChoice] = useState<Appointment | null>(null);
  const [stageChoice, setStageChoice] = useState<Appointment | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const now = new Date();
  const won = rows.filter((row) => row.opportunity_stage === 'GANHO');
  const lost = rows.filter((row) => row.opportunity_stage === 'PERDA');
  const negotiating = rows.filter((row) =>
    ['ORCAMENTO', 'NEGOCIACAO'].includes(row.opportunity_stage || ''),
  );
  const metrics = {
    total: rows.length,
    negotiation: negotiating.reduce(
      (sum, row) => sum + (row.opportunity_value || 0),
      0,
    ),
    won: won.reduce((sum, row) => sum + (row.opportunity_value || 0), 0),
    conversion:
      won.length + lost.length
        ? (won.length / (won.length + lost.length)) * 100
        : 0,
  };

  async function move(appointment: Appointment, stage: OpportunityStage) {
    if (movingId || appointment.opportunity_stage === stage) return;
    if (
      user.role !== 'ADMIN' &&
      ['GANHO', 'PERDA'].includes(appointment.opportunity_stage || '')
    ) {
      onMessage(
        'Uma oportunidade fechada só pode ser alterada pela administração.',
      );
      return;
    }
    if (stage === 'GANHO' || stage === 'PERDA') {
      setPending({ appointment, stage });
      return;
    }
    setMovingId(appointment.id);
    try {
      await updateOpportunityStage(appointment, stage, appointment.opportunity_value, '');
      onReload();
      onMessage(
        `${appointment.client} avançou para ${OPPORTUNITY_STAGE_LABEL[stage]}.`,
      );
    } catch (error) {
      onMessage(
        error instanceof Error
          ? error.message
          : 'Não foi possível atualizar a oportunidade.',
      );
    } finally {
      setMovingId(null);
    }
  }

  function actions(appointment: Appointment) {
    const manage = canManageOpportunity(user, appointment);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger className="studio-deal-menu-trigger" aria-label={`Ações de ${appointment.client}`}>
          <Ellipsis size={19} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="studio-deal-menu">
          <DropdownMenuItem onClick={() => onOpen(appointment)}><ArrowUpRight /> Abrir oportunidade</DropdownMenuItem>
          {manage && <>
            <DropdownMenuItem onClick={() => onOpen(appointment, true)}><Pencil /> Editar oportunidade</DropdownMenuItem>
            <DropdownMenuItem disabled={!!movingId} onClick={() => setStageChoice(appointment)}><ArrowRightLeft /> Alterar etapa</DropdownMenuItem>
          </>}
          <DropdownMenuItem onClick={() => onSchedule(appointment)}><CalendarPlus /> Agendar atividade</DropdownMenuItem>
          {manage && <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setDeleteChoice(appointment)}><Trash2 /> Excluir oportunidade</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <>
      <div className="v4-funnel-controls">
        <div className="v4-funnel-top">
          <div className="v4-view-switch" aria-label="Visualização do funil">
            <button type="button" aria-pressed={view==='board'} onClick={()=>setView('board')}><LayoutGrid size={15}/> Quadro</button>
            <button type="button" aria-pressed={view==='list'} onClick={()=>setView('list')}><List size={16}/> Lista</button>
          </div>
          {searchControls}
          <ExportReport module="funil" defaults={{...selectedRange,owner:ownerFilter,areas:selectedAreas,q:searchFilter}}/>
          <button type="button" className="secondary" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(open => !open)}>
            <SlidersHorizontal size={15} /> Filtros {filterCount > 0 && <span>({filterCount})</span>}
          </button>
          <ContextHelp title="Oportunidades sem acompanhamento">O sinal indica que uma oportunidade aberta está há pelo menos sete dias sem atualização. É um lembrete de acompanhamento.</ContextHelp>
          {filterCount > 0 && <button type="button" className="text-button" onClick={() => {
            onClearSearch();
            setSelectedAreas([]);
            setDatePreset('all');
            setCustomDates({ from: '', to: '' });
          }}>Limpar filtros</button>}
        </div>
      {filtersOpen && <>
      <div className="funnel-toolbar">
        <fieldset className="funnel-area-checks" aria-label="Filtrar funil por áreas comerciais">
          <legend>Áreas comerciais</legend>
          <button type="button" className="funnel-area-all"
            aria-pressed={selectedAreas.length === 0}
            onClick={() => setSelectedAreas([])}>
            Todas
          </button>
          {visibleAreaFilters.filter(filter => filter.value).map(filter => {
            const Icon = filter.icon;
            const selected = selectedAreas.includes(filter.value);
            return (
              <label key={filter.value} className={selected ? 'selected' : ''}>
                <input type="checkbox" checked={selected}
                  aria-label={`Incluir ${filter.label} no Funil`}
                  onChange={event => setSelectedAreas(previous =>
                    event.target.checked
                      ? [...previous, filter.value]
                      : previous.filter(area => area !== filter.value))}/>
                <Icon size={16} aria-hidden />
                {filter.label}
              </label>
            );
          })}
        </fieldset>
      </div>

      <section className="funnel-date-filters" aria-label="Filtrar oportunidades por data de criação">
        <label>
          Período de criação
          <select
            aria-label="Período de criação das oportunidades"
            value={datePreset}
            onChange={(event) => setDatePreset(event.target.value as FunnelDatePreset)}
          >
            <option value="all">Todas as datas</option>
            <option value="today">Hoje</option>
            <option value="week">Esta semana</option>
            <option value="month">Este mês</option>
            <option value="custom">Personalizado</option>
          </select>
        </label>
        {datePreset === 'custom' && (
          <>
            <label>
              De
              <input
                aria-label="Data inicial de criação"
                type="date"
                value={customDates.from}
                onChange={(event) => setCustomDates((previous) =>
                  ({ ...previous, from: event.target.value }))}
              />
            </label>
            <label>
              Até
              <input
                aria-label="Data final de criação"
                type="date"
                value={customDates.to}
                onChange={(event) => setCustomDates((previous) =>
                  ({ ...previous, to: event.target.value }))}
              />
            </label>
          </>
        )}
        <p className="funnel-period-note" aria-live="polite">
          {invalidRange
            ? 'A data inicial não pode ser posterior à data final.'
            : `${rows.length} de ${allRows.length} oportunidades · data de cadastro, horário de Brasília`}
        </p>
      </section>
      </>}
      </div>

      <section className="commercial-kpis" aria-label="Resumo do funil">
        <Metric label="Total de oportunidades" value={String(metrics.total)} />
        <Metric
          label="Valor em negociação"
          value={formatCurrency(metrics.negotiation)}
        />
        <Metric label="Vendas ganhas" value={formatCurrency(metrics.won)} />
        <Metric
          label="Taxa de conversão"
          value={`${Math.round(metrics.conversion)}%`}
          help="Ganhos ÷ (ganhos + perdas)"
        />
      </section>

      {view==='board' ? <>
      <div className="pipeline-mobile-tabs" aria-label="Etapas do funil">
        {OPPORTUNITY_STAGES.map((stage) => (
          <button
            type="button"
            key={stage}
            aria-pressed={mobileStage === stage}
            onClick={() => setMobileStage(stage)}
          >
            {OPPORTUNITY_STAGE_LABEL[stage]}
            <span>
              {rows.filter((row) => row.opportunity_stage === stage).length}
            </span>
          </button>
        ))}
      </div>

      <div className="pipeline-board">
        {OPPORTUNITY_STAGES.map((stage) => {
          const stageRows = rows.filter(
            (appointment) => appointment.opportunity_stage === stage,
          );
          const total = stageRows.reduce(
            (sum, appointment) => sum + (appointment.opportunity_value || 0),
            0,
          );
          return (
            <section
              key={stage}
              className={`pipeline-column pipeline-${stage.toLowerCase()} ${
                over === stage ? 'drag-over' : ''
              } ${mobileStage === stage ? 'mobile-selected' : ''}`}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(opportunityDragType)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setOver(stage);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(event) => {
                event.preventDefault();
                const id = event.dataTransfer.getData(opportunityDragType);
                const appointment = rows.find((row) => row.id === id && canManageOpportunity(user, row));
                setDragging(null);
                setOver(null);
                if (appointment) void move(appointment, stage);
              }}
            >
              <header>
                <div>
                  <span className="pipeline-dot" />
                  <h2>{OPPORTUNITY_STAGE_LABEL[stage]}</h2>
                  <b>{stageRows.length}</b>
                </div>
                <strong>{formatCurrency(total)}</strong>
                {stage === 'PROSPECCAO' && (
                  <button
                    type="button"
                    aria-label="Criar oportunidade"
                    title="Criar oportunidade"
                    onClick={onCreate}
                  >
                    <Plus size={17} />
                  </button>
                )}
              </header>
              <div className="pipeline-cards">
                {stageRows.map((appointment) => (
                  <article
                    key={appointment.id}
                    className={
                      dragging === appointment.id
                        ? 'opportunity-card dragging'
                        : 'opportunity-card'
                    }
                  >
                    <button
                      type="button"
                      draggable={!movingId && canManageOpportunity(user, appointment)}
                      className="opportunity-card-main"
                      onClick={() => onOpen(appointment)}
                      onDragStart={(event) => {
                        setDragging(appointment.id);
                        event.dataTransfer.setData(
                          opportunityDragType,
                          appointment.id,
                        );
                        event.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragEnd={() => {
                        setDragging(null);
                        setOver(null);
                      }}
                    >
                      <strong>{appointment.client}</strong>
                      <small>{appointment.category}</small>
                      <b>{appointment.opportunity_value == null ? 'Valor a definir' : formatCurrency(appointment.opportunity_value)}</b>
                      <span className="opportunity-owner">
                        <ProfileAvatar person={{ id: appointment.owner_id, name: appointment.owner_name,
                          avatar_updated_at: team.find(person => person.id === appointment.owner_id)?.avatar_updated_at }} />
                        <span>{appointment.owner_name}<small>
                          {dateKey(appointment.updated_at) === dateKey(now)
                            ? 'Atualizado hoje' : `Atualizado em ${dayLabel(appointment.updated_at)}`}
                        </small></span>
                      </span>
                      {stage !== 'GANHO' && stage !== 'PERDA' &&
                        now.getTime() - new Date(appointment.updated_at).getTime() >= 7 * 86400000 &&
                        <span className="studio-deal-attention"><Clock3 size={13} /> Sem atualização há 7 dias ou mais</span>}
                      {movingId === appointment.id && <span className="studio-deal-attention">Movendo…</span>}
                    </button>
                    {actions(appointment)}
                  </article>
                ))}
                {!stageRows.length && (
                  <div className="empty-pipeline-stage">
                    Nenhuma oportunidade nesta etapa.
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>
      </> : <section className="panel v4-deals-list">
        <header className="hub-panel-heading"><div><h2>Oportunidades</h2><p>{rows.length} registros no filtro atual</p></div><button className="secondary" type="button" onClick={onCreate}><Plus size={16}/> Adicionar</button></header>
        {rows.length ? <div className="v4-table-scroll"><table><thead><tr><th>Cliente / Evento</th><th>Responsável</th><th>Valor</th><th>Etapa</th><th>Ações</th></tr></thead><tbody>
          {rows.map(appointment=><tr key={appointment.id}>
            <td><button className="table-link" type="button" onClick={()=>onOpen(appointment)}>{appointment.client}</button><small>{appointment.category}</small></td>
            <td>{appointment.owner_name}</td><td><strong>{appointment.opportunity_value == null ? 'Valor a definir' : formatCurrency(appointment.opportunity_value)}</strong></td>
            <td>{OPPORTUNITY_STAGE_LABEL[appointment.opportunity_stage || 'PROSPECCAO']}</td>
            <td>{actions(appointment)}</td>
          </tr>)}
        </tbody></table></div> : <div className="hub-empty"><h3>Nenhuma oportunidade neste recorte</h3><p>Altere os filtros ou adicione um cliente.</p></div>}
      </section>}
      {deleteChoice && <OpportunityDeleteDialog appointment={deleteChoice}
        onClose={() => setDeleteChoice(null)}
        onSaved={() => {
          setDeleteChoice(null);
          onReload();
          onMessage('Oportunidade retirada do Funil. Histórico e Agenda preservados.');
        }} />}
      {stageChoice && <OpportunityStagePicker appointment={stageChoice}
        onClose={() => setStageChoice(null)}
        onSelect={stage => {
          setStageChoice(null);
          void move(stageChoice, stage);
        }} />}
      {pending && (
        <OpportunityStageDialog
          appointment={pending.appointment}
          stage={pending.stage}
          onClose={() => setPending(null)}
          onSaved={() => {
            setPending(null);
            onReload();
            onMessage(
              pending.stage === 'GANHO'
                ? 'Venda registrada com sucesso.'
                : 'Perda registrada com justificativa.',
            );
          }}
        />
      )}
    </>
  );
}

function Metric({
  label,
  value,
  help,
}: {
  label: string;
  value: string;
  help?: string;
}) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
      {help && <small className="studio-heading-with-help">{help} <ContextHelp title="Taxa de conversão">Divide os negócios ganhos pela soma de ganhos e perdas que aparecem neste recorte do Funil.</ContextHelp></small>}
    </div>
  );
}
