import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  acceptCallback,
  authorize,
  clientName,
  compareHistoricCatalog,
  corporateJson,
  corporateMcp,
  corporateRequest,
  makeAttempt,
  registration,
  tokenEndpoint,
} from '../lib/server/mcp-homologation';
import { collectMcpCatalog } from '../lib/server/mcp-local-transport';
import { McpVault, type Sealed } from '../lib/server/mcp-crypto';

const formContent = 'application/x-www-form-urlencoded';
const labToken = z.object({
  access_token: z.string().regex(/^[\x21-\x7e]{1,8192}$/),
  refresh_token: z
    .string()
    .regex(/^[\x21-\x7e]{1,8192}$/)
    .optional(),
  token_type: z.string().regex(/^bearer$/i),
  expires_in: z
    .number()
    .int()
    .min(1)
    .max(86400 * 90),
  scope: z.literal('company_admin').optional(),
  company_id: z.union([z.literal(210917), z.literal('210917')]).optional(),
  company: z.union([z.literal(210917), z.literal('210917')]).optional(),
  mode: z.literal('read').optional(),
  authorization: z
    .object({ company: z.literal('210917'), mode: z.literal('read') })
    .optional(),
});
const clientResponse = z.object({
  client_id: z.string().regex(/^[\x21-\x7e]{1,512}$/),
  token_endpoint_auth_method: z.literal('none'),
  redirect_uris: z.array(z.string()).length(1),
  grant_types: z.tuple([z.literal('authorization_code')]).optional(),
  response_types: z.tuple([z.literal('code')]).optional(),
  scope: z.literal('company_admin').optional(),
  client_secret: z.undefined().optional(),
});

