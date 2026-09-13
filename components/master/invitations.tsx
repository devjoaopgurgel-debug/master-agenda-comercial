'use client';
import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import {
  AREAS,
  AREA_LABEL,
  dayLabel,
  type Invitation,
  type Area,
  type Profile,
} from '@/lib/domain';
import { api, Picker } from './shared';
import { Confirm } from './confirm';
export function Invitations() {
  const [rows, setRows] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [create, setCreate] = useState(false);
  const [issued, setIssued] = useState<{ url: string; message: string } | null>(
    null,
  );
  const [copy, setCopy] = useState('');
  const [action, setAction] = useState<{
    id: string;
    type: 'resend' | 'cancel';
  } | null>(null);
  const [busy, setBusy] = useState(false);
  async function load() {
    setLoading(true);
    setError('');
    try {
      setRows(await api('/api/invitations'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível carregar.');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    queueMicrotask(() => void load());
  }, []);
  return (
    <>
      <div className="team-toolbar">
        <p className="muted">
          Somente pessoas convidadas podem ativar uma conta.
        </p>
        <button className="primary" onClick={() => setCreate(true)}>
          Criar convite
        </button>
      </div>
      {error && (
        <p className="alert error" role="alert">
          {error} <button onClick={() => void load()}>Tentar novamente</button>
        </p>
      )}
      {loading ? (
        <output>Carregando convites…</output>
      ) : rows.length === 0 ? (
        <section className="panel empty-state">
          <h2>Nenhum convite criado</h2>
          <p>Convide uma pessoa e defina seu acesso à Master.</p>
        </section>
      ) : (
        <div className="team-grid">
          {rows.map((i) => (
            <section className="panel member-card" key={i.id}>
              <span className="state-pill">{i.state}</span>
              <h2>{i.name}</h2>
              <p className="member-email">{i.email}</p>
              <p>{i.phone}</p>
              <p>
                {i.role === 'ADMIN'
                  ? 'Administração'
                  : `Comercial • ${(i.commercial_areas?.length ? i.commercial_areas : i.commercial_area ? [i.commercial_area] : []).map((area) => AREA_LABEL[area]).join(', ')}`}
              </p>
              <p className="field-help">
                Criado por {i.creator_name} em {dayLabel(i.created_at)}
                <br />
                Última emissão: {dayLabel(i.sent_at)}
                <br />
                Expira:{' '}
                {dayLabel(i.expires_at, {
                  day: '2-digit',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </p>
              {i.state !== 'ACEITO' && (
                <div className="invite-actions">
                  <button
                    className="secondary"
                    onClick={() => setAction({ id: i.id, type: 'resend' })}
                  >
                    Reenviar convite
                  </button>
                  {i.state !== 'CANCELADO' && (
                    <button
                      className="text-button"
                      onClick={() => setAction({ id: i.id, type: 'cancel' })}
                    >
                      Cancelar convite
                    </button>
                  )}
                </div>
              )}
            </section>
          ))}
        </div>
      )}
      {create && (
        <InvitationForm
          onClose={() => setCreate(false)}
          onCreated={(v) => {
            setCreate(false);
            setIssued(v);
            setCopy('');
            void load();
          }}
        />
      )}
      {issued && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) setIssued(null);
          }}
        >
          <DialogContent className="master-dialog member-dialog">
            <DialogTitle>Convite pronto para enviar</DialogTitle>
            <DialogDescription>{issued.message}</DialogDescription>
            <label>
              Link privado
              <input
                readOnly
                value={issued.url}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <button
              className="primary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(issued.url);
                  setCopy('Link copiado.');
                } catch {
                  setCopy('Selecione o link acima e copie manualmente.');
                }
              }}
            >
              Copiar link
            </button>
            <output>{copy}</output>
            <p className="field-help">
              Este link é exibido somente agora. Para obter outro, use Reenviar
              convite; o anterior será invalidado.
            </p>
            <button className="secondary" onClick={() => setIssued(null)}>
              Concluir
            </button>
          </DialogContent>
        </Dialog>
      )}
      {action && (
        <Confirm
          title={
            action.type === 'cancel'
              ? 'Cancelar convite?'
              : 'Gerar novo convite?'
          }
          description="O link anterior deixará de funcionar. A ação ficará registrada no histórico."
          label={
            action.type === 'cancel' ? 'Cancelar convite' : 'Gerar novo link'
          }
          busy={busy}
          onCancel={() => setAction(null)}
          onConfirm={async () => {
            setBusy(true);
            try {
              const value = await api<{ url?: string; message: string }>(
                `/api/invitations/${action.id}/${action.type}`,
                { method: 'POST', body: '{}' },
              );
              if (value.url) {
                setIssued({ url: value.url, message: value.message });
                setCopy('');
              }
              setAction(null);
              await load();
            } catch (e) {
              setError(
                e instanceof Error ? e.message : 'Não foi possível concluir.',
              );
              setAction(null);
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </>
  );
}
function InvitationForm({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (v: { url: string; message: string }) => void;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Profile['role']>('VENDEDOR');
  const [areas, setAreas] = useState<Area[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) onClose();
      }}
    >
      <DialogContent className="master-dialog member-dialog">
        <DialogTitle>Criar convite</DialogTitle>
        <DialogDescription>
          Defina os dados e o acesso antes de enviar.
        </DialogDescription>
        <form
          className="login-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (role === 'VENDEDOR' && !areas.length) {
              setError('Escolha ao menos uma área comercial.');
              return;
            }
            setBusy(true);
            setError('');
            try {
              onCreated(
                await api('/api/invitations', {
                  method: 'POST',
                  body: JSON.stringify({
                    name,
                    phone,
                    email,
                    role,
                    commercial_areas: role === 'VENDEDOR' ? areas : [],
                  }),
                }),
              );
            } catch (e) {
              setError(
                e instanceof Error ? e.message : 'Não foi possível criar.',
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Nome completo
            <input
              required
              minLength={2}
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Telefone
            <input
              type="tel"
              required
              minLength={8}
              maxLength={40}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </label>
          <label>
            E-mail
            <input
              required
              type="email"
              maxLength={250}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <div className="form-label">
            Cargo
            <Picker
              label="Cargo"
              value={role}
              onChange={(v) => setRole(v as Profile['role'])}
              options={[
                { value: 'ADMIN', label: 'ADMIN' },
                { value: 'VENDEDOR', label: 'VENDEDOR' },
              ]}
            />
          </div>
          {role === 'VENDEDOR' && (
            <div className="form-label">
              Áreas comerciais *
              <fieldset
                className="area-checklist"
                aria-label="Áreas comerciais do convite"
              >
                {AREAS.map((area) => (
                  <label
                    className="check-label"
                    htmlFor={`invite-area-${area}`}
                    key={area}
                  >
                    <Checkbox
                      id={`invite-area-${area}`}
                      checked={areas.includes(area)}
                      onCheckedChange={(checked) =>
                        setAreas((current) =>
                          checked
                            ? [...new Set([...current, area])]
                            : current.filter((item) => item !== area),
                        )
                      }
                    />
                    {AREA_LABEL[area]}
                  </label>
                ))}
              </fieldset>
            </div>
          )}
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
              onClick={onClose}
            >
              Voltar
            </button>
            <button className="primary" disabled={busy}>
              {busy ? 'Criando…' : 'Criar convite'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
