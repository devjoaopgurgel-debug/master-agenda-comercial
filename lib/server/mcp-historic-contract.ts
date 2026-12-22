import { mcpCandidateTools, type McpCandidateTool } from '../mcp-preparation';

// SHA-256 of canonical input/output schemas captured in Mission 07, company 210917.
// A readOnlyHint is metadata, never evidence of actual authorization.
export const historicCandidateFingerprints: Readonly<
  Record<McpCandidateTool, string>
> = {
  list_companies:
    'bd79b2ffba7898b75734d3488c1e0c8d5ed317ea1666cdb5517a9e25b825724d',
  get_connection_info:
    '6d54b49d7d64314cefe82c71c4ba58ac5e0ed355a6d9c3d739fb61537ef695fe',
  list_managers:
    'f6461a378dcde05bcbb912ce06ed7fae3009cab566288a79b02251c260bb9700',
  search_subscribers:
    'fe0d65d7a212b127153bc2b7a908c25e4dcd742585a94f6bfb01215a215c7614',
  get_subscriber:
    'cb93367905987f1fd63d70266034917efbd643963d1ad2768998a540edc56cfc',
};

export type McpCatalogEntry = {
  name: string;
  schema: string;
  readOnly: boolean | null;
};

export function candidateCatalogCompatible(tools: readonly McpCatalogEntry[]) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  return (
    byName.size === tools.length &&
    mcpCandidateTools.every(
      (name) =>
        byName.get(name)?.readOnly === true &&
        byName.get(name)?.schema === historicCandidateFingerprints[name],
    )
  );
}
