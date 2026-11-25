'use client';
import { QuickStatus } from './quick-status';
import { useEffect, useState } from 'react';
import {
  CalendarDays,
  Clock3,
  History as HistoryIcon,
  LoaderCircle,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { api, Picker, StatusBadge } from './shared';
import { Confirm } from './confirm';
import {
  AREA_LABEL,
  CATEGORIES,
  TYPES,
  STATUSES,
  STATUS_LABEL,
  OPPORTUNITY_STAGE_LABEL,
  type Profile,
  type Appointment,
  type Status,
  type History,
  dateKey,
  timeLabel,
  dayLabel,
  profileAreas,
  appointmentFormDateTimes,
  appointmentEndsNextDay,
} from '@/lib/domain';
export function AppointmentEditor({
  user,
  team,
  appointment: a,
  defaultDate,
  defaultOpportunity = false,
  linkedOpportunity,
  onClose,
  onSaved,
  onDeleted,
}: {
  user: Profile;
  team: Profile[];
  appointment?: Appointment;
  defaultDate: string;
  defaultOpportunity?: boolean;
  linkedOpportunity?: Appointment;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const defaultOwner =
    a?.owner_id || linkedOpportunity?.owner_id ||
    (user.role === 'ADMIN'
      ? team.find((p) => p.role === 'VENDEDOR' && p.active)?.id || user.id
      : user.id);
  const defaultOwnerProfile = team.find(
    (profile) => profile.id === defaultOwner,
  );
  const [client, setClient] = useState(a?.client || linkedOpportunity?.client || '');
  const [phone, setPhone] = useState(a?.phone || '');
  const initialOwnerAreas = defaultOwnerProfile
    ? profileAreas(defaultOwnerProfile)
    : profileAreas(user);
  const [category, setCategory] = useState<string>(
    a?.category || linkedOpportunity?.category ||
      (initialOwnerAreas[0] ? AREA_LABEL[initialOwnerAreas[0]] : CATEGORIES[0]),
  );
  const [type, setType] = useState<string>(a?.type || 'Visita');
  const [date, setDate] = useState(a ? dateKey(a.starts_at) : defaultDate);
  const [start, setStart] = useState(a ? timeLabel(a.starts_at) : '09:00');
  const [end, setEnd] = useState(a ? timeLabel(a.ends_at) : '10:00');
  const [endsNextDay, setEndsNextDay] = useState(
    a ? appointmentEndsNextDay(a) : false,
  );
  const [owner, setOwner] = useState(defaultOwner);
  const [location, setLocation] = useState(a?.location || '');
  const [link, setLink] = useState(a?.link || '');
  const [notes, setNotes] = useState(a?.notes || '');
  const [status, setStatus] = useState<Status>(a?.status || 'PENDENTE');
  const [reason, setReason] = useState(a?.reason || '');
  const [isOpportunity, setIsOpportunity] = useState(
    a?.is_opportunity || !!a?.opportunity_id || !!linkedOpportunity || defaultOpportunity,
  );
  const [opportunityId, setOpportunityId] = useState(a?.opportunity_id || linkedOpportunity?.id || '');
  const [opportunityChoices, setOpportunityChoices] = useState<Appointment[]>([]);
  const [opportunityValue, setOpportunityValue] = useState(
    a?.opportunity_value == null ? '' : String(a.opportunity_value),
  );
  const [reminders, setReminders] = useState<number[]>(
    a?.reminder_minutes || [30],
  );
  const [customReminder, setCustomReminder] = useState('');
  const [history, setHistory] = useState<History[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!isOpportunity || a?.is_opportunity) return;
    let current = true;
    api<Appointment[]>('/api/appointments?opportunity=true')
      .then(rows => {if(current)setOpportunityChoices(rows);})
      .catch(e => {if(current)setError(e.message);});
    return () => {current=false;};
  }, [isOpportunity, a?.is_opportunity]);
  const [conflict, setConflict] = useState(false);
  const [override, setOverride] = useState(false);
  const [confirmation, setConfirmation] = useState<'discard' | 'save' | null>(
    null,
  );
  const [historyLoading, setHistoryLoading] = useState(!!a);
  const [reminderError, setReminderError] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletionReason, setDeletionReason] = useState('');
  const commercialOutcomeLocked =
    user.role !== 'ADMIN' &&
    !!a?.is_opportunity &&
    ['GANHO', 'PERDA'].includes(a.opportunity_stage || '');
  const snapshot = JSON.stringify({
    client,
    phone,
    category,
    type,
    date,
    start,
    end,
    endsNextDay,
    owner,
    location,
    link,
    notes,
    status,
    reason,
    isOpportunity,
    opportunityId,
    opportunityValue,
    reminders,
  });
  const [initial] = useState(snapshot);
  const dirty = snapshot !== initial;
  const selectedOwner = team.find((person) => person.id === owner);
  const selectedOpportunity = opportunityChoices.find(o => o.id === opportunityId) ||
    (linkedOpportunity?.id === opportunityId ? linkedOpportunity : undefined);
  const incompatibleLink = isOpportunity && !!opportunityId && !!selectedOpportunity &&
    (selectedOpportunity.owner_id !== owner || selectedOpportunity.category !== category);
  const linkWarning = 'A oportunidade vinculada pertence a outro responsável ou área. Escolha uma oportunidade compatível ou desmarque “Adicionar ao Funil Comercial” para desvincular apenas este compromisso.';
  const availableCategories =
    user.role === 'VENDEDOR'
      ? profileAreas(user).map((area) => AREA_LABEL[area])
      : selectedOwner?.role === 'VENDEDOR'
        ? profileAreas(selectedOwner).map((area) => AREA_LABEL[area])
        : [...CATEGORIES];
  function requestClose() {
    if (busy) return;
    if (dirty) setConfirmation('discard');
    else onClose();
  }
  useEffect(() => {
    if (a)
      api<{ history: History[] }>(`/api/appointments/${a.id}`)
        .then((d) => setHistory(d.history))
        .catch((e) => setError(e.message))
        .finally(() => setHistoryLoading(false));
  }, [a]);
  async function save() {
    if (incompatibleLink) { setError(linkWarning); return; }
    setConfirmation(null);
    setBusy(true);
    setError('');
    try {
      const interval = appointmentFormDateTimes(
        date,
        start,
        end,
        endsNextDay,
      );
      await api(a ? `/api/appointments/${a.id}` : '/api/appointments', {
        method: a ? 'PUT' : 'POST',
        body: JSON.stringify({
          client,
          phone,
          category,
          type,
          ...interval,
          owner_id: user.role === 'ADMIN' ? owner : user.id,
          location,
          link,
          notes,
          status,
          reason,
          is_opportunity: !!a?.is_opportunity,
          create_opportunity: isOpportunity && !a?.is_opportunity && !opportunityId,
          opportunity_id: isOpportunity && opportunityId ? opportunityId : null,
          opportunity_value:
            isOpportunity && opportunityValue !== ''
              ? Number(opportunityValue)
              : null,
          reminder_minutes: [...new Set(reminders)],
          version: a?.version,
          override_conflict: override,
        }),
      });
      onSaved();
    } catch (err) {
      const e = err as Error & {
        data?: { code: string; canOverride: boolean };
      };
      setError(e.message);
      setConflict(e.data?.code === 'TIME_CONFLICT' && !!e.data.canOverride);
    } finally {
      setBusy(false);
    }
  }
  const reasonRequired = status === 'NAO_REALIZADA' || status === 'CANCELADA';
  function submit(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    if (incompatibleLink) { setError(linkWarning); return; }
    if (!endsNextDay && end <= start) {
      setError(
        'O horário final deve ser posterior ao inicial. Para eventos após a meia-noite, marque “Termina no dia seguinte”.',
      );
      return;
    }
    if (reasonRequired && !reason.trim()) {
      setError('Informe o motivo para continuar.');
      return;
    }
    if (
  isOpportunity &&
  user.role === 'ADMIN' &&
  selectedOwner?.role !== 'VENDEDOR' &&
  selectedOwner?.role !== 'ADMIN'
) {
  setError('Escolha um responsável válido para a oportunidade.');
  return;
}
    if (reasonRequired && a?.status !== status) {
      setConfirmation('save');
      return;
    }
    void save();
  }
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        <DialogContent
          className={`master-dialog editor-dialog ${a ? 'has-history' : ''}`}
        >
          <div className="editor-heading">
            <span className="editor-icon">
              <CalendarDays size={21} />
            </span>
            <div>
              <DialogTitle>
                {a ? 'Detalhes do compromisso' : 'Novo compromisso'}
              </DialogTitle>
              <DialogDescription>
                {a
                  ? 'Consulte, ajuste e acompanhe o histórico.'
                  : 'Organize o próximo passo do seu comercial.'}
              </DialogDescription>
            </div>
          </div>
          {a && <QuickStatus appointment={a} disabled={dirty}/>}
          <div className="editor-columns">
            <form className="appointment-form" onSubmit={submit}>
              <div className="form-section-title">
                <span>CLIENTE E EVENTO</span>
              </div>
              <div className="form-grid">
                <label className="span-2">
                  Cliente *
                  <input
                    required
                    minLength={2}
                    maxLength={160}
                    placeholder="Nome do cliente ou empresa"
                    value={client}
                    onChange={(e) => setClient(e.target.value)}
                  />
                </label>
                <label>
                  Telefone
                  <input
                    type="tel"
                    maxLength={40}
                    placeholder="(00) 00000-0000"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </label>
                <div className="form-label">
                  Categoria do evento *
                  <Picker
                    label="Categoria do evento"
                    value={category}
                    onChange={setCategory}
                    options={availableCategories.map((value) => ({
                      value,
                      label: value,
                    }))}
                  />
                </div>
                <div className="form-label">
                  Tipo de compromisso *
                  <Picker
                    label="Tipo do compromisso"
                    value={type}
                    onChange={setType}
                    options={TYPES.map((s) => ({ value: s, label: s }))}
                  />
                </div>
                <div className="form-label">
                  Responsável *
                  {user.role === 'ADMIN' ? (
                    <Picker
                      label="Responsável"
                      value={owner}
                      onChange={(v) => {
                        setOwner(v);
                        const selected = team.find((person) => person.id === v);
                        const selectedAreas = selected
                          ? profileAreas(selected)
                          : [];
                        if (selected?.role === 'VENDEDOR' && selectedAreas[0])
                          setCategory(AREA_LABEL[selectedAreas[0]]);
                        setConflict(false);
                        setOverride(false);
                      }}
                      options={team
                        .filter(
                          (t) =>
                            (t.active || t.id === owner) &&
                            (!isOpportunity ||
                              t.role === 'VENDEDOR' ||
                              t.role === 'ADMIN' ||
                              t.id === a?.owner_id),
                        )
                        .map((t) => ({
                          value: t.id,
                          label: `${t.name}${
                            t.role === 'VENDEDOR' && profileAreas(t).length
                              ? ` · ${profileAreas(t)
                                  .map((area) => AREA_LABEL[area])
                                  .join(', ')}`
                              : ' · Administração'
                          }`,
                        }))}
                    />
                  ) : (
                    <div className="locked-field">
                      <ShieldCheck size={16} />
                      {user.name}
                    </div>
                  )}
                </div>
              </div>
              <div className="form-section-title">
                <span>DATA E LOCAL</span>
              </div>
              <div className="form-grid">
                <label className="span-2">
                  Data *
                  <input
                    type="date"
                    required
                    value={date}
                    onChange={(e) => {
                      setDate(e.target.value);
                      setOverride(false);
                      setConflict(false);
                    }}
                  />
                </label>
                <label>
                  Início *
                  <input
                    type="time"
                    required
                    value={start}
                    onChange={(e) => {
                      setStart(e.target.value);
                      setOverride(false);
                      setConflict(false);
                    }}
                  />
                </label>
                <label>
                  Fim *
                  <input
                    type="time"
                    required
                    value={end}
                    onChange={(e) => {
                      setEnd(e.target.value);
                      setOverride(false);
                      setConflict(false);
                    }}
                  />
                </label>
                <label
                  className="overnight-option check-label span-2"
                  htmlFor="appointment-ends-next-day"
                >
                  <Checkbox
                    id="appointment-ends-next-day"
                    checked={endsNextDay}
                    onCheckedChange={(checked) => {
                      setEndsNextDay(checked === true);
                      setOverride(false);
                      setConflict(false);
                    }}
                  />
                  <span>
                    <strong>Termina no dia seguinte</strong>
                    <small>
                      {endsNextDay
                        ? `Fim previsto: ${end} (+1 dia)`
                        : 'Marque para compromissos que atravessam a meia-noite.'}
                    </small>
                  </span>
                </label>
                <label className="span-2">
                  Local
                  <input
                    maxLength={300}
                    placeholder="Ex.: Espaço Master"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                  />
                </label>
                <label className="span-2">
                  Link da reunião
                  <input
                    type="url"
                    maxLength={1500}
                    placeholder="https://..."
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                  />
                </label>
              </div>
              <div className="form-section-title">
                <span>ACOMPANHAMENTO</span>
              </div>
              <div className="form-grid">
                <div className="form-label span-2">
                  Status
                  <Picker
                    label="Status"
                    value={status}
                    onChange={(v) => setStatus(v as Status)}
                    options={STATUSES.map((s) => ({
                      value: s,
                      label: STATUS_LABEL[s],
                    }))}
                  />
                </div>
                {reasonRequired && (
                  <label className="span-2">
                    {status === 'CANCELADA'
                      ? 'Motivo do cancelamento'
                      : 'Motivo da não realização'}{' '}
                    *
                    <textarea
                      required
                      minLength={1}
                      maxLength={2000}
                      rows={3}
                      placeholder="Descreva o que aconteceu..."
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                )}
                <div className="opportunity-field span-2">
                  <label
                    htmlFor="appointment-opportunity"
                    className="opportunity-check"
                  >
                    <Checkbox
                      id="appointment-opportunity"
                      checked={isOpportunity}
                      disabled={commercialOutcomeLocked || !!a?.is_opportunity}
                     onCheckedChange={(checked) => {
  setIsOpportunity(checked === true);
}}
                    />
                    <span>
                      <strong>Adicionar ao Funil Comercial</strong>
                      <small>Crie uma negociação ou vincule uma já existente.</small>
                    </span>
                  </label>
                  {isOpportunity && (
                    <div className="opportunity-details">
                      {!a?.is_opportunity && <Picker label="Vincular oportunidade" value={opportunityId}
                        onChange={setOpportunityId} options={[
                          {value:'',label:'Criar nova oportunidade'},
                          ...opportunityChoices.filter(o=>o.id===opportunityId || (o.owner_id===owner && o.category===category))
                            .map(o=>({value:o.id,label:`${o.client} · ${OPPORTUNITY_STAGE_LABEL[o.opportunity_stage!]}${o.owner_id!==owner || o.category!==category ? ' · vínculo incompatível' : ''}`})),
                        ]}/>}
                      {!opportunityId && <>
                      <label>
                        Valor da oportunidade (R$)
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          max="999999999999.99"
                          step="0.01"
                          placeholder="0,00"
                          value={opportunityValue}
                          disabled={commercialOutcomeLocked}
                          onChange={(event) =>
                            setOpportunityValue(event.target.value)
                          }
                        />
                      </label>
                      <p className="field-help">
                        {a?.opportunity_stage
                          ? `Etapa atual: ${OPPORTUNITY_STAGE_LABEL[a.opportunity_stage]}.`
                          : 'Ao salvar, a oportunidade entrará em Prospecção.'}
                      </p>
                      </>}
                      {opportunityId && <p className="field-help">A negociação e seu valor são editados no Funil. Este compromisso não cria outra oportunidade.</p>}
                      {incompatibleLink && <p className="alert error" role="alert">{linkWarning}</p>}
                    </div>
                  )}
                </div>
                <label className="span-2">
                  Observações
                  <textarea
                    rows={3}
                    maxLength={5000}
                    placeholder="Informações úteis para este compromisso"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </label>
                <div className="form-label span-2">
                  Lembretes
                  <div className="reminder-choices">
                    {[
                      { v: 1440, l: '1 dia' },
                      { v: 60, l: '1 hora' },
                      { v: 30, l: '30 min' },
                      { v: 15, l: '15 min' },
                      ...reminders
                        .filter((v) => ![1440, 60, 30, 15].includes(v))
                        .map((v) => ({ v, l: `${v} min` })),
                    ].map(({ v, l }) => (
                      <label
                        className="check-label"
                        key={v}
                        htmlFor={`reminder-${v}`}
                      >
                        <Checkbox
                          id={`reminder-${v}`}
                          checked={reminders.includes(v)}
                          onCheckedChange={(checked) =>
                            setReminders((r) =>
                              checked
                                ? [...new Set([...r, v])]
                                : r.filter((m) => m !== v),
                            )
                          }
                        />
                        {l}
                      </label>
                    ))}
                  </div>
                  <div className="custom-reminder">
                    <input
                      aria-label="Lembrete personalizado em minutos"
                      type="number"
                      min={0}
                      max={43200}
                      placeholder="Minutos antes"
                      value={customReminder}
                      onChange={(e) => setCustomReminder(e.target.value)}
                    />
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        const n = Number(customReminder);
                        if (
                          !customReminder ||
                          !Number.isInteger(n) ||
                          n < 0 ||
                          n > 43200
                        ) {
                          setReminderError('Informe minutos entre 0 e 43.200.');
                          return;
                        }
                        if (reminders.length >= 6 && !reminders.includes(n)) {
                          setReminderError('Use no máximo 6 lembretes.');
                          return;
                        }
                        setReminders((r) => [...new Set([...r, n])]);
                        setCustomReminder('');
                        setReminderError('');
                      }}
                    >
                      Adicionar
                    </button>
                  </div>
                  {reminderError && (
                    <p className="field-help error" role="alert">
                      {reminderError}
                    </p>
                  )}
                  <p className="field-help">
                    Lembretes exibidos no próprio sistema.
                  </p>
                </div>
              </div>
              {error && (
                <p className="alert error" role="alert">
                  {error}
                </p>
              )}
              {conflict && (
                <label
                  htmlFor="conflict-override"
                  className="conflict-override check-label"
                >
                  <Checkbox
                    id="conflict-override"
                    checked={override}
                    onCheckedChange={(v) => setOverride(!!v)}
                  />
                  Confirmo o agendamento mesmo com conflito de horário.
                </label>
              )}
              <div className="editor-actions">
                {a && (
                  <button
                    type="button"
                    className="text-button danger-text"
                    disabled={busy}
                    onClick={() => setDeleteOpen(true)}
                  >
                    <Trash2 size={15} /> Excluir compromisso
                  </button>
                )}
                {a && status !== 'CANCELADA' && (
                  <button
                    type="button"
                    className="text-button cancel-appointment"
                    disabled={busy}
                    onClick={() => {
                      setStatus('CANCELADA');
                      setReason('');
                    }}
                  >
                    Cancelar compromisso
                  </button>
                )}
                <button
                  type="button"
                  className="secondary"
                  onClick={requestClose}
                  disabled={busy}
                >
                  Fechar
                </button>
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? (
                    <LoaderCircle className="spin" size={16} />
                  ) : (
                    <Save size={16} />
                  )}
                  Salvar compromisso
                </button>
              </div>
            </form>
            {a && (
              <aside className="history-panel">
                <h3>
                  <HistoryIcon size={16} />
                  Histórico
                </h3>
                <StatusBadge status={a.status} />
                <div className="history-list">
                  {history.length ? (
                    history.map((h) => (
                      <div className="history-item" key={h.id}>
                        <span className="history-dot" />
                        <strong>{h.actor_name}</strong>
                        <p>{h.action}</p>
                        {Object.entries(h.changes).map(([key, change]) => (
                          <div className="history-change" key={key}>
                            <span>{fieldName(key)}</span>
                            <p>
                              <del>
                                {displayValue(change.before, key, team)}
                              </del>
                              <span> → </span>
                              {displayValue(change.after, key, team)}
                            </p>
                          </div>
                        ))}
                        <time>
                          {dayLabel(h.created_at)} · {timeLabel(h.created_at)}
                        </time>
                      </div>
                    ))
                  ) : (
                    <p className="muted">
                      {historyLoading
                        ? 'Carregando histórico...'
                        : 'Nenhuma alteração registrada.'}
                    </p>
                  )}
                </div>
                <p className="field-help">
                  <Clock3 size={12} />
                  Alterações registradas automaticamente.
                </p>
              </aside>
            )}
          </div>
        </DialogContent>
      </Dialog>
      {confirmation && (
        <Confirm
          title={
            confirmation === 'discard'
              ? 'Descartar alterações?'
              : status === 'CANCELADA'
                ? 'Confirmar cancelamento?'
                : 'Confirmar não realização?'
          }
          description={
            confirmation === 'discard'
              ? 'As alterações não salvas serão descartadas. O compromisso existente será preservado.'
              : 'O motivo e a alteração ficarão registrados no histórico do compromisso.'
          }
          label={
            confirmation === 'discard'
              ? 'Descartar alterações'
              : 'Confirmar e salvar'
          }
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            if (confirmation === 'discard') onClose();
            else void save();
          }}
        />
      )}
      {deleteOpen && a && (
        <Dialog
          open
          onOpenChange={(open) => !open && !busy && setDeleteOpen(false)}
        >
          <DialogContent className="master-dialog reason-dialog">
            <DialogTitle>Excluir compromisso?</DialogTitle>
            <DialogDescription>
              O registro deixará de aparecer na Agenda e no Funil, mas
              continuará disponível para auditoria.
            </DialogDescription>
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                if (
                  a.opportunity_stage === 'GANHO' &&
                  deletionReason.trim().length < 3
                ) {
                  setError(
                    'Informe a justificativa para excluir uma venda ganha.',
                  );
                  return;
                }
                setBusy(true);
                setError('');
                try {
                  await api(`/api/appointments/${a.id}`, {
                    method: 'DELETE',
                    body: JSON.stringify({
                      reason: deletionReason,
                      confirmed: true,
                    }),
                  });
                  onDeleted();
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : 'Não foi possível excluir.',
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label>
                Motivo {a.opportunity_stage === 'GANHO' ? '*' : '(opcional)'}
                <textarea
                  required={a.opportunity_stage === 'GANHO'}
                  minLength={a.opportunity_stage === 'GANHO' ? 3 : undefined}
                  maxLength={1000}
                  rows={3}
                  value={deletionReason}
                  onChange={(event) => setDeletionReason(event.target.value)}
                  placeholder="Registre o motivo para a auditoria."
                />
              </label>
              {error && (
                <p className="alert error" role="alert">
                  {error}
                </p>
              )}
              <div className="editor-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => setDeleteOpen(false)}
                >
                  Voltar
                </button>
                <button
                  className="danger-button"
                  disabled={
                    busy ||
                    (a.opportunity_stage === 'GANHO' &&
                      deletionReason.trim().length < 3)
                  }
                >
                  Confirmar exclusão
                </button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
function fieldName(key: string) {
  return (
    (
      {
        client: 'Cliente',
        phone: 'Telefone',
        category: 'Categoria',
        type: 'Tipo',
        starts_at: 'Início',
        ends_at: 'Fim',
        owner_id: 'Responsável',
        location: 'Local',
        link: 'Link',
        notes: 'Observações',
        status: 'Status',
        reason: 'Motivo',
        reminder_minutes: 'Lembretes',
        is_opportunity: 'Oportunidade',
        opportunity_stage: 'Etapa do funil',
        opportunity_value: 'Valor da oportunidade',
        opportunity_loss_reason: 'Justificativa da perda',
        opportunity_closed_at: 'Fechamento comercial',
      } as Record<string, string>
    )[key] || key
  );
}
function displayValue(value: unknown, key: string, team: Profile[]) {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? value.toString()
        : value == null
          ? ''
          : JSON.stringify(value);
  if (!text) return '—';
  if (key === 'owner_id')
    return team.find((t) => t.id === text)?.name || 'Responsável anterior';
  if (key === 'status') return STATUS_LABEL[text as Status] || text;
  if (key === 'opportunity_stage')
    return (
      OPPORTUNITY_STAGE_LABEL[text as keyof typeof OPPORTUNITY_STAGE_LABEL] ||
      text
    );
  if (key === 'is_opportunity') return text === 'true' ? 'Sim' : 'Não';
  if (key === 'opportunity_value')
    return Number(text).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    });
  if (key.endsWith('_at')) return dayLabel(text) + ' ' + timeLabel(text);
  if (Array.isArray(value)) return value.join(', ') + ' min';
  return text;
}
export function StatusDialog({
  appointment,
  status,
  onClose,
  onSaved,
}: {
  appointment: Appointment;
  status: Status;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="master-dialog reason-dialog">
        <DialogTitle>
          {status === 'CANCELADA'
            ? 'Cancelar compromisso'
            : 'Marcar como não realizada'}
        </DialogTitle>
        <DialogDescription>
          {appointment.client} · {appointment.type}. Informe o motivo para
          manter o histórico atualizado.
        </DialogDescription>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!reason.trim()) {
              setError('Informe o motivo para continuar.');
              return;
            }
            setBusy(true);
            setError('');
            try {
              await api(`/api/appointments/${appointment.id}/status`, {
                method: 'PATCH',
                body: JSON.stringify({
                  status,
                  reason,
                  version: appointment.version,
                }),
              });
              onSaved();
            } catch (e) {
              setError(
                e instanceof Error ? e.message : 'Não foi possível atualizar.',
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Motivo *
            <textarea
              required
              rows={4}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Descreva o motivo..."
            />
          </label>
          {error && (
            <p className="alert error" role="alert">
              {error}
            </p>
          )}
          <div className="editor-actions">
            <button type="button" className="secondary" onClick={onClose}>
              Voltar
            </button>
            <button className="primary" disabled={busy || !reason.trim()}>
              Confirmar alteração
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
