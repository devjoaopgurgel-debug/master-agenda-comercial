import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  acceptCallback,
  compareHistoricCatalog,
  corporateDiagnostic,
  corporateMcp,
  isCorporateDestination,
  issuer,
  makeAttempt,
  readCorporateOAuthResponse,
  registeredClientId,
  registration,
  tokenEndpoint,
} from '../lib/server/mcp-homologation';
import { schemaFingerprint } from '../lib/server/mcp-local-transport';

void test('diagnóstico OAuth diferencia HTTP, formato, JSON e validação sem imprimir a resposta', async () => {
  const sensitive = 'segredo-ficticio-que-nao-deve-aparecer';
  for (const [status, type, reason] of [
    [429, 'application/json', 'HTTP (HTTP 429)'],
    [201, 'text/html', 'FORMATO (HTTP 201)'],
    [201, 'application/json', 'JSON (HTTP 201)'],
  ] as const) {
    await assert.rejects(
      readCorporateOAuthResponse(
        new Response(sensitive, { status, headers: { 'content-type': type } }),
      ),
      (error: unknown) => corporateDiagnostic(error) === reason,
    );
  }
  const redirect = 'http://127.0.0.1:38900/callback';
  const payload = {
    client_id: 'cliente-ficticio',
    token_endpoint_auth_method: 'none',
    redirect_uris: [redirect],
  };
  const parsed = await readCorporateOAuthResponse(
    new Response(JSON.stringify(payload), {
      status: 201,
      headers: { 'content-type': 'Application/JSON; charset=utf-8' },
    }),
  );
  assert.equal(registeredClientId(parsed, redirect), 'cliente-ficticio');
  assert.throws(
    () => registeredClientId(payload, redirect.replace('38900', '50000')),
    (error: unknown) => corporateDiagnostic(error) === 'CALLBACK_DIVERGENTE',
  );
  for (const invalid of [
    { ...payload, client_secret: sensitive },
    { client_id: sensitive },
    {
      ...payload,
      grant_types: ['authorization_code', 'refresh_token'],
    },
  ]) {
    assert.throws(
      () => registeredClientId(invalid, redirect),
      (error: unknown) => corporateDiagnostic(error) === 'SCHEMA_REGISTRO',
    );
  }
  assert.equal(corporateDiagnostic(new Error(sensitive)), 'SEM_DIAGNOSTICO');
});

void test('sessão supervisionada bloqueia URLs e métodos fora do protocolo aprovado', () => {
  assert.ok(isCorporateDestination(registration, 'POST'));
  assert.ok(isCorporateDestination(tokenEndpoint, 'POST'));
  assert.ok(isCorporateDestination(corporateMcp, 'DELETE'));
  for (const url of [
    corporateMcp + '?redirect=external',
    corporateMcp + '/',
    corporateMcp.replace('https:', 'http:'),
    corporateMcp.replace('.com.br', '.com.br.example.test'),
    issuer + '/o/revoke/',
    issuer + '/o/token/extra',
  ]) {
    assert.equal(isCorporateDestination(url, 'POST'), false);
  }
  assert.equal(isCorporateDestination(corporateMcp, 'GET'), false);
  assert.equal(isCorporateDestination(registration, 'DELETE'), false);
  const unconfirmed = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/homologate-mcp-corporate.ts'],
    { encoding: 'utf8', timeout: 20000 },
  );
  assert.equal(unconfirmed.status, 1);
  assert.match(unconfirmed.stderr, /Nenhum registro iniciado/);
});
void test('callback literal usa PKCE S256 e impede troca de emissor, replay e expiração', () => {
  const uri = 'http://127.0.0.1:38900/callback';
  const attempt = makeAttempt(1000);
  const valid =
    uri +
    '?' +
    new URLSearchParams({
      code: 'codigo-ficticio',
      state: attempt.state,
      iss: issuer,
    });
  assert.match(attempt.challenge, /^[\w-]{43}$/);
  assert.notEqual(attempt.challenge, attempt.verifier);
  assert.throws(() =>
    acceptCallback(attempt, valid.replace(':38900', ':38901'), uri, 1001),
  );
  assert.throws(() =>
    acceptCallback(
      attempt,
      valid.replace(encodeURIComponent(issuer), 'https%3A%2F%2Fexample.test'),
      uri,
      1001,
    ),
  );
  assert.throws(() =>
    acceptCallback(attempt, valid + '&state=duplicado', uri, 1001),
  );
  assert.throws(() => acceptCallback(attempt, valid, uri, 301000));
  assert.deepEqual(acceptCallback(attempt, valid, uri, 1001), {
    code: 'codigo-ficticio',
    issuerReturned: true,
  });
  assert.throws(() => acceptCallback(attempt, valid, uri, 1001));
});
void test('comparação identifica inclusão, remoção, schema e classificação sem expor conteúdo', () => {
  const baseline = {
    tools: [
      { name: 'retirada', inputSchema: { type: 'object' } },
      {
        name: 'permanece',
        inputSchema: { type: 'object' },
        annotations: { readOnlyHint: true },
      },
      { name: 'alterada', inputSchema: { type: 'object' } },
    ],
  };
  const original = schemaFingerprint({
    input: { type: 'object' },
    output: null,
  });
  const result = compareHistoricCatalog(baseline, [
    { name: 'nova', schema: original, readOnly: true },
    { name: 'permanece', schema: original, readOnly: false },
    {
      name: 'alterada',
      schema: schemaFingerprint({
        input: { type: 'object', properties: { x: { type: 'string' } } },
        output: null,
      }),
      readOnly: null,
    },
  ]);
  assert.deepEqual(result, {
    previousCount: 3,
    count: 3,
    added: ['nova'],
    removed: ['retirada'],
    changedSchemas: ['alterada'],
    changedReadOnlyHints: ['permanece'],
  });
  assert.equal(
    schemaFingerprint({ b: 2, a: 1 }),
    schemaFingerprint({ a: 1, b: 2 }),
  );
});
