/** Percent of the expected result for today, using the configured inclusive thresholds. */
export function paceLevel(
  percent: number,
  settings: { on_track_min: number; attention_min: number },
) {
  if (percent >= settings.on_track_min) return 'NO_RITMO';
  return percent >= settings.attention_min ? 'ATENCAO' : 'CRITICO';
}
