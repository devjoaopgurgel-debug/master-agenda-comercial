/** Phase 21.1. Changing this constant requires a new authorized implementation. */
export const corporateMcpExecutionAllowed: boolean = false;
export const mcpCandidateTools = [
  'list_companies',
  'get_connection_info',
  'list_managers',
  'search_subscribers',
  'get_subscriber',
] as const;
export type McpCandidateTool = (typeof mcpCandidateTools)[number];
export const historicalMcpCatalogCount = 64;

export function requireCorporateMcpExecution() {
  if (!corporateMcpExecutionAllowed)
    throw new Error(
      'Execução corporativa bloqueada até homologação autorizada.',
    );
}