async function main() {
  const [flag, baselineFile] = process.argv.slice(2);
  if (flag !== '--supervisionado' || !baselineFile || !process.stdin.isTTY)
    throw new Error(
      'Inicie o roteiro interativo apenas após autorização expressa para registro.',
    );
  const baseline: unknown = JSON.parse(await readFile(baselineFile, 'utf8'));
  if (compareHistoricCatalog(baseline, []).previousCount !== 64)
    throw new Error('Referência da Missão 07 incompatível.');
  const input = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let server: ReturnType<typeof createServer> | undefined;
  let encrypted: Sealed | undefined;
  let vault: McpVault | undefined;
  let phase = 'confirmação do registro';
  const abort = new AbortController();
  const onClose = () => abort.abort();
  input.once('close', onClose);
  const question = (label: string) =>
    input.question(label, {
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(300_000)]),
    });
  try {
    console.log(
      clientName + ' | companhia 210917 | Somente leitura | catálogo apenas',
    );
    if (
      (await question(
        'Digite REGISTRAR CLIENTE após a confirmação de João: ',
      )) !== 'REGISTRAR CLIENTE'
    )
      return;
    const browserProof = randomBytes(32).toString('base64url');
    let origin = '';
    let redirectUri = '';
    let attempt: ReturnType<typeof makeAttempt> | undefined;
    const authorizationUrl = new URL(authorize);
    let incoming: ReturnType<typeof acceptCallback> | undefined;
    let invalidReturn = false;
    server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      );
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      try {
        if (
          req.method !== 'GET' ||
          req.headers.host !== new URL(origin).host ||
          !req.url?.startsWith('/') ||
          req.url.startsWith('//')
        ) {
          res.writeHead(404).end();
          return;
        }
        const url = new URL(req.url, origin);
        if (
          url.pathname === '/iniciar' &&
          authorizationUrl &&
          !url.search &&
          attempt &&
          Date.now() < attempt.expires &&
          !attempt.used
        ) {
          res
            .writeHead(303, {
              Location: authorizationUrl.href,
              'Set-Cookie':
                'mcp_homologacao=' +
                browserProof +
                '; Path=/callback; HttpOnly; SameSite=Lax; Max-Age=300',
            })
            .end();
          return;
        }
        if (
          url.pathname === '/callback' &&
          attempt &&
          !incoming &&
          !invalidReturn
        ) {
          try {
            if (
              !(req.headers.cookie ?? '')
                .split(/; */)
                .includes('mcp_homologacao=' + browserProof)
            )
              throw new Error();
            incoming = acceptCallback(attempt, url.href, redirectUri);
          } catch {
            invalidReturn = true;
          }
          res
            .writeHead(303, {
              Location: '/resultado',
              'Set-Cookie':
                'mcp_homologacao=; Path=/callback; HttpOnly; SameSite=Lax; Max-Age=0',
            })
            .end();
          return;
        }
        if (url.pathname === '/resultado') {
          res.end(
            invalidReturn
              ? 'Retorno recusado. Consulte o operador.'
              : 'Retorno recebido. Volte ao operador.',
          );
          return;
        }
        res.writeHead(404).end();
      } catch {
        res.writeHead(400).end();
      }
    });
    phase = 'abertura do callback local';
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    redirectUri = origin + '/callback';

    phase = 'registro experimental';
    const registered = clientResponse.parse(
      await corporateJson(
        registration,
        JSON.stringify({
          client_name: clientName,
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code'],
          response_types: ['code'],
        }),
        'application/json',
      ),
    );
    if (registered.redirect_uris[0] !== redirectUri) throw new Error();
    console.log('Registro aceito. Callback literal: ' + redirectUri);
    attempt = makeAttempt();
    authorizationUrl.search = new URLSearchParams({
      response_type: 'code',
      client_id: registered.client_id,
      redirect_uri: redirectUri,
      state: attempt.state,
      code_challenge: attempt.challenge,
      code_challenge_method: 'S256',
      resource: corporateMcp,
      scope: 'company_admin',
    }).toString();
    phase = 'consentimento corporativo';
    console.log(
      'Abra ' +
        origin +
        '/iniciar no navegador corporativo. Pare na tela de consentimento.',
    );
    if (
      (await question(
        'Após João conferir 210917 e Somente leitura e aprovar o consentimento, aguarde o retorno do navegador e digite CONSENTIMENTO CONFIRMADO: ',
      )) !== 'CONSENTIMENTO CONFIRMADO'
    )
      return;
    if (
      !incoming ||
      invalidReturn ||
      Date.now() >= attempt.expires ||
      !incoming.issuerReturned
    ) {
      console.error(
        'Retorno não pode ser usado. A troca de código exige emissor confirmado no callback.',
      );
      process.exitCode = 1;
      return;
    }
    phase = 'troca do código';
    let grant: z.infer<typeof labToken> | undefined = labToken.parse(
      await corporateJson(
        tokenEndpoint,
        new URLSearchParams({
          grant_type: 'authorization_code',
          code: incoming.code,
          client_id: registered.client_id,
          redirect_uri: redirectUri,
          code_verifier: attempt.verifier,
          resource: corporateMcp,
        }).toString(),
        formContent,
      ),
    );
    incoming = undefined;
    attempt = undefined;
    vault = new McpVault(
      'ephemeral',
      new Map([['ephemeral', randomBytes(32)]]),
    );
    const context = JSON.stringify([
      '05B.2',
      registered.client_id,
      corporateMcp,
      redirectUri,
    ]);
    const modeEvidence =
      grant.authorization?.mode === 'read'
        ? 'declaração do endpoint, sem semântica homologada'
        : 'não retornada';
    const companyEvidence =
      grant.company_id !== undefined ||
      grant.company !== undefined ||
      grant.authorization
        ? 'identificador retornado pelo endpoint'
        : 'não retornada';
    const scopeEvidence = grant.scope
      ? 'company_admin retornado'
      : 'escopo omitido na resposta';
    const expiry = Date.now() + grant.expires_in * 1000;
    const hasRefresh = grant.refresh_token !== undefined;
    encrypted = vault.seal(grant, context);
    grant = undefined;
    console.log(
      'Credenciais recebidas e seladas no processo. Evidência da companhia: ' +
        companyEvidence +
        '. Evidência da modalidade: ' +
        modeEvidence +
        '. Escopo: ' +
        scopeEvidence +
        '.',
    );
    phase = 'catálogo MCP';
    if (Date.now() + 30000 >= expiry) throw new Error();
    const catalog = await collectMcpCatalog(
      (init) => corporateRequest(corporateMcp, init),
      vault.open(encrypted, context, labToken).access_token,
      20000,
      abort.signal,
    );
    console.log(
      JSON.stringify(
        {
          phase: '05B.2',
          at: new Date().toISOString(),
          name: clientName,
          callback: redirectUri,
          companyConsent: '210917',
          modeConsent: 'Somente leitura',
          companyEvidence,
          modeEvidence,
          scopeEvidence,
          version: catalog.version,
          pages: catalog.pages,
          closed: catalog.closed,
          hasRefresh,
          compare: compareHistoricCatalog(baseline, catalog.tools),
          relevantNames: catalog.tools
            .map((tool) => tool.name)
            .filter((name) => /assign|department|event|close/i.test(name)),
          commercialProcessingApproved: false,
          toolsCalled: 0,
          renewed: false,
        },
        null,
        2,
      ),
    );
    phase = 'destino das credenciais';
    // The isolated runner has no persistence. If supervision closes or the deadline expires, it discards the envelope.
    const decision = await question(
      'Cofre temporário em memória. Digite REMOVER para descartar localmente. Revogação e retenção além desta sessão exigem decisão separada: ',
    );
    if (decision !== 'REMOVER') {
      console.log(
        'Cofre mantido apenas durante a janela da decisão. Digite REMOVER para concluir.',
      );
      await question('Aguardando decisão explícita de encerramento: ');
    }
  } catch {
    console.error(
      'Etapa interrompida em ' +
        phase +
        '. Nenhum segredo ou resposta bruta foi registrado.',
    );
    process.exitCode = 1;
  } finally {
    if (encrypted)
      console.log('Material local descartado. Revogação remota não executada.');
    encrypted = undefined;
    vault = undefined;
    input.close();
    server?.closeAllConnections();
    server?.close();
  }
}
try {
  await main();
} catch {
  console.error(
    'Pré-requisitos da sessão supervisionada não atendidos. Nenhum registro iniciado.',
  );
  process.exitCode = 1;
}
