import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Profile } from '../domain';
import type { Db } from './db';
import { digest, HttpError } from './security';
import { McpVault, type Sealed } from './mcp-crypto';
import {
  listLocalMcpCatalog,
  localEndpoint,
  readLimited,
  schemaFingerprint,
  McpAuthorizationRejected,
  rehearseLocalMcpTools,
} from './mcp-local-transport';
import { requireIsolatedMcpSimulation } from './mcp-subscriber-simulation';

const verifierSchema = z.string().regex(/^[\w-]{43}$/);
const opaque = z.string().regex(/^[\x21-\x7e]{1,8192}$/);
const grant = z.object({
  access_token: opaque,
  refresh_token: opaque.optional(),
  token_type: z.string().regex(/^Bearer$/i),
  expires_in: z
    .number()
    .int()
    .min(1)
    .max(90 * 86400),
  // This is the simulator's server-side evidence contract. Real evidence is not homologated.
  authorization: z
    .object({ company: z.literal('210917'), mode: z.literal('read') })
    .strict(),
});
const storedTokens = z.object({
  access: opaque,
  refresh: opaque,
  clientId: opaque,
  authorization: grant.shape.authorization,
});
type StoredTokens = z.infer<typeof storedTokens>;
type Config = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  redirectUri: string;
  resource: string;
  clientId: string;
  clientSecret?: string;
};
type Actor = { user: Profile; sessionToken: string };
type Attempt = { verifier: Sealed; consumed: boolean };
type Credential = {
  ciphertext: Sealed | null;
  expires_at: Date | null;
  status: 'AUTORIZADA' | 'REAUTENTICACAO' | 'DESCONECTADA_LOCAL';
  refresh_id: string | null;
  refresh_until: Date | null;
};
type Event =
  | 'INICIO'
  | 'CANCELADA'
  | 'CALLBACK_INVALIDO'
  | 'AUTORIZADA_SIMULACAO'
  | 'FALHA_AUTORIZACAO'
  | 'RENOVADA_SIMULACAO'
  | 'FALHA_RENOVACAO'
  | 'DESCONECTADA_LOCAL'
  | 'FERRAMENTA_BLOQUEADA'
  | 'CONFIGURACAO_PREPARADA'
  | 'ACESSO_NEGADO';

const invalid = () =>
  new HttpError(400, 'Retorno da autorização inválido ou expirado.');
const reauthorize = () =>
  new HttpError(409, 'Uma nova autorização é necessária.');
const bytes = () => randomBytes(32).toString('base64url');
const challenge = (value: string) =>
  createHash('sha256').update(value).digest('base64url');

export class LocalMcpAuthorization {
  private readonly config: Readonly<Config>;

  constructor(
    private readonly db: Db,
    private readonly vault: McpVault,
    private readonly connectionId: string,
    config: Config,
  ) {
    requireIsolatedMcpSimulation();
    const issuer = localEndpoint(config.issuer);
    for (const url of [
      config.authorizationEndpoint,
      config.tokenEndpoint,
      config.resource,
    ])
      if (localEndpoint(url).origin !== issuer.origin)
        throw new Error('Endpoints fora do emissor simulado.');
    localEndpoint(config.redirectUri);
    if (
      !z.uuid().safeParse(connectionId).success ||
      !opaque.safeParse(config.clientId).success ||
      (config.clientSecret !== undefined &&
        !opaque.safeParse(config.clientSecret).success)
    )
      throw new Error('Configuração OAuth inválida.');
    this.config = { ...config };
  }

  private context(purpose: string) {
    return JSON.stringify([
      'master-mcp',
      this.connectionId,
      this.config.issuer,
      this.config.clientId,
      this.config.resource,
      purpose,
    ]);
  }

  private audit(tx: Db, event: Event, actorId: string | null) {
    return tx.query(
      'INSERT INTO master_internal.mcp_authorization_audit(connection_id,actor_id,event) VALUES($1,$2,$3)',
      [this.connectionId, actorId, event],
    );
  }

