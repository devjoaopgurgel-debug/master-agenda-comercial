'use client';
import { useState } from 'react';
import {
  Baby,
  BriefcaseBusiness,
  CakeSlice,
  GraduationCap,
  GripVertical,
  HeartHandshake,
  LayoutGrid,
  List,
  LoaderCircle,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { Picker, api } from './shared';
import { filterFunnelByCreatedAt, funnelCreatedRange, type FunnelDatePreset, type FunnelDateRange } from '@/lib/funnel-date-filter';
import { filterFunnelByAreas } from '@/lib/funnel-area-filter';
import {
  AREA_LABEL,
  OPPORTUNITY_STAGES,
  OPPORTUNITY_STAGE_LABEL,
  dayLabel,
  formatCurrency,
  initials,
  profileAreas,
  type Appointment,
  type OpportunityStage,
  type Profile,
} from '@/lib/domain';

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
  onCreate,
  onReload,
  onMessage,
}: {
  appointments: Appointment[];
  user: Profile;
  onOpen: (appointment: Appointment) => void;
  onCreate: () => void;
  onReload: () => void;
  onMessage: (message: string) => void;
}) {
  const [datePreset, setDatePreset] = useState<FunnelDatePreset>('all');
  const [customDates, setCustomDates] = useState<FunnelDateRange>({ from: '', to: '' });
  const allRows = appointments.filter((appointment) => appointment.is_opportunity);
  const [selectedAreas, setSelectedAreas] = useState<string[]>([]);
  const [view, setView] = useState<'board'|'list'>('board');
  const [areaOpen,setAreaOpen] = useState(false);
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
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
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
    if (appointment.opportunity_stage === stage) return;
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
    try {
      await api(`/api/opportunities/${appointment.id}/stage`, {
        method: 'PATCH',
        body: JSON.stringify({
          stage,
          value: appointment.opportunity_value,
          reason: '',
          version: appointment.version,
        }),
      });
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
    }
  }

  return (
    <>
      <div className="v4-funnel-controls">
        <div className="v4-funnel-top">
          <div className="v4-view-switch" aria-label="Visualização do funil">
            <button type="button" aria-pressed={view==='board'} onClick={()=>setView('board')}><LayoutGrid size={15}/> Quadro</button>
            <button type="button" aria-pressed={view==='list'} onClick={()=>setView('list')}><List size={16}/> Lista</button>
          </div>
          <button type="button" className="secondary" aria-expanded={areaOpen} onClick={()=>setAreaOpen(v=>!v)}>Áreas {selectedAreas.length?('('+selectedAreas.length+')'):'· Todas'}</button>
        </div>
      {areaOpen && <div className="funnel-toolbar">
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
      </div>}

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
                event.preventDefault();
                setOver(stage);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(event) => {
                event.preventDefault();
                const appointment = rows.find((row) => row.id === dragging);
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
                      draggable={
                        user.role === 'ADMIN' ||
                        !['GANHO', 'PERDA'].includes(stage)
                      }
                      className="opportunity-card-main"
                      onClick={() => onOpen(appointment)}
                      onDragStart={(event) => {
                        setDragging(appointment.id);
                        event.dataTransfer.setData(
                          'text/plain',
                          appointment.id,
                        );
                        event.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragEnd={() => {
                        setDragging(null);
                        setOver(null);
                      }}
                    >
                      <span className="opportunity-card-top">
                        <span>{appointment.type}</span>
                        <GripVertical size={15} aria-hidden />
                      </span>
                      <strong>{appointment.client}</strong>
                      <small>{appointment.category}</small>
                      <b>{formatCurrency(appointment.opportunity_value)}</b>
                      <span className="opportunity-date">
                        {appointment.record_kind === 'OPPORTUNITY' ? 'Sem agendamento obrigatório' :
                        dayLabel(appointment.starts_at, {
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                        })}
                      </span>
                      <span className="opportunity-owner">
                        <i>{initials(appointment.owner_name)}</i>
                        {appointment.owner_name}
                      </span>
                      {stage === 'PERDA' && (
                        <em>{appointment.opportunity_loss_reason}</em>
                      )}
                    </button>
                    <Picker
                      label={`Alterar etapa de ${appointment.client}`}
                      value={stage}
                      onChange={(value) =>
                        void move(appointment, value as OpportunityStage)
                      }
                      options={OPPORTUNITY_STAGES.map((value) => ({
                        value,
                        label: OPPORTUNITY_STAGE_LABEL[value],
                      }))}
                      className="stage-picker"
                    />
                    {(user.role === 'ADMIN' ||
                      (appointment.owner_id === user.id && !['GANHO', 'PERDA'].includes(stage))) && (
                      <button
                        type="button"
                        className="text-button danger-text"
                        aria-label={`Excluir oportunidade de ${appointment.client}`}
                        onClick={() => {
                          setDeleteChoice(appointment);
                          setDeleteReason('');
                          setDeleteError('');
                        }}
                      >
                        <Trash2 size={15} /> Excluir
                      </button>
                    )}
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
            <td>{appointment.owner_name}</td><td><strong>{formatCurrency(appointment.opportunity_value)}</strong></td>
            <td><Picker label={`Alterar etapa de ${appointment.client}`} value={appointment.opportunity_stage||'PROSPECCAO'} onChange={value=>void move(appointment,value as OpportunityStage)} options={OPPORTUNITY_STAGES.map(value=>({value,label:OPPORTUNITY_STAGE_LABEL[value]}))}/></td>
            <td><div className="v4-row-actions"><button className="secondary" type="button" onClick={()=>onOpen(appointment)}>Abrir</button>
            {(user.role==='ADMIN'||(appointment.owner_id===user.id&&!['GANHO','PERDA'].includes(appointment.opportunity_stage||'')))&&<button type="button" className="v4-delete" aria-label={`Excluir oportunidade de ${appointment.client}`} onClick={()=>{setDeleteChoice(appointment);setDeleteReason('');setDeleteError('');}}><Trash2 size={15}/></button>}</div></td>
          </tr>)}
        </tbody></table></div> : <div className="hub-empty"><h3>Nenhuma oportunidade neste recorte</h3><p>Altere os filtros ou adicione um cliente.</p></div>}
      </section>}
      {deleteChoice && (
        <Dialog open onOpenChange={(open) => !open && !deleting && setDeleteChoice(null)}>
          <DialogContent className="master-dialog reason-dialog">
            <DialogTitle>Excluir oportunidade do Funil?</DialogTitle>
            <DialogDescription>
              {deleteChoice.client} · {deleteChoice.category}. O registro sairá do Funil,
              mas o histórico será preservado. Compromissos vinculados continuam na Agenda,
              apenas sem o vínculo comercial.
              {deleteChoice.record_kind === 'APPOINTMENT' &&
                ' Este registro antigo continuará aparecendo na Agenda.'}
            </DialogDescription>
            <form onSubmit={async (event) => {
              event.preventDefault();
              if (deleteChoice.opportunity_stage === 'GANHO' && deleteReason.trim().length < 3) {
                setDeleteError('Informe uma justificativa para excluir uma venda ganha.');
                return;
              }
              setDeleting(true);
              setDeleteError('');
              try {
                await api(`/api/opportunities/${deleteChoice.id}`, {
                  method: 'DELETE',
                  body: JSON.stringify({
                    confirmed: true,
                    version: deleteChoice.version,
                    reason: deleteReason.trim(),
                  }),
                });
                setDeleteChoice(null);
                onReload();
                onMessage('Oportunidade retirada do Funil. Histórico e Agenda preservados.');
              } catch (error) {
                setDeleteError(error instanceof Error ? error.message : 'Não foi possível excluir.');
              } finally {
                setDeleting(false);
              }
            }}>
              <label>
                Justificativa {deleteChoice.opportunity_stage === 'GANHO' ? '*' : '(opcional)'}
                <textarea
                  value={deleteReason}
                  onChange={(event) => setDeleteReason(event.target.value)}
                  required={deleteChoice.opportunity_stage === 'GANHO'}
                  minLength={deleteChoice.opportunity_stage === 'GANHO' ? 3 : undefined}
                  maxLength={2000}
                  rows={3}
                  placeholder="Motivo da exclusão"
                />
              </label>
              {deleteError && <p className="alert error" role="alert">{deleteError}</p>}
              <div className="editor-actions">
                <button className="secondary" type="button" disabled={deleting}
                  onClick={() => setDeleteChoice(null)}>Cancelar</button>
                <button className="danger-button" disabled={deleting ||
                  (deleteChoice.opportunity_stage === 'GANHO' && deleteReason.trim().length < 3)}>
                  {deleting ? 'Excluindo…' : 'Confirmar exclusão'}
                </button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}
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
      {help && <small>{help}</small>}
    </div>
  );
}

