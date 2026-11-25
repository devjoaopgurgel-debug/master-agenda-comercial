'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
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
  ACCOUNT_STATUSES,
  ACCOUNT_LABEL,
  profileAreas,
  type Area,
  type Profile,
  dayLabel,
} from '@/lib/domain';
import { Picker, api } from './shared';
import { Confirm } from './confirm';
import { ProfileAvatar } from './profile-photo';

export function ProfileDetails({ person: p }: { person: Profile }) {
  const areas = profileAreas(p);
  return (
    <dl className="profile-details">
      <dt>Telefone</dt>
      <dd>{p.phone || 'Não informado'}</dd>
      <dt>E-mail</dt>
      <dd>{p.email}</dd>
      <dt>Cargo</dt>
      <dd>{p.role}</dd>
      <dt>Áreas comerciais</dt>
      <dd>
        {areas.length
          ? areas.map((area) => AREA_LABEL[area]).join(', ')
          : p.role === 'ADMIN'
            ? 'Gestão de todas as áreas'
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

export function PersonalProfile({
  user,
  onManagePhoto,
}: {
  user: Profile;
  onManagePhoto: () => void;
}) {
  return (
    <section className="panel member-card v4-profile-card">
      <div className="personal-profile-heading">
        <ProfileAvatar person={user} className="member-avatar" />
        <span>
          <h2>{user.name}</h2>
          <button className="secondary" onClick={onManagePhoto}>
            {user.avatar_updated_at ? 'Trocar foto' : 'Adicionar foto'}
          </button>
        </span>
      </div>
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
  const activeCount = team.filter((person) => person.active).length;
  const [teamSearch,setTeamSearch]=useState('');
  const [teamScope,setTeamScope]=useState<'all'|'active'|'inactive'>('all');
  const visibleTeam=team.filter(person=>(teamScope==='all'||person.active===(teamScope==='active'))&&
    (person.name+' '+person.email).toLocaleLowerCase('pt-BR').includes(teamSearch.trim().toLocaleLowerCase('pt-BR')));
  return (
    <>
      <section className="panel v4-directory">
        <header className="hub-panel-heading"><div><h2>Pessoas da equipe</h2><p>{activeCount} ativas · {team.length} cadastradas</p></div><Link className="primary" href="/convites">Convidar pessoa</Link></header>
        <div className="v4-directory-tools"><div className="v4-view-switch" aria-label="Situação das pessoas">
          <button type="button" aria-pressed={teamScope==='all'} onClick={()=>setTeamScope('all')}>Todas</button>
          <button type="button" aria-pressed={teamScope==='active'} onClick={()=>setTeamScope('active')}>Ativas</button>
          <button type="button" aria-pressed={teamScope==='inactive'} onClick={()=>setTeamScope('inactive')}>Inativas</button>
        </div><input type="search" aria-label="Pesquisar equipe" placeholder="Buscar por nome ou e-mail" value={teamSearch} onChange={event=>setTeamSearch(event.target.value)}/></div>
        <div className="v4-directory-list">{visibleTeam.map(person=><article className="v4-directory-row" key={person.id}>
          <ProfileAvatar person={person} className="member-avatar"/>
          <div className="v4-person-info"><strong>{person.name} {person.id===currentUser.id&&<small>(Você)</small>}</strong><span>{person.email}</span></div>
          <div className="v4-person-area"><strong>{person.role==='ADMIN'?'Administrador':'Vendedor'}</strong><span>{profileAreas(person).map(area=>AREA_LABEL[area]).join(' · ')||(person.role==='ADMIN'?'Todas as áreas':'Aguardando definição')}</span></div>
          <span className="v4-status-pill" data-active={person.active}>{ACCOUNT_LABEL[person.status]}</span>
          <button className="secondary" type="button" onClick={()=>setEditing(person)}>Gerenciar</button>
          <details className="v4-person-details"><summary>Dados e histórico de acesso</summary><ProfileDetails person={person}/></details>
        </article>)}
        {!visibleTeam.length&&<div className="hub-empty"><h3>Nenhuma pessoa encontrada</h3><p>Altere a busca ou o filtro de situação.</p></div>}
        </div>
      </section>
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

type ArchivePreview = {
  member: Profile;
  opportunities: {
    id: string;
    client: string;
    category: string;
    opportunity_stage: string;
    eligible_sellers: { id: string; name: string }[];
  }[];
};

function AreaChecklist({
  value,
  onChange,
}: {
  value: Area[];
  onChange: (areas: Area[]) => void;
}) {
  return (
    <fieldset className="area-checklist" aria-label="Áreas comerciais">
      {AREAS.map((area) => (
        <label
          key={area}
          className="check-label"
          htmlFor={`member-area-${area}`}
        >
          <Checkbox
            id={`member-area-${area}`}
            checked={value.includes(area)}
            onCheckedChange={(checked) =>
              onChange(
                checked
                  ? [...new Set([...value, area])]
                  : value.filter((current) => current !== area),
              )
            }
          />
          {AREA_LABEL[area]}
        </label>
      ))}
    </fieldset>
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
  const [areas, setAreas] = useState<Area[]>(profileAreas(member));
  const [status, setStatus] = useState(member.status);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'save' | 'revoke' | 'archive' | null>(
    null,
  );
  const [archive, setArchive] = useState<ArchivePreview | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [reassignments, setReassignments] = useState<Record<string, string>>(
    {},
  );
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
      .catch((cause) => setError(cause.message))
      .finally(() => setHistoryLoading(false));
  }, [member.id]);

  async function perform() {
    setBusy(true);
    setError('');
    try {
      if (confirm === 'revoke')
        await api(`/api/team/${member.id}/revoke-sessions`, {
          method: 'POST',
          body: '{}',
        });
      else if (confirm === 'archive')
        await api(`/api/team/${member.id}`, {
          method: 'DELETE',
          body: JSON.stringify({
            reason: archiveReason,
            confirmed: true,
            reassignments: Object.entries(reassignments).map(
              ([opportunity_id, seller_id]) => ({ opportunity_id, seller_id }),
            ),
          }),
        });
      else
        await api(`/api/team/${member.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name,
            phone,
            email,
            role,
            commercial_areas: role === 'ADMIN' ? [] : areas,
            status,
            confirmed: true,
          }),
        });
      onSaved();
    } catch (cause) {
      setConfirm(null);
      setError(
        cause instanceof Error ? cause.message : 'Não foi possível concluir.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function openArchive() {
    setBusy(true);
    setError('');
    try {
      setArchive(
        await api<ArchivePreview>(`/api/team/${member.id}/archive-preview`),
      );
      setReassignments({});
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível preparar a exclusão.',
      );
    } finally {
      setBusy(false);
    }
  }

  const missingReassignment =
    archive?.opportunities.some(
      (opportunity) => !reassignments[opportunity.id],
    ) ?? false;
  const noEligibleSeller =
    archive?.opportunities.some(
      (opportunity) => opportunity.eligible_sellers.length === 0,
    ) ?? false;
  const statusOptions = ACCOUNT_STATUSES.filter(
    (accountStatus) =>
      accountStatus !== 'ARQUIVADO' || member.status === 'ARQUIVADO',
  );

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
        <DialogContent className="master-dialog member-dialog">
          <DialogTitle>
            {archive ? 'Excluir usuário' : 'Gerenciar pessoa'}
          </DialogTitle>
          <DialogDescription>
            {archive
              ? 'A conta será arquivada, as sessões serão encerradas e o histórico será preservado.'
              : 'Mudanças de e-mail, cargo, áreas ou status encerram as sessões anteriores.'}
          </DialogDescription>
          {archive ? (
            <form
              className="login-form archive-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (archiveReason.trim().length < 3) {
                  setError('Informe o motivo da exclusão.');
                  return;
                }
                if (missingReassignment) {
                  setError(
                    'Reatribua todas as oportunidades abertas antes de continuar.',
                  );
                  return;
                }
                setConfirm('archive');
              }}
            >
              {archive.opportunities.length > 0 && (
                <section className="archive-opportunities">
                  <strong>
                    Este vendedor possui {archive.opportunities.length}{' '}
                    {archive.opportunities.length === 1
                      ? 'oportunidade aberta'
                      : 'oportunidades abertas'}
                    .
                  </strong>
                  <p>
                    Escolha um responsável compatível para cada oportunidade.
                  </p>
                  {archive.opportunities.map((opportunity) => (
                    <div
                      key={opportunity.id}
                      className="archive-opportunity-row"
                    >
                      <span>
                        <b>{opportunity.client}</b>
                        <small>{opportunity.category}</small>
                      </span>
                      {opportunity.eligible_sellers.length ? (
                        <Picker
                          label={`Novo responsável por ${opportunity.client}`}
                          value={reassignments[opportunity.id] || ''}
                          onChange={(sellerId) =>
                            setReassignments((current) => ({
                              ...current,
                              [opportunity.id]: sellerId,
                            }))
                          }
                          options={[
                            { value: '', label: 'Selecione o vendedor' },
                            ...opportunity.eligible_sellers.map((seller) => ({
                              value: seller.id,
                              label: seller.name,
                            })),
                          ]}
                        />
                      ) : (
                        <span className="alert error">
                          Nenhum vendedor ativo possui esta área.
                        </span>
                      )}
                    </div>
                  ))}
                </section>
              )}
              <label>
                Motivo da exclusão *
                <textarea
                  required
                  minLength={3}
                  maxLength={1000}
                  rows={3}
                  value={archiveReason}
                  onChange={(event) => setArchiveReason(event.target.value)}
                  placeholder="Informe por que esta conta será arquivada."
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
                  onClick={() => {
                    setArchive(null);
                    setError('');
                  }}
                  disabled={busy}
                >
                  Voltar
                </button>
                <button
                  className="danger-button"
                  disabled={
                    busy ||
                    noEligibleSeller ||
                    missingReassignment ||
                    archiveReason.trim().length < 3
                  }
                >
                  Excluir usuário
                </button>
              </div>
            </form>
          ) : (
            <>
              <form
                className="login-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (role === 'VENDEDOR' && !areas.length) {
                    setError('Escolha ao menos uma área comercial.');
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
                    onChange={(event) => setName(event.target.value)}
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
                    onChange={(event) => setPhone(event.target.value)}
                  />
                </label>
                <label>
                  E-mail
                  <input
                    required
                    type="email"
                    maxLength={250}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </label>
                <div className="form-label">
                  Cargo
                  <Picker
                    label="Cargo"
                    value={role}
                    onChange={(value) => setRole(value as Profile['role'])}
                    options={[
                      { value: 'VENDEDOR', label: 'VENDEDOR' },
                      { value: 'ADMIN', label: 'ADMIN' },
                    ]}
                  />
                </div>
                {role === 'VENDEDOR' && (
                  <div className="form-label">
                    Áreas comerciais *
                    <AreaChecklist value={areas} onChange={setAreas} />
                    <p className="field-help">
                      A pessoa poderá trabalhar somente nas áreas selecionadas.
                    </p>
                  </div>
                )}
                <div className="form-label">
                  Status
                  <Picker
                    label="Status da conta"
                    value={status}
                    onChange={(value) => setStatus(value as Profile['status'])}
                    options={statusOptions.map((accountStatus) => ({
                      value: accountStatus,
                      label: ACCOUNT_LABEL[accountStatus],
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
              <div className="member-security-actions">
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() => setConfirm('revoke')}
                >
                  Revogar sessões
                </button>
                {member.status !== 'ARQUIVADO' && (
                  <button
                    className="text-button danger-text"
                    disabled={busy}
                    onClick={() => void openArchive()}
                  >
                    Excluir usuário
                  </button>
                )}
              </div>
              <details className="access-history">
                <summary>Histórico de acesso e permissões</summary>
                {historyLoading ? (
                  <p>Carregando…</p>
                ) : history.length === 0 ? (
                  <p>Nenhuma alteração registrada.</p>
                ) : (
                  history.map((item) => (
                    <article key={item.id}>
                      <strong>{item.actor_name}</strong> ·{' '}
                      {dayLabel(item.created_at)}
                      <ul>
                        {Object.entries(item.changes).map(([key, value]) => (
                          <li key={key}>
                            {auditLabel(key)}: {auditValue(value)}
                          </li>
                        ))}
                      </ul>
                    </article>
                  ))
                )}
              </details>
            </>
          )}
        </DialogContent>
      </Dialog>
      {confirm && (
        <Confirm
          title={
            confirm === 'revoke'
              ? 'Revogar sessões?'
              : confirm === 'archive'
                ? 'Confirmar exclusão do usuário?'
                : 'Confirmar mudança de acesso?'
          }
          description={
            confirm === 'archive'
              ? `A conta de ${name} será arquivada, sem apagar o histórico comercial.`
              : `A ação para ${name} será registrada no histórico. ${confirm === 'revoke' ? 'A pessoa precisará entrar novamente.' : 'Revise cargo, áreas e status antes de confirmar.'}`
          }
          label={
            confirm === 'revoke'
              ? 'Revogar sessões'
              : confirm === 'archive'
                ? 'Excluir usuário'
                : 'Salvar alterações'
          }
          onCancel={() => setConfirm(null)}
          onConfirm={() => void perform()}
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
        commercial_area: 'Área principal',
        commercial_areas: 'Áreas comerciais',
        status: 'Status',
        invitation: 'Convite',
        account: 'Conta',
        sessions: 'Sessões',
        active: 'Ativo',
        password: 'Senha',
        reason: 'Motivo',
        reassigned_opportunities: 'Oportunidades reatribuídas',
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
  if (Array.isArray(value))
    return value
      .map((item) => (typeof item === 'string' ? item : 'registro'))
      .join(', ');
  if (typeof value === 'object') return 'Alteração registrada';
  return typeof value === 'string' ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'bigint'
    ? value.toString()
    : '—';
}
