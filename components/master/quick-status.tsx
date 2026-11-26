'use client';

import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Ban, Check, Clock3, X } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { STATUS_LABEL, type Appointment, type Status } from '@/lib/domain';
import { api } from './api';

const actions = {
  REALIZADA: Check,
  PENDENTE: Clock3,
  NAO_REALIZADA: X,
  CANCELADA: Ban,
};
type Change = { appointment: Appointment; status: Status };
const StatusContext = createContext<{
  busy: boolean;
  choose: (change: Change) => void;
} | null>(null);

export function QuickStatus({
  appointment,
  disabled = false,
}: {
  appointment: Appointment;
  disabled?: boolean;
}) {
  const context = useContext(StatusContext);
  if (!context) return null;
  return (
    <fieldset
      aria-label={'Situação de ' + appointment.client}
      className="quick-status"
    >
      {(Object.keys(actions) as Status[]).map((status) => {
        const Icon = actions[status];
        const label = STATUS_LABEL[status];
        return (
          <button
            type="button"
            key={status}
            disabled={disabled || context.busy || appointment.status === status}
            title={label}
            aria-label={label}
            aria-pressed={appointment.status === status}
            onClick={() => context.choose({ appointment, status })}
          >
            <Icon size={14} />
          </button>
        );
      })}
    </fieldset>
  );
}

export function QuickStatusProvider({
  children,
  onSaved,
  onStale,
  onMessage,
}: {
  children: ReactNode;
  onSaved: (item: Appointment) => void;
  onStale: () => void;
  onMessage: (text: string) => void;
}) {
  const [change, setChange] = useState<Change | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);

  async function save({ appointment, status }: Change, justification = '') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const item = await api<Appointment>(
        `/api/appointments/${appointment.id}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status,
            reason: justification.trim(),
            version: appointment.version,
          }),
        },
      );
      setChange(null);
      onSaved(item);
      onMessage('Situação atualizada para ' + STATUS_LABEL[status] + '.');
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : 'Não foi possível atualizar a situação.';
      if (
        cause instanceof Error &&
        'data' in cause &&
        (cause.data as { code?: string })?.code === 'STALE_VERSION'
      ) {
        setChange(null);
        onStale();
        onMessage(message);
      } else if (change) setError(message);
      else onMessage(message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function choose(next: Change) {
    if (lock.current) return;
    if (next.status === 'CANCELADA' || next.status === 'NAO_REALIZADA') {
      setError('');
      setReason('');
      setChange(next);
    } else void save(next);
  }
  return (
    <StatusContext.Provider value={{ choose, busy }}>
      {children}
      <Dialog
        open={!!change}
        onOpenChange={(open) => {
          if (!open && !busy) setChange(null);
        }}
      >
        {change && (
          <DialogContent className="master-dialog status-reason-dialog">
            <DialogTitle>
              Marcar como {STATUS_LABEL[change.status].toLowerCase()}
            </DialogTitle>
            <DialogDescription>
              {change.appointment.client} · O motivo ficará no histórico do
              compromisso.
            </DialogDescription>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (reason.trim()) void save(change, reason);
              }}
            >
              <label>
                Motivo
                <textarea
                  required
                  maxLength={2000}
                  rows={3}
                  value={reason}
                  disabled={busy}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              {error && (
                <p className="alert error" role="alert">
                  {error}
                </p>
              )}
              <div className="studio-report-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => setChange(null)}
                >
                  Voltar
                </button>
                <button className="primary" disabled={busy || !reason.trim()}>
                  {busy ? 'Salvando…' : 'Confirmar situação'}
                </button>
              </div>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </StatusContext.Provider>
  );
}
