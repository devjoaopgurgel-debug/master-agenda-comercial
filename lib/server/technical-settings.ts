import type { Profile } from '../domain';
import {
  auditActions,
  technicalLastPage,
  technicalPageSize,
  technicalTabs,
  type AuditRow,
  type IntegrationStatus,
  type MappingRow,
  type SyncSummary,
  type AutomatedSyncSummary,
  type PermissionRow,
  type TechnicalTab,
  type TechnicalView,
} from '../technical-settings';
import { HttpError } from './security';
import { withSpecialCapability } from './special-access';
import {
  historicalMcpCatalogCount,
  mcpCandidateTools,
} from '../mcp-preparation';

function readFilters(tab: TechnicalTab, input: URLSearchParams) {
  const allowed =
    tab === 'auditoria'
      ? ['page', 'action']
      : tab === 'vinculos'
        ? ['page']
        : [];
  for (const key of input.keys()) {
    if (!allowed.includes(key) || input.getAll(key).length !== 1)
      throw new HttpError(400, 'Filtro inválido.');
  }
  const pageText = input.get('page') ?? '1';
  if (!/^[1-9]\d{0,4}$/.test(pageText) || Number(pageText) > technicalLastPage)
    throw new HttpError(400, 'Página inválida.');
  const action = input.get('action');
  if (action !== null && !Object.hasOwn(auditActions, action))
    throw new HttpError(400, 'Tipo de evento inválido.');
  return { page: Number(pageText), action };
}

function pageOf<Row>(rows: Row[], page: number) {
  return {
    rows: rows.slice(0, technicalPageSize),
    page,
    hasNext: rows.length > technicalPageSize && page < technicalLastPage,
  };
}

export function readTechnicalView(
  user: Profile,
  tab: TechnicalTab,
  input: URLSearchParams,
  sessionToken?: string,
): Promise<TechnicalView> {
  return withSpecialCapability(
    user,
    technicalTabs[tab].capability,
    async (tx) => {
      const { page, action } = readFilters(tab, input);
      const offset = (page - 1) * technicalPageSize;
      switch (tab) {
        case 'seguranca':
          return { tab };
        case 'permissoes': {
          const { rows } = await tx.query<PermissionRow>(
            'SELECT * FROM master_internal.technical_access_directory()',
          );
          return { tab, permissions: rows };
        }
        case 'vinculos': {
          const { rows } = await tx.query<MappingRow>(
            'SELECT * FROM master_internal.commercial_mapping_directory($1)',
            [offset],
          );
          return { tab, mappings: pageOf(rows, page) };
        }
        case 'auditoria': {
          const { rows } = await tx.query<AuditRow>(
            'SELECT * FROM master_internal.technical_audit_events($1, $2)',
            [action, offset],
          );
          return { tab, audit: pageOf(rows, page) };
        }
        default: {
          const { rows } = await tx.query<IntegrationStatus>(
            'SELECT * FROM master_internal.technical_integration_status()',
          );
          const integration = rows[0] ?? null;
          if (tab === 'sincronizacao' || tab === 'diagnostico') {
            const {
              rows: [simulation],
            } = await tx.query<SyncSummary>(
              'SELECT * FROM master_internal.commercial_sync_summary()',
            );
            const {
              rows: [automation],
            } = await tx.query<AutomatedSyncSummary>(
              'SELECT * FROM master_automation.diagnostics()',
            );
            if (tab === 'diagnostico')
              return {
                tab,
                integration,
                simulation: simulation ?? null,
                automation: automation ?? null,
                mcp: {
                  external: 'BLOQUEADA',
                  historicalCount: historicalMcpCatalogCount,
                  candidateTools: mcpCandidateTools,
                  realToolsAuthorized: 0,
                  credentialStatus: 'NAO_INSPECIONADA',
                  lifecycle: 'SOMENTE_SIMULACAO',
                },
              };
            return {
              tab,
              integration,
              simulation: simulation ?? null,
              automation: automation ?? null,
            };
          }
          return { tab, integration };
        }
      }
    },
    sessionToken,
  );
}