  private async scoped<T>(
    actor: Actor,
    operation: (tx: Db) => Promise<T>,
    allowBlocked = false,
  ): Promise<T> {
    requireIsolatedMcpSimulation();
    const result = await this.db.transaction(async (tx) => {
      await tx.query(
        "SELECT set_config('app.user_id',$1,true),set_config('app.session_token_hash',$2,true)",
        [actor.user.id, digest(actor.sessionToken)],
      );
      await tx.exec('SET LOCAL ROLE master_app');
      const {
        rows: [integration],
      } = await tx.query<{ connection_status: string }>(
        'SELECT connection_status FROM master_internal.technical_integration_status()',
      );
      await tx.exec('SET LOCAL ROLE master_mcp_runtime');
      const {
        rows: [scope],
      } = await tx.query<{ allowed: boolean }>(
        'SELECT EXISTS(SELECT 1 FROM master_internal.integration_connections WHERE id=$1) AS allowed',
        [this.connectionId],
      );
      if (!scope.allowed) {
        await this.audit(tx, 'ACESSO_NEGADO', null);
        return { allowed: false } as const;
      }
      if (
        !allowBlocked &&
        !['NAO_CONFIGURADA', 'AGUARDANDO_HOMOLOGACAO'].includes(
          integration?.connection_status,
        )
      )
        throw new HttpError(409, 'Integração bloqueada.');
      return { allowed: true, value: await operation(tx) } as const;
    });
    if (!result.allowed) throw new HttpError(403, 'Acesso não autorizado.');
    return result.value;
  }

