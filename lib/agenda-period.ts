import { dateKey, weekStart } from './domain';

export type AgendaView = 'day' | 'week' | 'month';
export type AgendaRange = { from: string; to: string };
export type AgendaLayout = 'calendar' | 'list';

export function agendaInitialView({ from, to }: AgendaRange, today: string) {
  const date = from || to || today;
  let view: AgendaView = 'week';
  let layout: AgendaLayout = 'calendar';
  if (from && to && from <= to) {
    if (from === to) view = 'day';
    else if (weekStart(from) === weekStart(to)) view = 'week';
    else if (from.slice(0, 7) === to.slice(0, 7)) view = 'month';
    else layout = 'list';
  } else if (from || to) {
    layout = 'list';
  }
  return { date, view, layout };
}

export function agendaDateInRange(date: string, { from, to }: AgendaRange) {
  return (!from || date >= from) && (!to || date <= to);
}

export function agendaRowsInRange<T extends { starts_at: string }>(
  rows: T[], range: AgendaRange,
): T[] {
  return rows.filter(row => agendaDateInRange(dateKey(row.starts_at), range))
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
}
