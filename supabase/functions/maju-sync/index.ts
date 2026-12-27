import { Pool } from 'pg';
import { Buffer } from 'node:buffer';
import type { Db } from '../../../lib/server/db';
import {
  createSupabaseHandler,
  type WorkerConfig,
} from '../../../lib/server/mcp-supabase-handler';

const deno = (
  globalThis as typeof globalThis & {
    Deno: {
      env: { get(name: string): string | undefined };
    };
  }
).Deno;
const env = (key: string) => deno.env.get(key);

// The database login is dedicated to the worker and has no direct table
// privileges. It can SET LOCAL ROLE only inside the short service transactions.
async function connect(config: WorkerConfig) {
  const url = new URL(config.databaseUrl);
  const project = env('MCP_SUPABASE_PROJECT_REF') ?? '';
  const login = decodeURIComponent(url.username);
  const hostAllowed =
    url.hostname === 'db.' + project + '.supabase.co' ||
    /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname);
  if (
    !/^[a-z0-9]{20}$/.test(project) ||
    url.protocol !== 'postgresql:' ||
    !hostAllowed ||
    !['master_mcp_worker', 'master_mcp_worker.' + project].includes(login) ||
    url.pathname !== '/postgres' ||
    !url.password ||
    !['5432', '6543'].includes(url.port) ||
    url.search ||
    url.hash
  )
    throw new Error('Conexão de serviço incompatível.');
  const ca = env('MCP_DB_CA');
  const pool = new Pool({
    host: url.hostname,
    port: Number(url.port),
    user: login,
    database: 'postgres',
    password: decodeURIComponent(url.password),
    ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
    max: 1,
    connectionTimeoutMillis: 3000,
    query_timeout: 4500,
    idleTimeoutMillis: 1000,
    allowExitOnIdle: true,
  });
  // Do not rely on the default error logger, which can expose connection data.
  pool.on('error', () => {});
  let estimatedBytes = 0;
  const count = (data: unknown) => {
    estimatedBytes += Buffer.byteLength(JSON.stringify(data) ?? '');
    if (estimatedBytes > 65536) throw new Error('Limite de dados da rodada.');
  };
  const adapt = (client: Pick<Pool, 'query'>): Db => ({
    query: async <T>(sql: string, params: unknown[] = []) => {
      count([sql, params]);
      const rows = (await client.query(sql, params)).rows as T[];
      count(rows);
      return { rows };
    },
    exec: async (sql) => {
      count(sql);
      return client.query(sql);
    },
    transaction: async () => {
      throw new Error('Transação aninhada não suportada.');
    },
  });
  const db: Db = {
    ...adapt(pool),
    async transaction<T>(callback: (tx: Db) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await callback(adapt(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
  };
  // Reserve room for the next bounded result and the fenced final checkpoint.
  return {
    db,
    hasCapacity: () => estimatedBytes < 46 * 1024,
    close: () => pool.end(),
  };
}

export default {
  fetch: createSupabaseHandler(
    () => env('MCP_SYNC_ENABLED') === 'true',
    () => ({
      connectionId: env('MCP_CONNECTION_ID'),
      clientId: env('MCP_OAUTH_CLIENT_ID'),
      schedulerSecret: env('MCP_SCHEDULER_SECRET'),
      keyId: env('MCP_VAULT_KEY_ID'),
      vaultKey: env('MCP_VAULT_KEY'),
      databaseUrl: env('MCP_SERVICE_DATABASE_URL'),
    }),
    connect,
  ),
};
