'use client';
import Link from 'next/link';
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  Clock3,
  MapPin,
  Users,
  Video,
  CheckSquare,
  MoreHorizontal,
} from 'lucide-react';
import {
  type Appointment,
  type Profile,
  AREAS,
  AREA_LABEL,
  dateKey,
  weekStart,
  addDays,
  dayLabel,
  timeLabel,
  initials,
  appointmentEndLabel,
} from '@/lib/domain';
import { Empty, StatusBadge, typeIcons, AppointmentCard } from './shared';
import { AttentionCenter } from './attention-center';
import type { AttentionSummary } from '@/lib/server/attention';
export function Dashboard({
  appointments,
  user,
  attention,
  onOpen,
  onCreate,
}: {
  appointments: Appointment[];
  user: Profile;
  attention: AttentionSummary | null;
  onOpen: (a: Appointment) => void;
  onCreate: () => void;
}) {
  const today = dateKey();
  const start = weekStart(today);
  const end = addDays(start, 7);
  const day = appointments.filter((a) => dateKey(a.starts_at) === today);
  const week = appointments.filter(
    (a) => dateKey(a.starts_at) >= start && dateKey(a.starts_at) < end,
  );
  const pending = week.filter((a) => a.status === 'PENDENTE');
  const done = week.filter((a) => a.status === 'REALIZADA');
  const next = appointments
    .filter((a) => new Date(a.ends_at) > new Date() && a.status === 'PENDENTE')
    .slice(0, 3);
  const rate = week.length ? Math.round((done.length / week.length) * 100) : 0;
  const areaTotals = AREAS.map((area) => ({
    label: AREA_LABEL[area],
    count: appointments.filter((a) => a.category === AREA_LABEL[area]).length,
  }));
  const sellerTotals = [
    ...new Map(appointments.map((a) => [a.owner_id, a.owner_name])).entries(),
  ]
    .map(([id, name]) => ({
      id,
      name,
      count: appointments.filter((a) => a.owner_id === id).length,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'pt-BR'));
  const stats = [
    {
      label: 'Compromissos hoje',
      value: day.length,
      icon: CalendarDays,
      note: `${day.filter((a) => a.status === 'PENDENTE').length} aguardando realização`,
    },
    {
      label: 'Nesta semana',
      value: week.length,
      icon: Clock3,
      note: `${dayLabel(start)} – ${dayLabel(addDays(end, -1))}`,
    },
    {
      label: 'Realizados na semana',
      value: done.length,
      icon: Check,
      note: `${rate}% dos compromissos da semana`,
    },
    {
      label: 'Pendentes na semana',
      value: pending.length,
      icon: ArrowUpRight,
      note: 'Acompanhe os próximos passos',
    },
  ];
  return (
    <div className="dashboard-content">
      <AttentionCenter summary={attention} user={user} />
      <div className="stats-grid">
        {stats.map((s, i) => (
          <div
            key={s.label}
            className={`stat-card ${i === 0 ? 'stat-featured' : ''}`}
          >
            <div>
              <span>{s.label}</span>
              <s.icon size={18} strokeWidth={1.5} />
            </div>
            <strong>{String(s.value).padStart(2, '0')}</strong>
            <p>
              {i === 0 && <span className="live-dot" />}
              {s.note}
            </p>
          </div>
        ))}
      </div>
      <div className="dashboard-columns">
        <section className="panel today-panel">
          <div className="panel-heading">
            <div>
              <h2>
                {user.role === 'ADMIN'
                  ? 'Agenda da equipe hoje'
                  : 'Sua agenda hoje'}
              </h2>
              <p>
                {dayLabel(today, {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                })}
              </p>
            </div>
            <Link href="/agenda">
              Ver agenda <ArrowUpRight size={15} />
            </Link>
          </div>
          {day.length === 0 ? (
            <Empty action={onCreate} />
          ) : (
            <div className="timeline">
              {day.map((a) => {
                const Icon = typeIcons[a.type];
                return (
                  <button
                    key={a.id}
                    className="timeline-row"
                    onClick={() => onOpen(a)}
                  >
                    <div className="timeline-hour">
                      <strong>{timeLabel(a.starts_at)}</strong>
                      <span>{appointmentEndLabel(a)}</span>
                    </div>
                    <div
                      className={`timeline-marker ${a.status === 'REALIZADA' ? 'completed' : ''}`}
                    >
                      <i />
                    </div>
                    <div className="timeline-info">
                      <div>
                        <span className="type-label">
                          <Icon size={13} />
                          {a.type}
                        </span>
                        <span className="category-label">{a.category}</span>
                      </div>
                      <h3>{a.client}</h3>
                      <p>
                        <span className="avatar-mini">
                          {initials(a.owner_name)}
                        </span>
                        {a.owner_name}
                        <span>·</span>
                        {a.location || 'Local a definir'}
                      </p>
                    </div>
                    <div className="timeline-status">
                      <StatusBadge status={a.status} />
                      <ArrowUpRight size={15} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
        <aside className="dashboard-aside">
          <section className="week-summary panel">
            <div className="panel-heading">
              <div>
                <h2>Ritmo da semana</h2>
                <p>Compromissos por dia</p>
              </div>
              <span className="subtle-icon">
                <ChartIcon />
              </span>
            </div>
            <div className="week-chart">
              {Array.from({ length: 7 }, (_, i) => {
                const key = addDays(start, i);
                const count = week.filter(
                  (a) => dateKey(a.starts_at) === key,
                ).length;
                const max = Math.max(
                  1,
                  ...Array.from(
                    { length: 7 },
                    (_, j) =>
                      week.filter(
                        (a) => dateKey(a.starts_at) === addDays(start, j),
                      ).length,
                  ),
                );
                return (
                  <div
                    key={key}
                    className={key === today ? 'chart-current' : ''}
                  >
                    <span>{count}</span>
                    <div className="chart-track">
                      <div
                        className="chart-bar"
                        style={{
                          height: `${Math.max(4, (count / max) * 100)}%`,
                        }}
                      />
                    </div>
                    <label>{['S', 'T', 'Q', 'Q', 'S', 'S', 'D'][i]}</label>
                  </div>
                );
              })}
            </div>
            <div className="week-total">
              <span>Taxa de realização</span>
              <strong>{rate}%</strong>
            </div>
            <div className="progress-track">
              <div style={{ width: rate + '%' }} />
            </div>
            <div className="status-summary">
              <span>
                <i className="gray-dot" />
                Não realizadas
                <strong>
                  {week.filter((a) => a.status === 'NAO_REALIZADA').length}
                </strong>
              </span>
              <span>
                <i className="gray-dot light" />
                Canceladas
                <strong>
                  {week.filter((a) => a.status === 'CANCELADA').length}
                </strong>
              </span>
            </div>
          </section>
          <section className="panel type-summary">
            <h2>Compromissos da semana</h2>
            {[
              { type: 'Visita', icon: MapPin },
              { type: 'Reunião', icon: Users },
              { type: 'Call', icon: Video },
              { type: 'Tarefa', icon: CheckSquare },
              { type: 'Outro', icon: MoreHorizontal },
            ].map((item) => (
              <div key={item.type}>
                <span>
                  <item.icon size={16} />
                  {item.type}
                </span>
                <strong>
                  {week.filter((a) => a.type === item.type).length}
                </strong>
              </div>
            ))}
          </section>
        </aside>
      </div>
      {user.role === 'ADMIN' && (
        <div className="operational-breakdown">
          <section className="panel summary-panel">
            <div className="panel-heading">
              <div>
                <h2>Compromissos por área</h2>
                <p>Distribuição dos registros com os filtros atuais.</p>
              </div>
            </div>
            <div className="summary-list">
              {areaTotals.map((item) => (
                <div key={item.label}>
                  <span>{item.label}</span>
                  <strong>{item.count}</strong>
                </div>
              ))}
            </div>
          </section>
          <section className="panel summary-panel">
            <div className="panel-heading">
              <div>
                <h2>Compromissos por responsável</h2>
                <p>Volume por pessoa com os filtros atuais.</p>
              </div>
            </div>
            <div className="summary-list">
              {sellerTotals.length ? (
                sellerTotals.map((item) => (
                  <div key={item.id}>
                    <span>{item.name}</span>
                    <strong>{item.count}</strong>
                  </div>
                ))
              ) : (
                <p className="muted summary-empty">
                  Nenhum compromisso encontrado.
                </p>
              )}
            </div>
          </section>
        </div>
      )}
      <section className="upcoming-section">
        <div className="section-heading">
          <div>
            <h2>Próximos compromissos</h2>
            <p>O que vem a seguir na sua agenda.</p>
          </div>
          <Link href="/funil">
            Abrir funil <ArrowUpRight size={15} />
          </Link>
        </div>
        {next.length ? (
          <div className="upcoming-grid">
            {next.map((a) => (
              <AppointmentCard
                key={a.id}
                appointment={a}
                onOpen={onOpen}
                showDate
              />
            ))}
          </div>
        ) : (
          <Empty
            title="Tudo em dia."
            description="Nenhum compromisso futuro pendente com estes filtros."
          />
        )}
      </section>
    </div>
  );
}
function ChartIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3 15V9m6 6V3m6 12V6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