  async begin(actor: Actor) {
    const state = bytes();
    const verifier = bytes();
    const hash = digest(state);
    await this.scoped(actor, async (tx) => {
      const written = await tx.query(
        `INSERT INTO master_internal.mcp_oauth_attempts(connection_id,actor_id,session_hash,state_hash,verifier,expires_at)
         VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '5 minutes')
         ON CONFLICT (connection_id) DO UPDATE SET actor_id=excluded.actor_id,session_hash=excluded.session_hash,
           state_hash=excluded.state_hash,verifier=excluded.verifier,expires_at=excluded.expires_at,consumed=false
         WHERE NOT mcp_oauth_attempts.consumed OR mcp_oauth_attempts.expires_at<=clock_timestamp()
         RETURNING connection_id`,
        [
          this.connectionId,
          actor.user.id,
          digest(actor.sessionToken),
          hash,
          this.vault.seal(verifier, this.context(hash)),
        ],
      );
      if (!written.rows.length)
        throw new HttpError(409, 'Há uma autorização em processamento.');
      await this.audit(tx, 'INICIO', actor.user.id);
    });
    const url = new URL(this.config.authorizationEndpoint);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      state,
      code_challenge: challenge(verifier),
      code_challenge_method: 'S256',
      resource: this.config.resource,
    }).toString();
    return url;
  }

  private parseCallback(value: string) {
    try {
      if (value.length > 12000) return null;
      const callback = new URL(value);
      const query = new URLSearchParams(callback.search);
      for (const key of query.keys())
        if (
          !['state', 'code', 'iss', 'error', 'error_description'].includes(
            key,
          ) ||
          query.getAll(key).length !== 1
        )
          return null;
      callback.search = '';
      const state = query.get('state');
      const code = query.get('code');
      const denied = query.get('error');
      if (
        callback.href !== new URL(this.config.redirectUri).href ||
        query.get('iss') !== this.config.issuer ||
        !verifierSchema.safeParse(state).success ||
        (denied
          ? code !== null || denied !== 'access_denied'
          : !opaque.safeParse(code).success)
      )
        return null;
      return { state: state!, code, denied };
    } catch {
      return null;
    }
  }

  async complete(actor: Actor, callbackUrl: string) {
    const callback = this.parseCallback(callbackUrl);
    const stateHash = callback ? digest(callback.state) : '';
    const attempt = await this.scoped(actor, async (tx) => {
      const {
        rows: [candidate],
      } = callback
        ? await tx.query<Attempt>(
            `UPDATE master_internal.mcp_oauth_attempts SET consumed=true
         WHERE connection_id=$1 AND state_hash=$2 AND session_hash=$3 AND NOT consumed
           AND expires_at>clock_timestamp() RETURNING verifier,consumed`,
            [this.connectionId, stateHash, digest(actor.sessionToken)],
          )
        : { rows: [] };
      if (!candidate) await this.audit(tx, 'CALLBACK_INVALIDO', actor.user.id);
      if (candidate && callback?.denied) {
        await this.clearAttempt(tx, stateHash);
        await this.audit(tx, 'CANCELADA', actor.user.id);
      }
      return candidate;
    });
    if (!callback || !attempt) throw invalid();
    if (callback.denied) return { status: 'CANCELADA' } as const;
    let tokens;
    try {
      const verifier = this.vault.open(
        attempt.verifier,
        this.context(stateHash),
        verifierSchema,
      );
      tokens = await this.exchange({
        grant_type: 'authorization_code',
        code: callback.code!,
        redirect_uri: this.config.redirectUri,
        code_verifier: verifier,
      });
      if (!tokens.refresh_token) throw new Error();
    } catch {
      await this.scoped(actor, async (tx) => {
        await this.clearAttempt(tx, stateHash);
        await this.audit(tx, 'FALHA_AUTORIZACAO', actor.user.id);
      });
      throw new HttpError(400, 'A autorização simulada não pôde ser validada.');
    }
    const accepted = await this.scoped(actor, async (tx) => {
      if (!(await this.clearAttempt(tx, stateHash))) {
        await this.audit(tx, 'CALLBACK_INVALIDO', actor.user.id);
        return false;
      }
      const protectedValue = this.protect(tokens, tokens.refresh_token!);
      await tx.query(
        `INSERT INTO master_internal.mcp_credentials(connection_id,ciphertext,expires_at,status)
         VALUES($1,$2,clock_timestamp()+make_interval(secs=>$3),'AUTORIZADA')
         ON CONFLICT(connection_id) DO UPDATE SET ciphertext=excluded.ciphertext,expires_at=excluded.expires_at,
           status=excluded.status,refresh_id=NULL,refresh_until=NULL`,
        [this.connectionId, protectedValue, tokens.expires_in],
      );
      await this.audit(tx, 'AUTORIZADA_SIMULACAO', actor.user.id);
      return true;
    });
    if (!accepted) throw invalid();
    return { status: 'AUTORIZADA_SIMULACAO' } as const;
  }

  private async clearAttempt(tx: Db, stateHash: string) {
    const { rows } = await tx.query(
      `DELETE FROM master_internal.mcp_oauth_attempts
       WHERE connection_id=$1 AND state_hash=$2 AND consumed AND expires_at>clock_timestamp() RETURNING connection_id`,
      [this.connectionId, stateHash],
    );
    return rows.length !== 0;
  }

  private protect(tokens: z.infer<typeof grant>, refresh: string) {
    return this.vault.seal(
      {
        access: tokens.access_token,
        refresh,
        clientId: this.config.clientId,
        authorization: tokens.authorization,
      },
      this.context('credentials'),
    );
  }

  private async exchange(form: Record<string, string>) {
    const values = new URLSearchParams({
      ...form,
      client_id: this.config.clientId,
      resource: this.config.resource,
    });
    if (this.config.clientSecret)
      values.set('client_secret', this.config.clientSecret);
    const response = await fetch(localEndpoint(this.config.tokenEndpoint), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
      body: values,
    });
    try {
      if (
        !response.ok ||
        response.headers.get('content-type')?.split(';')[0] !==
          'application/json'
      )
        throw new Error();
      return grant.parse(JSON.parse(await readLimited(response)));
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  private async reauth(tx: Db, actor: Actor, event: Event = 'FALHA_RENOVACAO') {
    await tx.query(
      `UPDATE master_internal.mcp_credentials SET ciphertext=NULL,expires_at=NULL,
      refresh_id=NULL,refresh_until=NULL,status='REAUTENTICACAO' WHERE connection_id=$1`,
      [this.connectionId],
    );
    await this.audit(tx, event, actor.user.id);
  }

  private async usableToken(actor: Actor) {
    const id = randomUUID();
    const operation = await this.scoped(actor, async (tx) => {
      const {
        rows: [row],
      } = await tx.query<Credential & { fresh: boolean; refreshing: boolean }>(
        `SELECT *,expires_at>clock_timestamp()+interval '60 seconds' AS fresh,
          refresh_until>clock_timestamp() AS refreshing
          FROM master_internal.mcp_credentials WHERE connection_id=$1 FOR UPDATE`,
        [this.connectionId],
      );
      if (!row || row.status !== 'AUTORIZADA')
        return { status: 'REAUTH' } as const;
      if (row.refresh_id) {
        if (row.refreshing) return { status: 'BUSY' } as const;
        await this.reauth(tx, actor);
        return { status: 'REAUTH' } as const;
      }
      let tokens: StoredTokens;
      try {
        tokens = this.vault.open(
          row.ciphertext,
          this.context('credentials'),
          storedTokens,
        );
        if (tokens.clientId !== this.config.clientId) throw new Error();
      } catch {
        await this.reauth(tx, actor);
        return { status: 'REAUTH' } as const;
      }
      if (row.fresh)
        return {
          status: 'OK',
          access: tokens.access,
          generation: schemaFingerprint(row.ciphertext),
        } as const;
      await tx.query(
        `UPDATE master_internal.mcp_credentials SET refresh_id=$2,
        refresh_until=clock_timestamp()+interval '15 seconds' WHERE connection_id=$1`,
        [this.connectionId, id],
      );
      return { status: 'RENEW', refresh: tokens.refresh } as const;
    });
    if (operation.status === 'OK') return operation;
    if (operation.status === 'BUSY')
      throw new HttpError(409, 'Renovação em andamento.');
    if (operation.status === 'REAUTH') throw reauthorize();
    let renewed:
      | Awaited<ReturnType<LocalMcpAuthorization['exchange']>>
      | undefined;
    try {
      renewed = await this.exchange({
        grant_type: 'refresh_token',
        refresh_token: operation.refresh,
      });
      if (!renewed.refresh_token || renewed.refresh_token === operation.refresh)
        renewed = undefined;
    } catch {
      /* A rejeição ou resposta ambígua requer nova autorização. */
    }
    const applied = await this.scoped(actor, async (tx) => {
      const {
        rows: [current],
      } = await tx.query<{ refresh_id: string | null; valid: boolean }>(
        'SELECT refresh_id,refresh_until>clock_timestamp() AS valid FROM master_internal.mcp_credentials WHERE connection_id=$1 FOR UPDATE',
        [this.connectionId],
      );
      if (current?.refresh_id !== id) return false;
      if (!renewed || !current.valid) {
        await this.reauth(tx, actor);
        return false;
      }
      const protectedValue = this.protect(renewed, renewed.refresh_token!);
      await tx.query(
        `UPDATE master_internal.mcp_credentials SET ciphertext=$2,expires_at=clock_timestamp()+make_interval(secs=>$3),
        refresh_id=NULL,refresh_until=NULL WHERE connection_id=$1`,
        [this.connectionId, protectedValue, renewed.expires_in],
      );
      await this.audit(tx, 'RENOVADA_SIMULACAO', actor.user.id);
      return schemaFingerprint(protectedValue);
    }).catch((error) => {
      // A reserved refresh is never retried after an uncertain persistence result.
      if (error instanceof HttpError) throw error;
      throw reauthorize();
    });
    if (!applied || !renewed) throw reauthorize();
    return { access: renewed.access_token, generation: applied };
  }

  private async validateGeneration(
    actor: Actor,
    generation: string,
    rejected = false,
  ) {
    const valid = await this.scoped(actor, async (tx) => {
      const {
        rows: [row],
      } = await tx.query<Credential & { fresh: boolean }>(
        `SELECT *,expires_at>clock_timestamp() AS fresh FROM master_internal.mcp_credentials
         WHERE connection_id=$1 FOR UPDATE`,
        [this.connectionId],
      );
      if (
        !row ||
        row.status !== 'AUTORIZADA' ||
        row.refresh_id ||
        schemaFingerprint(row.ciphertext) !== generation
      )
        return false;
      if (rejected) {
        await this.reauth(tx, actor, 'FALHA_AUTORIZACAO');
        return false;
      }
      return row.fresh;
    });
    if (!valid) throw reauthorize();
  }

  private async authorizedRequest<T>(
    actor: Actor,
    request: (access: string) => Promise<T>,
  ) {
    const { access, generation } = await this.usableToken(actor);
    await this.validateGeneration(actor, generation);
    let result: T;
    try {
      result = await request(access);
    } catch (error) {
      if (error instanceof McpAuthorizationRejected)
        await this.validateGeneration(actor, generation, true);
      throw error;
    }
    await this.validateGeneration(actor, generation);
    return result;
  }

  async catalog(actor: Actor) {
    return this.authorizedRequest(actor, (access) =>
      listLocalMcpCatalog(this.config.resource, access),
    );
  }

  async rehearseTools(actor: Actor, fixture: unknown) {
    return this.authorizedRequest(actor, (access) =>
      rehearseLocalMcpTools(this.config.resource, access, fixture),
    );
  }

  async diagnostics(actor: Actor) {
    return this.scoped(
      actor,
      async (tx) => {
        const {
          rows: [row],
        } = await tx.query<{
          status: Credential['status'];
          expired: boolean;
          reserved: boolean;
          reservationExpired: boolean;
        }>(
          `SELECT status,coalesce(expires_at<=clock_timestamp(),false) AS expired,
         refresh_id IS NOT NULL AS reserved,coalesce(refresh_until<=clock_timestamp(),false) AS "reservationExpired"
         FROM master_internal.mcp_credentials WHERE connection_id=$1`,
          [this.connectionId],
        );
        return (
          row ?? {
            status: 'NAO_AUTORIZADA' as const,
            expired: false,
            reserved: false,
            reservationExpired: false,
          }
        );
      },
      true,
    );
  }

  async disconnect(actor: Actor) {
    await this.scoped(
      actor,
      async (tx) => {
        await tx.query(
          'DELETE FROM master_internal.mcp_oauth_attempts WHERE connection_id=$1',
          [this.connectionId],
        );
        await tx.query(
          `INSERT INTO master_internal.mcp_credentials(connection_id,status) VALUES($1,'DESCONECTADA_LOCAL')
        ON CONFLICT(connection_id) DO UPDATE SET status='DESCONECTADA_LOCAL',ciphertext=NULL,expires_at=NULL,refresh_id=NULL,refresh_until=NULL`,
          [this.connectionId],
        );
        await this.audit(tx, 'DESCONECTADA_LOCAL', actor.user.id);
      },
      true,
    );
    return {
      status: 'DESCONECTADA_LOCAL',
      remoteRevocation: 'NAO_SOLICITADA',
    } as const;
  }

  async denyTool(actor: Actor) {
    await this.scoped(actor, (tx) =>
      this.audit(tx, 'FERRAMENTA_BLOQUEADA', actor.user.id),
    );
    throw new HttpError(403, 'Nenhuma ferramenta MCP está autorizada.');
  }
}
