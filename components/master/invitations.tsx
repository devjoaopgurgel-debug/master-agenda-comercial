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
  const [inviteScope,setInviteScope]=useState<'all'|'pending'|'closed'>('all');
  const visibleRows=rows.filter(i=>inviteScope==='all'||(inviteScope==='pending'?!['ACEITO','CANCELADO'].includes(i.state):['ACEITO','CANCELADO'].includes(i.state)));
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
      <section className="panel v4-directory">
        <header className="hub-panel-heading"><div><h2>Convites de acesso</h2><p>Crie e acompanhe convites para a equipe.</p></div><button className="primary" type="button" onClick={()=>setCreate(true)}>Criar convite</button></header>
        <div className="v4-directory-tools"><div className="v4-view-switch" aria-label="Situação dos convites">
          <button type="button" aria-pressed={inviteScope==='all'} onClick={()=>setInviteScope('all')}>Todos</button>
          <button type="button" aria-pressed={inviteScope==='pending'} onClick={()=>setInviteScope('pending')}>Pendentes e expirados</button>
          <button type="button" aria-pressed={inviteScope==='closed'} onClick={()=>setInviteScope('closed')}>Encerrados</button>
        </div><span>{visibleRows.length} registros</span></div>
        {error&&<p className="alert error" role="alert">{error} <button onClick={()=>void load()}>Tentar novamente</button></p>}
        {loading?<p className="v4-directory-loading">Carregando convites…</p>:<div className="v4-directory-list">
          {visibleRows.map(i=><article className="v4-directory-row v4-invite-row" key={i.id}>
            <span className="hub-event-icon">{i.name.slice(0,1).toUpperCase()}</span>
            <div className="v4-person-info"><strong>{i.name}</strong><span>{i.email}</span></div>
            <div className="v4-person-area"><strong>{i.role==='ADMIN'?'Administrador':'Vendedor'}</strong><span>{i.role==='ADMIN'?'Todas as áreas':(i.commercial_areas?.length?i.commercial_areas:i.commercial_area?[i.commercial_area]:[]).map(area=>AREA_LABEL[area]).join(' · ')}</span></div>
            <span className="v4-status-pill" data-active={i.state==='ACEITO'}>{i.state}</span>
            {i.state!=='ACEITO'&&<div className="v4-row-actions"><button className="secondary" type="button" onClick={()=>setAction({id:i.id,type:'resend'})}>Novo link</button>{i.state!=='CANCELADO'&&<button className="text-button" type="button" onClick={()=>setAction({id:i.id,type:'cancel'})}>Cancelar</button>}</div>}
            <details className="v4-person-details"><summary>Detalhes do convite</summary><dl className="profile-details"><dt>Telefone</dt><dd>{i.phone}</dd><dt>Criado por</dt><dd>{i.creator_name} · {dayLabel(i.created_at)}</dd><dt>Última emissão</dt><dd>{dayLabel(i.sent_at)}</dd><dt>Expira em</dt><dd>{dayLabel(i.expires_at,{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'})}</dd></dl></details>
          </article>)}
          {!visibleRows.length&&<div className="hub-empty"><h3>Nenhum convite neste grupo</h3><p>Escolha outro filtro ou crie um convite de acesso.</p></div>}
        </div>}
      </section>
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
