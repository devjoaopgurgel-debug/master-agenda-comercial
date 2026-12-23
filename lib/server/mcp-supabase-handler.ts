import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Db } from './db';
import { McpVault } from './mcp-crypto';
import { readSupabaseQuota } from './mcp-supabase-quota';
import { runRealServiceTick } from './mcp-real-service';

const envSchema = z.object({
  connectionId: z.uuid(),
  clientId: z.string().regex(/^[\x21-\x7e]{1,512}$/),
  organization: z.string().regex(/^[a-z0-9_-]{1,80}$/),
  quotaToken: z.string().regex(/^[\x21-\x7e]{16,512}$/),
  schedulerSecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  keyId: z.string().regex(/^[\w-]{1,64}$/),
  vaultKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  databaseUrl: z.string().min(1),
});
export type WorkerConfig = z.infer<typeof envSchema>;
export type WorkerDatabase = { db: Db; close(): Promise<void> };

export function authorizedSlot(
  request: Request,
  secret: string,
  now = Date.now(),
) {
  if (request.method !== 'POST' || !/^[A-Za-z0-9_-]{43}$/.test(secret))
    return null;
  const slot = request.headers.get('x-maju-slot') ?? '';
  const signature = request.headers.get('x-maju-signature') ?? '';
  if (!/^\d{10}$/.test(slot) || !/^[a-f0-9]{64}$/.test(signature)) return null;
  const seconds = Number(slot),
    time = seconds * 1000;
  if (seconds % 120 || time > now || now - time >= 120000) return null;
  const expected = createHmac('sha256', secret).update(slot).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null;
  return new Date(time);
}
const respond = (status: number, state: string) =>
  new Response(JSON.stringify({ status: state }), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });

// Configuration and machine authentication are checked before creating a DB
// connection. Every path returns a fixed, non-sensitive status.
export function createSupabaseHandler(
  getEnabled: () => boolean,
  getConfig: () => unknown,
  connect: (config: WorkerConfig) => Promise<WorkerDatabase>,
) {
  return async (request: Request) => {
    const startedAt = performance.now();
    if (!getEnabled()) return respond(503, 'BLOQUEADA');
    const parsed = envSchema.safeParse(getConfig());
    if (!parsed.success) return respond(503, 'BLOQUEADA');
    const cfg = parsed.data;
    const slot = authorizedSlot(request, cfg.schedulerSecret);
    if (!slot) return respond(401, 'BLOQUEADA');
    let database: WorkerDatabase | undefined;
    try {
      const vault = new McpVault(
        cfg.keyId,
        new Map([[cfg.keyId, Buffer.from(cfg.vaultKey, 'base64url')]]),
      );
      database = await connect(cfg);
      const result = await runRealServiceTick(
        cfg.connectionId,
        cfg.clientId,
        slot,
        vault,
        database.db,
        () => readSupabaseQuota(cfg.organization, cfg.quotaToken),
        startedAt,
      );
      return respond(result.status === 'FALHA' ? 503 : 200, result.status);
    } catch {
      return respond(503, 'FALHA');
    } finally {
      await database?.close().catch(() => {});
    }
  };
}
