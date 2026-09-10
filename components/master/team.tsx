'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  AREAS,
  AREA_LABEL,
  ACCOUNT_STATUSES,
  ACCOUNT_LABEL,
  type Profile,
  initials,
  dayLabel,
} from '@/lib/domain';
import { Picker, api } from './shared';
import { Confirm } from './confirm';
export function ProfileDetails({ person: p }: { person: Profile }) {
  return (
    <dl className="profile-details">
      <dt>Telefone</dt>
      <dd>{p.phone || 'Não informado'}</dd>
      <dt>E-mail</dt>
      <dd>{p.email}</dd>
      <dt>Cargo</dt>
      <dd>{p.role}</dd>
      <dt>Área comercial</dt>
      <dd>
        {p.commercial_area
          ? AREA_LABEL[p.commercial_area]
          : p.role === 'ADMIN'
            ? 'Todas as áreas'
            : 'Aguardando definição'}
      </dd>
      <dt>Status</dt>
      <dd>{ACCOUNT_LABEL[p.status]}</dd>
      <dt>Criado em</dt>
      <dd>
        {p.created_at
          ? dayLabel(p.created_at, {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            })
          : '—'}
      </dd>
      <dt>Último acesso</dt>
      <dd>
        {p.last_login_at
          ? dayLabel(p.last_login_at, {
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })
          : 'Ainda não acessou'}
      </dd>
    </dl>
  );
}
export function PersonalProfile({ user }: { user: Profile }) {
  return (
    <section className="panel member-card">
      <h2>{user.name}</h2>
      <ProfileDetails person={user} />
      <p className="field-help">
        Para atualizar seus dados ou acesso, procure a administração.
      </p>
    </section>
  );
}
export function Team({
  team,
  currentUser,
  onSaved,
}: {
  team: Profile[];
  currentUser: Profile;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState<Profile | null>(null);
  return (
    <>
      <div className="team-toolbar">
        <span className="muted">
          {team.filter((p) => p.active).length} pessoas ativas na equipe
        </span>
        <Link className="primary" href="/convites">
          Convidar pessoa
        </Link>
      </div>
      <div className="team-grid">
        {team.map((p) => (
          <section
            className={`panel member-card ${!p.active ? 'inactive-member' : ''}`}
            key={p.id}
          >
            <div className="member-card-top">
              <span className="avatar member-avatar">{initials(p.name)}</span>
              <span className="member-state">{ACCOUNT_LABEL[p.status]}</span>
            </div>
            <h2>
              {p.name}
              {p.id === currentUser.id && <span>Você</span>}
            </h2>
            <ProfileDetails person={p} />
            <button className="secondary" onClick={() => setEditing(p)}>
              Gerenciar acesso
            </button>
          </section>
        ))}
      </div>
      {editing && (
        <MemberEditor
          member={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            if (editing.id === currentUser.id) {
              window.location.assign('/');
              return;
            }
            setEditing(null);
            onSaved();
          }}
        />
      )}
    </>
  );
}
function MemberEditor({
  member,
  onClose,
  onSaved,
}: {
  member: Profile;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(member.name);
  const [phone, setPhone] = useState(member.phone);
  const [email, setEmail] = useState(member.email);
  const [role, setRole] = useState(member.role);
  const [area, setArea] = useState(member.commercial_area || '');
  const [status, setStatus] = useState(member.status);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'save' | 'revoke' | null>(null);
  const [history, setHistory] = useState<
    {
      id: string;
      changes: Record<string, unknown>;
      created_at: string;
      actor_name: string;
    }[]
  >([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  useEffect(() => {
    api<typeof history>(`/api/team/${member.id}/history`)
      .then(setHistory)
      .catch((e) => setError(e.message))
      .finally(() => setHistoryLoading(false));
  }, [member.id]);
  async function save() {
    setBusy(true);
    setError('');
    try {
      if (confirm === 'revoke')
        await api(`/api/team/${member.id}/revoke-sessions`, {
          method: 'POST',
          body: '{}',
        });
      else
        await api('/api/team/' + member.id, {
          method: 'PUT',
          body: JSON.stringify({
            name,
            phone,
            email,
            role,
            commercial_area: role === 'ADMIN' ? null : area,
            status,
            confirmed: true,
          }),
        });
      onSaved();
    } catch (e) {
      setConfirm(null);
      setError(e instanceof Error ? e.message : 'Não foi possível salvar.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Dialog
        open
        onOpenChange={(v) => {
          if (!v && !busy) onClose();
        }}
      >
        <DialogContent className="master-dialog member-dialog">
          <DialogTitle>Gerenciar pessoa</DialogTitle>
          <DialogDescription>
            Mudanças de e-mail, cargo, área ou status encerram as sessões
            anteriores.
          </DialogDescription>
          <form
            className="login-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (role === 'VENDEDOR' && !area) {
                setError('Escolha a área comercial.');
                return;
              }
              setConfirm('save');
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
                  { value: 'VENDEDOR', label: 'VENDEDOR' },
                  { value: 'ADMIN', label: 'ADMIN' },
                ]}
              />
            </div>
            {role === 'VENDEDOR' && (
              <div className="form-label">
                Área comercial
                <Picker
                  label="Área comercial"
                  value={area}
                  onChange={setArea}
                  options={[
                    { value: '', label: 'Selecione a área' },
                    ...AREAS.map((a) => ({ value: a, label: AREA_LABEL[a] })),
                  ]}
                />
                <p className="field-help">
                  Os registros anteriores serão preservados. A pessoa passará a
                  ver apenas seus compromissos da área selecionada.
                </p>
              </div>
            )}
            <div className="form-label">
              Status
              <Picker
                label="Status da conta"
                value={status}
                onChange={(v) => setStatus(v as Profile['status'])}
                options={ACCOUNT_STATUSES.map((s) => ({
                  value: s,
                  label: ACCOUNT_LABEL[s],
                }))}
              />
            </div>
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
                Salvar pessoa
              </button>
            </div>
          </form>
          <button
            className="secondary"
            disabled={busy}
            onClick={() => setConfirm('revoke')}
          >
            Revogar sessões
          </button>
          <details className="access-history">
            <summary>Histórico de acesso e permissões</summary>
            {historyLoading ? (
              <p>Carregando…</p>
            ) : history.length === 0 ? (
              <p>Nenhuma alteração registrada.</p>
            ) : (
              history.map((h) => (
                <article key={h.id}>
                  <strong>{h.actor_name}</strong> · {dayLabel(h.created_at)}
                  <ul>
                    {Object.entries(h.changes).map(([k, v]) => (
                      <li key={k}>
                        {auditLabel(k)}: {auditValue(v)}
                      </li>
                    ))}
                  </ul>
                </article>
              ))
            )}
          </details>
        </DialogContent>
      </Dialog>
      {confirm && (
        <Confirm
          title={
            confirm === 'revoke'
              ? 'Revogar sessões?'
              : 'Confirmar mudança de acesso?'
          }
          description={`A ação para ${name} será registrada no histórico. ${confirm === 'revoke' ? 'A pessoa precisará entrar novamente.' : 'Revise cargo, área e status antes de confirmar.'}`}
          label={confirm === 'revoke' ? 'Revogar sessões' : 'Salvar alterações'}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void save()}
          busy={busy}
        />
      )}
    </>
  );
}
function auditLabel(key: string) {
  return (
    (
      {
        name: 'Nome',
        phone: 'Telefone',
        email: 'E-mail',
        role: 'Cargo',
        commercial_area: 'Área',
        status: 'Status',
        invitation: 'Convite',
        account: 'Conta',
        sessions: 'Sessões',
        active: 'Ativo',
        password: 'Senha',
      } as Record<string, string>
    )[key] || key
  );
}
function auditValue(value: unknown): string {
  if (
    value &&
    typeof value === 'object' &&
    'before' in value &&
    'after' in value
  )
    return `${auditValue(value.before)} → ${auditValue(value.after)}`;
  if (value === null) return '—';
  if (typeof value === 'object') return 'Alteração registrada';
  return typeof value === 'string'
    ? value
    : typeof value === 'boolean' ||
        typeof value === 'number' ||
        typeof value === 'bigint'
      ? value.toString()
      : '—';
}