function OpportunityStageDialog({
  appointment,
  stage,
  onClose,
  onSaved,
}: {
  appointment: Appointment;
  stage: 'GANHO' | 'PERDA';
  onClose: () => void;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(
    appointment.opportunity_value == null
      ? ''
      : String(appointment.opportunity_value),
  );
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="master-dialog opportunity-stage-dialog">
        <DialogTitle>
          {stage === 'GANHO' ? 'Concluir venda' : 'Registrar perda'}
        </DialogTitle>
        <DialogDescription>
          {appointment.client} · {appointment.category}. Esta alteração ficará
          registrada no histórico.
        </DialogDescription>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (stage === 'GANHO' && Number(value) <= 0) {
              setError(
                'Informe um valor maior que zero para concluir a venda.',
              );
              return;
            }
            if (stage === 'PERDA' && !reason.trim()) {
              setError('Informe a justificativa da perda.');
              return;
            }
            setBusy(true);
            setError('');
            try {
              await api(`/api/opportunities/${appointment.id}/stage`, {
                method: 'PATCH',
                body: JSON.stringify({
                  stage,
                  value: value === '' ? null : Number(value),
                  reason,
                  version: appointment.version,
                }),
              });
              onSaved();
            } catch (cause) {
              setError(
                cause instanceof Error
                  ? cause.message
                  : 'Não foi possível atualizar a oportunidade.',
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Valor da oportunidade {stage === 'GANHO' ? '*' : ''}
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              required={stage === 'GANHO'}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="0,00"
            />
          </label>
          {stage === 'PERDA' && (
            <label>
              Justificativa da perda *
              <textarea
                required
                maxLength={2000}
                rows={4}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Informe por que a oportunidade foi perdida."
              />
            </label>
          )}
          {error && (
            <p className="alert error" role="alert">
              {error}
            </p>
          )}
          <div className="editor-actions">
            <button type="button" className="secondary" onClick={onClose}>
              Voltar
            </button>
            <button className="primary" disabled={busy}>
              {busy && <LoaderCircle className="spin" size={16} />}
              Confirmar
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
