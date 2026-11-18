import { addDays, dateKey } from './domain';

export type FunnelDatePreset = 'all' | 'today' | 'week' | 'month' | 'custom';
export type FunnelDateRange = { from: string; to: string };

/** Datas inclusivas na zona de Brasília, sempre pela criação da oportunidade. */
export function funnelCreatedRange(
  preset: FunnelDatePreset,
  custom: FunnelDateRange = { from: '', to: '' },
  today = dateKey(),
): FunnelDateRange {
  if (preset === 'all') return { from: '', to: '' };
  if (preset === 'custom') return custom;
  if (preset === 'today') return { from: today, to: today };
  if (preset === 'week') {
    const weekday = new Date(`${today}T12:00:00-03:00`).getUTCDay();
    const monday = addDays(today, -((weekday + 6) % 7));
    return { from: monday, to: addDays(monday, 6) };
  }
  const [year, month] = today.split('-').map(Number);
  return {
    from: `${today.slice(0, 7)}-01`,
    to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
  };
}

export function filterFunnelByCreatedAt<T extends { created_at: string }>(
  rows: T[],
  preset: FunnelDatePreset,
  custom: FunnelDateRange = { from: '', to: '' },
  today = dateKey(),
): T[] {
  const { from, to } = funnelCreatedRange(preset, custom, today);
  if (from && to && from > to) return [];
  return rows.filter((row) => {
    const creationDate = dateKey(row.created_at);
    return (!from || creationDate >= from) && (!to || creationDate <= to);
  });
}
