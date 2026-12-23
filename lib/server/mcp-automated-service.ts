import { z } from 'zod';
import type { Profile } from '../domain';
import { database, type Db } from './db';
import { withSpecialCapability } from './special-access';
import { McpVault } from './mcp-crypto';
import {
  McpAuthorizationRejected,
  McpSecurityRejected,
} from './mcp-local-transport';
import { requireIsolatedMcpSimulation } from './mcp-subscriber-simulation';
import {
  SimulatedCommercialSource,
  type CommercialMcpFixture,
} from './mcp-commercial-simulation';
import {
  runServiceTick,
  sealServiceGrant,
  simulationGrantContext,
  realGrantContext,
  type ServiceOptions,
} from './mcp-service-runner';
export { currentScheduledSlot } from './mcp-service-runner';
type Actor = { user: Profile; sessionToken: string };
type ServiceFixture = {
  refresh: (refreshToken: string, signal: AbortSignal) => Promise<unknown>;
  source: (accessToken: string) => CommercialMcpFixture;
};
export function sealSimulatedServiceGrant(
  vault: McpVault,
  connectionId: string,
  value: unknown,
) {
  requireIsolatedMcpSimulation();
  return sealServiceGrant(
    vault,
    simulationGrantContext(z.uuid().parse(connectionId)),
    value,
  );
}

// These administrative commands are local-only and use the same session and
// capability checks as the technical console. No endpoint or real mode exists.
export async function approveSimulatedService(
  actor: Actor,
  connectionId: string,
  intervalSeconds = 60,
) {
  requireIsolatedMcpSimulation();
  return withSpecialCapability(
    actor.user,
    'technical:sync',
    async (tx) => {
      const {
        rows: [row],
      } = await tx.query<{ approved: boolean }>(
        'SELECT master_automation.approve_simulation($1,$2) AS approved',
        [connectionId, intervalSeconds],
      );
      return row.approved;
    },
    actor.sessionToken,
  );
}
export async function stopSimulatedService(
  actor: Actor,
  connectionId: string,
  reason: 'PAUSA' | 'SEGURANCA' | 'REAUTENTICACAO' | 'DESCONECTADA',
) {
  requireIsolatedMcpSimulation();
  return withSpecialCapability(
    actor.user,
    'technical:sync',
    async (tx) => {
      const {
        rows: [row],
      } = await tx.query<{ stopped: boolean }>(
        'SELECT master_automation.owner_stop($1,$2) AS stopped',
        [connectionId, reason],
      );
      return row.stopped;
    },
    actor.sessionToken,
  );
}

export async function runSimulatedServiceTick(
  connectionId: string,
  vault: McpVault,
  fixture: ServiceFixture,
  options: ServiceOptions = {},
  db?: Db,
) {
  requireIsolatedMcpSimulation();
  return runServiceTick(
    connectionId,
    vault,
    {
      refresh: fixture.refresh,
      async useSource(access, _guard, _remaining, consume, onRejected) {
        const supplied = fixture.source(access);
        const source = new SimulatedCommercialSource(
          {
            ...supplied,
            async invoke(name, args) {
              try {
                return await supplied.invoke(name, args);
              } catch (error) {
                if (error instanceof McpAuthorizationRejected) onRejected();
                throw error;
              }
            },
          },
          options.timing?.queryTimeoutMs ?? 4500,
        );
        try {
          source.assertContext();
        } catch {
          throw new McpSecurityRejected();
        }
        return consume(source);
      },
    },
    options,
    db ?? (await database()),
    'simulation',
    simulationGrantContext(connectionId),
  );
}

/** Only called in a later, explicitly approved corporate onboarding. */
export function prepareRealService(actor: Actor, connectionId: string) {
  return withSpecialCapability(
    actor.user,
    'technical:sync',
    async (tx) => {
      const {
        rows: [row],
      } = await tx.query<{ ok: boolean }>(
        'SELECT master_automation.prepare_real($1) AS ok',
        [z.uuid().parse(connectionId)],
      );
      return row.ok;
    },
    actor.sessionToken,
  );
}

/** The approved, homologated OAuth grant is supplied directly in memory.
 * No real token is created or retained by the current local mission.
 */
export function approveRealService(
  actor: Actor,
  connectionId: string,
  vault: McpVault,
  clientId: string,
  grant: unknown,
  expiresAt: Date,
  ownerApproved: true,
) {
  if (ownerApproved !== true || !/^[\x21-\x7e]{1,512}$/.test(clientId))
    throw new Error('Aprovação corporativa indisponível.');
  const id = z.uuid().parse(connectionId);
  const sealed = sealServiceGrant(vault, realGrantContext(id, clientId), grant);
  return withSpecialCapability(
    actor.user,
    'technical:sync',
    async (tx) => {
      const seconds = Math.floor((expiresAt.valueOf() - Date.now()) / 1000);
      if (!Number.isInteger(seconds) || seconds < 120 || seconds > 900)
        return false;
      const {
        rows: [row],
      } = await tx.query<{ ok: boolean }>(
        'SELECT master_automation.approve_real($1,$2,$3) AS ok',
        [id, sealed, seconds],
      );
      return row.ok;
    },
    actor.sessionToken,
  );
}

export function stopRealService(
  actor: Actor,
  connectionId: string,
  reason: 'PAUSA' | 'SEGURANCA' | 'REAUTENTICACAO' | 'DESCONECTADA',
) {
  return withSpecialCapability(
    actor.user,
    'technical:sync',
    async (tx) => {
      const {
        rows: [row],
      } = await tx.query<{ stopped: boolean }>(
        'SELECT master_automation.owner_stop($1,$2) AS stopped',
        [z.uuid().parse(connectionId), reason],
      );
      return row.stopped;
    },
    actor.sessionToken,
  );
}
