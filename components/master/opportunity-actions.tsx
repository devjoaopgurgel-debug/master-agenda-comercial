'use client';
import { useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  OPPORTUNITY_STAGES,
  OPPORTUNITY_STAGE_LABEL,
  type Appointment,
  type OpportunityStage,
  type Profile,
} from '@/lib/domain';
import { api } from './shared';

export function canManageOpportunity(user: Profile, opportunity: Appointment) {
  return (
    user.role === 'ADMIN' ||
    (opportunity.owner_id === user.id &&
      opportunity.opportunity_stage !== 'GANHO' &&
      opportunity.opportunity_stage !== 'PERDA')
  );
}

export async function updateOpportunityStage(
  opportunity: Appointment,
  stage: OpportunityStage,
  value: number | null,
  reason: string,
) {
  return api<Appointment>('/api/opportunities/' + opportunity.id + '/stage', {
    method: 'PATCH',
    body: JSON.stringify({
      stage,
      value,
      reason,
      version: opportunity.version,
    }),
  });
}

export function OpportunityDeleteDialog({
  appointment: deleteChoice,
  onClose,
  onSaved,
}: {
  appointment: Appointment;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && !deleting && onClose()}>
      <DialogContent className="master-dialog reason-dialog">
        <DialogTitle>Excluir oportunidade do Funil?</DialogTitle>
        <DialogDescription>
          {deleteChoice.client} · {deleteChoice.category}. O registro sairá do
          Funil, mas o histórico será preservado. Compromissos vinculados
          continuam na Agenda, apenas sem o vínculo comercial.
          {deleteChoice.record_kind === 'APPOINTMENT' &&
            ' Este registro antigo continuará aparecendo na Agenda.'}
        </DialogDescription>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (
              deleteChoice.opportunity_stage === 'GANHO' &&
              deleteReason.trim().length < 3
            ) {
              setDeleteError(
                'Informe uma justificativa para excluir uma venda ganha.',
              );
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
              onSaved();
            } catch (error) {
              setDeleteError(
                error instanceof Error
                  ? error.message
                  : 'Não foi possível excluir.',
              );
            } finally {
              setDeleting(false);
            }
          }}
        >
          <label>
            Justificativa{' '}
            {deleteChoice.opportunity_stage === 'GANHO' ? '*' : '(opcional)'}
            <textarea
              value={deleteReason}
              onChange={(event) => setDeleteReason(event.target.value)}
              required={deleteChoice.opportunity_stage === 'GANHO'}
              minLength={
                deleteChoice.opportunity_stage === 'GANHO' ? 3 : undefined
              }
              maxLength={2000}
              rows={3}
              placeholder="Motivo da exclusão"
            />
          </label>
          {deleteError && (
            <p className="alert error" role="alert">
              {deleteError}
            </p>
          )}
          <div className="editor-actions">
            <button
              className="secondary"
              type="button"
              disabled={deleting}
              onClick={() => onClose()}
            >
              Cancelar
            </button>
            <button
              className="danger-button"
              disabled={
                deleting ||
                (deleteChoice.opportunity_stage === 'GANHO' &&
                  deleteReason.trim().length < 3)
              }
            >
              {deleting ? 'Excluindo…' : 'Confirmar exclusão'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function OpportunityStageDialog({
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
              await updateOpportunityStage(
                appointment,
                stage,
                value === '' ? null : Number(value),
                reason,
              );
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

export function OpportunityStagePicker({
  appointment,
  onClose,
  onSelect,
}: {
  appointment: Appointment;
  onClose: () => void;
  onSelect: (stage: OpportunityStage) => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="master-dialog opportunity-stage-dialog">
        <DialogTitle>Alterar etapa</DialogTitle>
        <DialogDescription>{appointment.client}</DialogDescription>
        <div className="studio-stage-options">
          {OPPORTUNITY_STAGES.map((stage) => (
            <button
              key={stage}
              type="button"
              className="secondary"
              disabled={stage === appointment.opportunity_stage}
              onClick={() => onSelect(stage)}
            >
              {OPPORTUNITY_STAGE_LABEL[stage]}
              {stage === appointment.opportunity_stage && (
                <small>Etapa atual</small>
              )}
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
