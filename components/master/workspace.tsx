'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  LayoutDashboard,
  CalendarDays,
  Funnel as FunnelIcon,
  Users,
  ChartNoAxesCombined,
  BadgeDollarSign,
  Target,
  Settings2,
  Plus,
  Search,
  Bell,
  LogOut,
  ChevronDown,
  ArrowUpRight,
  LoaderCircle,
  SlidersHorizontal,
  ShieldCheck,
  Trash2,
  Menu,
  Inbox,
} from 'lucide-react';
import {
  SidebarProvider,
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Brand } from './brand';
import { QuickStatusProvider } from './quick-status';
import { Picker, api } from './shared';
import { CommercialDashboard } from './commercial-dashboard';
import { Dashboard } from './dashboard';
import { CalendarView } from './calendar-view';
import { AppointmentEditor } from './appointment-editor';
import { OpportunityEditor } from './opportunity-editor';
import { Funnel } from './funnel';
import { TeamPerformance } from './team-performance';
import { AttentionCenter } from './attention-center';
import type { AttentionSummary } from '@/lib/server/attention';
import { SalesReport, SalesWorkspace } from './sales';
import { ReportAccess, ExportReport } from './report-center';
import { Invitations } from './invitations';
import { Team, PersonalProfile } from './team';
import { ProfileAvatar, ProfilePhotoDialog } from './profile-photo';
import {
  AREA_LABEL,
  addDays,
  landingFor,
  CATEGORIES,
  TYPES,
  STATUSES,
  STATUS_LABEL,
  dateKey,
  dayLabel,
  profileAreas,
  type Profile,
  type Appointment,
  type Notification,
} from '@/lib/domain';
const sections = [
  { id: 'painel', label: 'Visão geral', icon: LayoutDashboard },
  { id: 'agenda', label: 'Agenda', icon: CalendarDays },
  { id: 'acompanhamento', label: 'Metas e desempenho', icon: Target },
  { id: 'funil', label: 'Funil', icon: FunnelIcon },
  { id: 'vendas', label: 'Vendas', icon: BadgeDollarSign },
  {
    id: 'relatorio-vendas',
    label: 'Relatórios',
    icon: ChartNoAxesCombined,
  },
  { id: 'equipe', label: 'Equipe', icon: Users },
  { id: 'convites', label: 'Convites', icon: Users },
  { id: 'configuracoes', label: 'Configurações', icon: Settings2 },
  { id: 'meus-leads', label: 'Meus Leads', icon: Inbox },
  { id: 'central-leads', label: 'Central de Leads', icon: Inbox },
  { id: 'configuracoes-tecnicas', label: 'Configurações do Sistema', icon: Settings2 },
];
const mobileLabels: Partial<Record<string, string>> = {
  painel: 'Início',
  inicio: 'Início',
  agenda: 'Agenda',
  funil: 'Funil',
  vendas: 'Vendas',
};
export function Workspace({
  user,
  section, initialSalesView = 'records',
  technicalMenu = false, leadsMenu = false, children,
}: {
  user: Profile;
  section: string; initialSalesView?: 'records'|'results';
  technicalMenu?: boolean; leadsMenu?: boolean; children?: ReactNode;
}) {
  const isRestrictedSection = section === 'configuracoes-tecnicas' || section === 'central-leads' || section === 'meus-leads';
  const userAreas = profileAreas(user);
  const areaLabel = userAreas.map((area) => AREA_LABEL[area]).join(' · ');
  const allowedCategories =
    user.role === 'ADMIN'
      ? [...CATEGORIES]
      : userAreas.map((area) => AREA_LABEL[area]);
  const isHome = section === 'painel' || section === 'inicio';
  const [homeView, setHomeView] = useState<'day' | 'intelligence'>('day');
  const appointmentContext =
    section === 'agenda' || section === 'funil';
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [team, setTeam] = useState<Profile[]>([]);
  const [category, setCategory] = useState('');
  const [owner, setOwner] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [editor, setEditor] = useState<Appointment | 'new' | null>(null);
  const [createAsOpportunity, setCreateAsOpportunity] = useState(false);
  const [editOpportunity, setEditOpportunity] = useState(false);
  const [linkedOpportunity, setLinkedOpportunity] = useState<Appointment | null>(null);
  const [editDate, setEditDate] = useState(dateKey());
  const [arrivalNotice, setArrivalNotice] = useState(false);
  const [notificationFilter, setNotificationFilter] = useState<'all' | 'unread'>('all');
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [attention, setAttention] = useState<AttentionSummary | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [online, setOnline] = useState(true);
  const [revision, setRevision] = useState(0);
  const [deletedOpen, setDeletedOpen] = useState(false);
  const [deletedLoading, setDeletedLoading] = useState(false);
  const [deletedRows, setDeletedRows] = useState<
    (Appointment & { deleted_by_name: string })[]
  >([]);
  const [avatarUpdatedAt, setAvatarUpdatedAt] = useState(
    user.avatar_updated_at || null,
  );
  const [photoOpen, setPhotoOpen] = useState(false);
  const profileUser = { ...user, avatar_updated_at: avatarUpdatedAt };
  useEffect(() => {
    const timeout = setTimeout(() => setQuery(search), 250);
    return () => clearTimeout(timeout);
  }, [search]);
  const reload = useCallback(() => setRevision((r) => r + 1), []);
  const markNotificationRead = useCallback(async (id?: string) => {
    await api('/api/notifications/read', {
      method: 'POST',
      body: JSON.stringify(id ? { id } : {}),
    });
    setNotifications((rows) =>
      rows.map((row) =>
        !id || row.id === id
          ? { ...row, read_at: new Date().toISOString() }
          : row,
      ),
    );
  }, []);
  useEffect(() => {
    if (isRestrictedSection) return;
    let current = true;
    queueMicrotask(() => {
      if (current) {
        setLoading(true);
        setError('');
      }
    });
    const params = new URLSearchParams();
    if (section === 'agenda' && category) params.set('category', category);
    if (appointmentContext && owner) params.set('owner', owner);
    if (section === 'funil') params.set('opportunity', 'true');
    if (section !== 'funil' && appointmentContext) {
      if (type) params.set('type', type);
      if (status) params.set('status', status);
      if (from) params.set('from', from);
      if (to) params.set('to', addDays(to, 1));
    }
    if (appointmentContext && query) params.set('q', query);
    Promise.all([
      api<Appointment[]>(`/api/appointments?${params}`),
      user.role === 'ADMIN'
        ? api<Profile[]>('/api/team')
        : Promise.resolve([user]),
    ])
      .then(([a, t]) => {
        if (current) {
          setAppointments(a);
          setTeam(t);
        }
      })
      .catch((e) => {
        if (current) setError(e.message);
      })
      .finally(() => {
        if (current) {
          setLoading(false);
          setInitialized(true);
        }
      });
    return () => {
      current = false;
    };
  }, [
    isRestrictedSection,
    appointmentContext,
    isHome,
    category,
    owner,
    type,
    status,
    from,
    to,
    query,
    revision,
    section,
    user,
  ]);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  useEffect(() => {
    if (isRestrictedSection) return;
    let live = true;
    const load = () => document.visibilityState === 'hidden'
      ? Promise.resolve()
      : Promise.all([
          api<Notification[]>('/api/notifications')
            .then(n => { if (live) setNotifications(n); })
            .catch(() => {}),
          api<AttentionSummary>('/api/attention')
            .then(value => { if (live) setAttention(value); })
            .catch(() => {}),
        ]).then(() => {});
    void load();
    const interval = setInterval(() => {
      void load();
    }, 30000);
    return () => {
      live = false;
      clearInterval(interval);
    };
  }, [isRestrictedSection, revision]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(''), 5000);
    return () => clearTimeout(id);
  }, [toast]);
  useEffect(() => {
    if ('serviceWorker' in navigator)
      navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, []);
  useEffect(() => {
    if (isRestrictedSection) return;
    type Context = {
      registerTool: (
        tool: Record<string, unknown>,
        options: { signal: AbortSignal },
      ) => void | Promise<void>;
    };
    const context = (document as Document & { modelContext?: Context })
      .modelContext;
    if (!context) return;
    const lifecycle = new AbortController();
    Promise.resolve(
      context.registerTool(
        {
          name: 'start_master_appointment',
          title: 'Abrir novo compromisso',
          description:
            'Abre o formulário de compromisso para revisão. Não salva nem envia dados.',
          inputSchema: {
            type: 'object',
            properties: {
              date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            },
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false },
          execute: (input: unknown) => {
            const data = input as { date?: string };
            if (
              !data ||
              typeof data !== 'object' ||
              Object.keys(data).some((k) => k !== 'date') ||
              (data.date && !/^\d{4}-\d{2}-\d{2}$/.test(data.date))
            )
              throw new Error('Data inválida.');
            setEditDate(data.date || dateKey());
            setEditor('new');
            return { opened: true, saved: false };
          },
        },
        { signal: lifecycle.signal },
      ),
    ).catch(() => {});
    return () => lifecycle.abort();
  }, [isRestrictedSection]);
  function create(date = dateKey(), opportunity = false) {
    setEditOpportunity(false);
    setEditDate(date);
    setCreateAsOpportunity(opportunity);
    setEditor('new');
  }
  function scheduleOpportunity(opportunity: Appointment) {
    setLinkedOpportunity(opportunity);
    create(dateKey());
  }
  const sellerLabels: Record<string, string> = {
    painel: 'Início',
    agenda: 'Minha Agenda',
    funil: 'Meu Funil',
    vendas: 'Minhas Vendas',
    'relatorio-vendas': 'Minhas metas',
    configuracoes: 'Meu Perfil',
  };
  const nav = sections
    .filter(
      (s) =>
        (s.id !== 'configuracoes-tecnicas' || technicalMenu) &&
        (s.id !== 'central-leads' || leadsMenu) &&
        (s.id !== 'meus-leads' || user.role === 'VENDEDOR') &&
        (!['equipe', 'convites', 'acompanhamento'].includes(s.id) ||
          user.role === 'ADMIN') &&
        (!['configuracoes','relatorio-vendas'].includes(s.id) || user.role === 'VENDEDOR'),
    )
    .map((s) =>
      user.role === 'ADMIN'
        ? s
        : {
            ...s,
            id: s.id === 'painel' ? 'inicio' : s.id,
            label: sellerLabels[s.id] ?? s.label,
          },
    );
  const navGroups = [
    { name: 'MEU TRABALHO', ids: ['painel', 'inicio', 'agenda', 'funil', 'meus-leads', 'central-leads'] },
    { name: 'RESULTADOS', ids: ['vendas', 'relatorio-vendas', 'acompanhamento'] },
    { name: 'ADMINISTRAÇÃO', ids: ['equipe', 'convites', 'configuracoes-tecnicas'] },
    { name: 'MINHA CONTA', ids: ['configuracoes'] },
  ].map(group => ({
    ...group, items: nav.filter(item => group.ids.includes(item.id)),
  })).filter(group => group.items.length > 0);
  const active = nav.find((s) => s.id === section)!;
  const scopeLabel = `${category || 'Geral'} · ${
    user.role === 'VENDEDOR'
      ? user.name
      : owner
        ? team.find((person) => person.id === owner)?.name || 'Equipe'
        : 'Toda equipe'
  }`;
  const loadingLabels: Record<string, string> = {
    agenda: 'Carregando sua agenda...',
    funil: 'Carregando funil...',
    vendas: 'Carregando vendas...',
    'relatorio-vendas': 'Carregando relatório...',
    equipe: 'Carregando equipe...',
    convites: 'Carregando convites...',
    acompanhamento: 'Carregando desempenho da equipe...',
    painel: 'Carregando visão geral...',
    inicio: 'Carregando visão geral...',
    configuracoes: 'Carregando perfil...',
  };
  const unreadNotifications = notifications.filter(notification => !notification.read_at);
  const unread = unreadNotifications.length;
  const visibleNotifications = notificationFilter === 'all' ? notifications : unreadNotifications;
  const needsAttention = unread > 0 || !!attention?.at_risk_total ||
    (user.role === 'ADMIN' ? !!attention?.sellers_without_agenda : attention?.weekly_appointments === 0);
  useEffect(() => {
    if (!isHome || !needsAttention) return;
    const key = `master-studio-attention:${user.id}`;
    const frame = requestAnimationFrame(() => {
      try {
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, 'seen');
      } catch { return; }
      setArrivalNotice(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [isHome, needsAttention, user.id]);
  useEffect(() => {
    if (!arrivalNotice) return;
    const timer = setTimeout(() => setArrivalNotice(false), 10000);
    return () => clearTimeout(timer);
  }, [arrivalNotice]);
  return (
    <ReportAccess user={user} team={team}>
    <QuickStatusProvider onSaved={item=>{if(editor!=='new' && editor?.id===item.id)setEditor(null);reload();}} onStale={()=>{setEditor(null);reload();}} onMessage={setToast}>
    <SidebarProvider
      style={{ '--sidebar-width': '216px', '--sidebar-width-icon':'64px' } as React.CSSProperties}
      className="master-shell workspace-v3 workspace-v4"
    >
      <Sidebar className="master-sidebar" collapsible="icon">
        <SidebarHeader className="side-header">
          <Link href={landingFor(user)} className="master-brand-lockup" aria-label="Master Agenda comercial">
            <span className="master-brand-mark"><Brand small /></span>
            <span className="master-brand-text"><strong>Master</strong><small>Agenda comercial</small></span>
          </Link>
        </SidebarHeader>
        <SidebarContent className="side-content">
          {navGroups.map(group => (
            <div className="side-nav-group" key={group.name}>
              <span className="side-section-label">{group.name}</span>
              <SidebarMenu>
                {group.items.map((s) => (
                  <SidebarMenuItem key={s.id}>
                    <SidebarMenuButton
                      isActive={section === s.id}
                      tooltip={s.label}
                      render={<NavigationLink aria-label={s.label} title={s.label} href={`/${s.id}`} />}
                      className={s.id === 'configuracoes-tecnicas' ? 'side-link side-link-technical' : 'side-link'}
                    >
                      <s.icon size={17} />
                      <span className="side-link-label">{s.label}</span>
                      {section === s.id && <span className="nav-dot" />}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </div>
          ))}
          <div className="sidebar-access"><ShieldCheck size={15}/><span>{user.role==='ADMIN'?'Acesso administrativo':'Espaço do vendedor'}</span></div>
        </SidebarContent>
        <SidebarFooter className="side-footer">
          <div className="sidebar-user">
            <button
              className="avatar-profile-button"
              aria-label="Alterar foto de perfil"
              onClick={() => setPhotoOpen(true)}
            >
              <ProfileAvatar person={profileUser} />
            </button>
            <div>
              <strong>{user.name}</strong>
              <span>
                {user.role === 'ADMIN' ? 'Chefe comercial' : 'Vendedor'}
              </span>
            </div>
            <button
              aria-label="Sair da conta"
              onClick={async () => {
                try {
                  await api('/api/auth/logout', { method: 'POST', body: '{}' });
                  window.location.assign('/');
                } catch (e) {
                  setToast(
                    e instanceof Error
                      ? e.message
                      : 'Não foi possível sair. Tente novamente.',
                  );
                }
              }}
            >
              <LogOut size={16} />
            </button>
          </div>
        </SidebarFooter>
      </Sidebar>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            <SidebarTrigger
              aria-label="Alternar menu lateral"
              className="studio-sidebar-trigger"
            />
            <span className="workspace-context">Workspace</span>
            <span className="breadcrumb-slash">/</span>
            <strong>{active.label}</strong>
          </div>
          <div className="topbar-right">
            <span className="header-date">
              {dayLabel(new Date(), {
                day: 'numeric',
                month: 'long',
                year: 'numeric',
              })}
            </span>
            {!isRestrictedSection && <button
              className="notification-button"
              aria-label={`Notificações${unread ? `, ${unread} não lidas` : ''}${attention?.at_risk_total || (attention?.sellers_without_agenda || 0) > 0 ? ', com atenções' : ''}`}
              onClick={() => setNoticeOpen(true)}
            >
              <Bell size={19} />
              {(unread > 0 || (attention?.at_risk_total || 0) > 0 ||
                (user.role === 'ADMIN' && (attention?.sellers_without_agenda || 0) > 0) ||
                (user.role === 'VENDEDOR' && attention?.weekly_appointments === 0)) && <i />}
            </button>}
            <button
              className="avatar-profile-button"
              aria-label="Alterar foto de perfil"
              onClick={() => setPhotoOpen(true)}
            >
              <ProfileAvatar person={profileUser} className="small-avatar" />
            </button>
          </div>
        </header>
        {!online && (
          <output className="offline-bar">
            Você está sem conexão. Reconecte para consultar ou salvar
            alterações.
          </output>
        )}
        <main className="workspace-main" data-section={section} aria-busy={!isRestrictedSection && loading}>
          <div className="page-heading">
            <div>
              <div className="page-eyebrow">
                {user.role === 'VENDEDOR'
                  ? `Comercial • ${areaLabel}`
                  : isHome
                    ? 'SEU ESPAÇO DE TRABALHO'
                    : 'MASTER · COMERCIAL'}
              </div>
              <h1>{isHome ? `Olá, ${user.name.split(' ')[0]}!` : active.label}</h1>
              <p>
                {isHome
                  ? user.role === 'ADMIN'
                    ? 'Uma visão clara do dia, para sua equipe ir mais longe.'
                    : 'Acompanhe sua agenda, suas negociações e seus objetivos.'
                  : {
                      agenda: 'Cada compromisso, no lugar certo.',
                      acompanhamento:
                        'Metas claras e desempenho real da sua equipe.',
                      funil: 'Do primeiro contato ao fechamento.',
                      vendas: 'Contratos ganhos, organizados em um só lugar.',
                      'relatorio-vendas':
                        'Resultados comerciais por período e vendedor.',
                      equipe: 'As pessoas que fazem a Master acontecer.',
                      configuracoes: 'Seus dados de acesso.',
                      'configuracoes-tecnicas': 'Integrações, acesso técnico e auditoria da Master Agenda.',
                      'central-leads': 'Acompanhe a fila comercial e a distribuição dos atendimentos.',
                      'meus-leads': 'Acompanhe os atendimentos comerciais atribuídos a você.',
                    }[section]}
              </p>
            </div>
            {isHome && <div className="v4-page-actions">
              <button type="button" className="secondary" onClick={()=>create(dateKey(),true)}><Plus size={16}/> Oportunidade</button>
              <button type="button" className="primary" onClick={()=>create()}><Plus size={16}/> Compromisso</button>
            </div>}
            {section === 'equipe' && <ExportReport module="equipe"/>}
            {appointmentContext && (
              <button
                className="primary new-appointment"
                onClick={() => create(dateKey(), section === 'funil')}
              >
                <Plus size={18} />
                {section === 'funil' ? 'Nova oportunidade' : 'Novo compromisso'}
              </button>
            )}
          </div>
          {section === 'agenda' && (
            <section className="v4-filter-surface" aria-label="Pesquisar e filtrar registros">
              {(user.role === 'ADMIN' || userAreas.length > 1) && (
                  <nav
                    className="category-tabs"
                    aria-label="Categorias de evento"
                  >
                    {['Geral', ...allowedCategories].map((c, i) => (
                      <button
                        key={c}
                        className={
                          category === (i === 0 ? '' : c) ? 'selected' : ''
                        }
                        onClick={() => setCategory(i === 0 ? '' : c)}
                      >
                        {c}
                      </button>
                    ))}
                  </nav>
                )}
              <p className="scope-caption">Escopo: {scopeLabel}</p>
              <div className="filter-bar">
                <div className="search-field">
                  <Search size={16} />
                  <input
                    aria-label="Buscar compromissos"
                    placeholder="Buscar compromisso, cliente ou local…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <div className="filter-actions">
                  {user.role === 'ADMIN' && (
                    <Picker
                      label="Filtrar por vendedor"
                      value={owner}
                      onChange={setOwner}
                      options={[
                        { value: '', label: 'Toda a equipe' },
                        ...team
                          .filter((t) => t.active || t.id === owner)
                          .map((t) => ({ value: t.id, label: t.name })),
                      ]}
                    />
                  )}
                  {user.role === 'ADMIN' && (
                    <button
                      className="secondary"
                      onClick={async () => {
                        setDeletedOpen(true);
                        setDeletedLoading(true);
                        try {
                          setDeletedRows(
                            await api('/api/appointments/deleted'),
                          );
                        } catch (cause) {
                          setToast(
                            cause instanceof Error
                              ? cause.message
                              : 'Não foi possível carregar a auditoria.',
                          );
                        } finally {
                          setDeletedLoading(false);
                        }
                      }}
                    >
                      <Trash2 size={15} />
                      Excluídos
                    </button>
                  )}
                  <button
                      aria-expanded={filterOpen}
                      className={`secondary ${filterOpen ? 'filter-active' : ''}`}
                      onClick={() => setFilterOpen(!filterOpen)}
                    >
                      <SlidersHorizontal size={15} />
                      Filtros
                      {(type || status || from || to) && (
                        <i className="filter-dot" />
                      )}
                      <ChevronDown size={13} />
                    </button>
                </div>
              </div>
              {filterOpen && (
                <div className="extended-filters">
                  <Picker
                    label="Tipo de compromisso"
                    value={type}
                    onChange={setType}
                    options={[
                      { value: '', label: 'Todos os tipos' },
                      ...TYPES.map((s) => ({ value: s, label: s })),
                    ]}
                  />
                  <Picker
                    label="Status do compromisso"
                    value={status}
                    onChange={setStatus}
                    options={[
                      { value: '', label: 'Todos os status' },
                      ...STATUSES.map((s) => ({
                        value: s,
                        label: STATUS_LABEL[s],
                      })),
                    ]}
                  />
                  <label className="compact-date-filter">
                    De
                    <input
                      type="date"
                      value={from}
                      onChange={(event) => setFrom(event.target.value)}
                    />
                  </label>
                  <label className="compact-date-filter">
                    Até
                    <input
                      type="date"
                      min={from || undefined}
                      value={to}
                      onChange={(event) => setTo(event.target.value)}
                    />
                  </label>
                  <button
                    className="text-button"
                    onClick={() => {
                      setType('');
                      setStatus('');
                      setCategory('');
                      setOwner('');
                      setSearch('');
                      setFrom('');
                      setTo('');
                    }}
                  >
                    Limpar filtros
                  </button>
                </div>
              )}
            </section>
          )}
          {!isRestrictedSection && loading && initialized && (
            <output className="refresh-indicator">
              <LoaderCircle size={14} className="spin" />
              Atualizando…
            </output>
          )}
          {isRestrictedSection ? children : error ? (
            <div className="alert error" role="alert">
              {error} <button onClick={reload}>Tentar novamente</button>
            </div>
          ) : !initialized ? (
            <div className="loading-state">
              <LoaderCircle size={24} className="spin" />
              <span>{loadingLabels[section] || 'Carregando...'}</span>
            </div>
          ) : (
            <>
              {isHome && (
                <>
                  <div className="home-view-toolbar">
                    <div className="home-view-tabs" role="tablist" aria-label="Visões da página inicial">
                      <button id="home-day-tab" role="tab" aria-selected={homeView === 'day'}
                        aria-controls="home-day-panel" onClick={() => setHomeView('day')}>{user.role==='ADMIN'?'Operação diária':'Meu dia'}</button>
                      <button id="home-intelligence-tab" role="tab" aria-selected={homeView === 'intelligence'}
                        aria-controls="home-intelligence-panel" onClick={() => setHomeView('intelligence')}>Análise comercial</button>
                    </div>
                    <span className="home-tab-caption">{homeView==='day'?'Organize o seu trabalho':'Acompanhe os indicadores'}</span>
                  </div>
                  {homeView === 'day' ? (
                    <section id="home-day-panel" role="tabpanel" aria-labelledby="home-day-tab">
                      <Dashboard appointments={appointments} user={user} attention={attention}
                        onOpen={appointment => {setCreateAsOpportunity(false);setEditor(appointment);}}
                        onCreate={() => create()} />
                    </section>
                  ) : (
                    <section id="home-intelligence-panel" role="tabpanel" aria-labelledby="home-intelligence-tab">
                <CommercialDashboard
                  key={revision}
                  user={user}
                  team={team}
                  onOpen={id => {void api<{opportunity:Appointment}>(`/api/opportunities/${id}`)
                    .then(result => {setCreateAsOpportunity(true);setEditor(result.opportunity);})
                    .catch(e=>setToast(e.message));}}
                />
                    </section>
                  )}
                </>
              )}
              {section === 'agenda' && (
                <CalendarView
                  key={JSON.stringify([from,to])}
                  appointments={appointments}
                  reportFilters={{from,to,owner,area:category,status,q:search,activity:type}}
                  onOpen={setEditor}
                  onCreate={create}
                />
              )}
              {section === 'funil' && (
                <Funnel
                  appointments={appointments}
                  user={user}
                  ownerFilter={owner} searchFilter={search}
                  activeSearchFilters={Number(!!search.trim()) + Number(!!owner)}
                  onClearSearch={() => { setSearch(''); setOwner(''); }}
                  searchControls={<>
                    <div className="search-field">
                      <Search size={16} />
                      <input aria-label="Buscar oportunidades" placeholder="Buscar cliente ou oportunidade…"
                        value={search} onChange={event => setSearch(event.target.value)} />
                    </div>
                    {user.role === 'ADMIN' && <Picker
                      label="Filtrar por responsável"
                      value={owner}
                      onChange={setOwner}
                      options={[
                        { value: '', label: 'Toda a equipe' },
                        ...team.filter(member => member.active || member.id === owner)
                          .map(member => ({ value: member.id, label: member.name })),
                      ]}
                    />}
                  </>}
                  team={team}
                  onOpen={(a, edit = false) => {
                    setEditOpportunity(edit);
                    setCreateAsOpportunity(true);
                    setEditor(a);
                  }}
                  onSchedule={scheduleOpportunity}
                  onCreate={() => create(dateKey(), true)}
                  onReload={reload}
                  onMessage={setToast}
                />
              )}
              {section === 'acompanhamento' && (
                <TeamPerformance onMessage={setToast} />
              )}
              {section === 'vendas' && (
                <SalesWorkspace initialView={initialSalesView} user={user} team={team} onOpen={setEditor}/>
              )}
              {section === 'relatorio-vendas' && (
                <SalesReport user={user} team={team}/>
              )}
              {section === 'convites' && <Invitations />}
              {section === 'equipe' && (
                <Team
                  team={team}
                  currentUser={user}
                  onSaved={() => {
                    reload();
                    setToast('Equipe atualizada.');
                  }}
                />
              )}
              {section === 'configuracoes' && (
                <>
                  <PersonalProfile
                    user={profileUser}
                    onManagePhoto={() => setPhotoOpen(true)}
                  />
                </>
              )}
            </>
          )}
          <footer className="workspace-footer">
            <span>Master Produções e Eventos</span>
            <span>
              Agenda comercial <span className="footer-dot">·</span> Horário de
              Brasília
            </span>
          </footer>
        </main>
        <nav className="mobile-bottom" aria-label="Navegação rápida">
          {nav
            .filter(item => mobileLabels[item.id])
            .map((item) => (
              <Link
                className={section === item.id ? 'active' : ''}
                href={`/${item.id}`}
                key={item.id}
                aria-current={section === item.id ? 'page' : undefined}
              >
                <item.icon size={19} />
                <span>{mobileLabels[item.id]}</span>
              </Link>
            ))}
          <MobileMoreTrigger active={Boolean(
            nav.find(item => item.id === section && !mobileLabels[item.id])
          )} />
        </nav>
      </div>
      {editor && (createAsOpportunity || (editor !== 'new' && editor.record_kind === 'OPPORTUNITY')) ? (
        <OpportunityEditor user={user} team={team}
          key={editor === 'new' ? 'new' : editor.id}
          opportunity={editor === 'new' ? undefined : editor}
          startEditing={editOpportunity}
          onClose={() => {setEditor(null);setCreateAsOpportunity(false);setEditOpportunity(false);}}
          onSaved={() => {setEditor(null);setCreateAsOpportunity(false);reload();setToast('Oportunidade salva.');}}
          onSchedule={scheduleOpportunity}
          onDeleted={() => {
            setEditor(null);
            setCreateAsOpportunity(false);
            setEditOpportunity(false);
            reload();
            setToast('Oportunidade retirada do Funil. Agenda e histórico preservados.');
          }}
        />
      ) : editor && (
        <AppointmentEditor
          user={user}
          team={team}
          appointment={editor === 'new' ? undefined : editor}
          defaultDate={editDate}
          defaultOpportunity={createAsOpportunity}
          linkedOpportunity={linkedOpportunity || undefined}
          onClose={() => {setEditor(null);setLinkedOpportunity(null);}}
          onSaved={() => {
            setEditor(null);
            setLinkedOpportunity(null);
            reload();
            setToast('Compromisso salvo com sucesso.');
          }}
          onDeleted={() => {
            setEditor(null);
            reload();
            setToast('Compromisso excluído com segurança.');
          }}
        />
      )}
      <Dialog open={noticeOpen} onOpenChange={setNoticeOpen}>
        <DialogContent className="master-dialog notification-dialog studio-opportunity-panel studio-notification-panel">
          <DialogTitle>Notificações</DialogTitle>
          <DialogDescription>
            Avisos do sistema, negociações paradas e revisão da agenda semanal.
          </DialogDescription>
          <AttentionCenter summary={attention} user={user} compact />
          <div className="v4-view-switch" aria-label="Filtrar notificações">
            <button type="button" aria-pressed={notificationFilter === 'all'}
              onClick={() => setNotificationFilter('all')}>Todas</button>
            <button type="button" aria-pressed={notificationFilter === 'unread'}
              onClick={() => setNotificationFilter('unread')}>Não lidas ({unread})</button>
          </div>
          {visibleNotifications.length === 0 ? (
            <p className="muted notification-empty">
              {notificationFilter === 'unread' ? 'Você leu todos os avisos.' : 'Nenhum aviso recebido.'}
            </p>
          ) : (
            <div className="notification-list">
              {visibleNotifications.map((n) => (
                <button
                  key={n.id}
                  className={!n.read_at ? 'unread' : ''}
                  onClick={async () => {
                    try {
                      if (!n.read_at) await markNotificationRead(n.id);
                      if (!n.appointment_id) return;
                      const data = await api<{ appointment: Appointment }>(
                        `/api/appointments/${n.appointment_id}`,
                      );
                      setEditor(data.appointment);
                      setNoticeOpen(false);
                    } catch (e) {
                      setToast(
                        e instanceof Error
                          ? e.message
                          : 'Compromisso não disponível.',
                      );
                    }
                  }}
                >
                  <Bell size={16} />
                  <div>
                    <strong>{n.title}</strong>
                    <p>{n.body}</p>
                    <span>{dayLabel(n.created_at)}</span>
                  </div>
                  {n.appointment_id && <ArrowUpRight size={15} />}
                </button>
              ))}
            </div>
          )}
          {unread > 0 && (
            <button
              className="secondary"
              onClick={async () => {
                try {
                  await markNotificationRead();
                } catch (e) {
                  setToast(
                    e instanceof Error
                      ? e.message
                      : 'Não foi possível atualizar as notificações.',
                  );
                }
              }}
            >
              Marcar todas como lidas
            </button>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={deletedOpen} onOpenChange={setDeletedOpen}>
        <DialogContent className="master-dialog deleted-dialog">
          <DialogTitle>Compromissos excluídos</DialogTitle>
          <DialogDescription>
            Auditoria preservada. Estes registros não aparecem na Agenda, no
            Funil ou nos relatórios.
          </DialogDescription>
          {deletedLoading ? (
            <p className="muted">Carregando auditoria…</p>
          ) : deletedRows.length === 0 ? (
            <p className="muted notification-empty">
              Nenhum compromisso foi excluído.
            </p>
          ) : (
            <div className="deleted-list">
              {deletedRows.map((row) => (
                <article key={row.id}>
                  <strong>{row.client}</strong>
                  <span>
                    {row.category} · {row.owner_name}
                  </span>
                  <small>
                    Excluído por {row.deleted_by_name} em{' '}
                    {row.deleted_at
                      ? dayLabel(row.deleted_at, {
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : '—'}
                  </small>
                  {row.deletion_reason && <p>{row.deletion_reason}</p>}
                </article>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
      {isHome && arrivalNotice && !toast && !noticeOpen && (
        <aside className="master-toast studio-arrival-notice" aria-label="Atenções de hoje">
          <Bell size={17} />
          <output>Você tem avisos para revisar.</output>
          <button type="button" onClick={() => { setArrivalNotice(false); setNoticeOpen(true); }}>Ver avisos</button>
          <button type="button" aria-label="Dispensar aviso" onClick={() => setArrivalNotice(false)}>×</button>
        </aside>
      )}
      {toast && (
        <output className="master-toast">
          {toast}
          <button aria-label="Fechar aviso" onClick={() => setToast('')}>
            ×
          </button>
        </output>
      )}
      <ProfilePhotoDialog
        user={profileUser}
        open={photoOpen}
        onOpenChange={setPhotoOpen}
        onUpdated={setAvatarUpdatedAt}
        onMessage={setToast}
      />
    </SidebarProvider>
    </QuickStatusProvider>
    </ReportAccess>
  );
}

function NavigationLink(props: React.ComponentProps<typeof Link>) {
  const { setOpenMobile } = useSidebar();
  return (
    <Link
      {...props}
      onClick={(e) => {
        setOpenMobile(false);
        props.onClick?.(e);
      }}
    />
  );
}

function MobileMoreTrigger({ active }: { active: boolean }) {
  const { setOpenMobile } = useSidebar();
  return (
    <button type="button" className={`mobile-more-trigger ${active ? 'active' : ''}`}
      aria-label="Abrir todas as abas e configurações"
      onClick={() => setOpenMobile(true)}>
      <Menu size={19} />
      <span>Mais</span>
    </button>
  );
}
