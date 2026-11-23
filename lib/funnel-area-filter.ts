/** Filtra áreas localmente após a consulta com RLS do servidor. */
export function filterFunnelByAreas<T extends { category:string }>(
  rows:T[],
  selectedAreas:readonly string[],
):T[]{
  return selectedAreas.length===0
    ? rows
    : rows.filter(row=>selectedAreas.includes(row.category));
}
