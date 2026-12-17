import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  acceptCallback,
  compareHistoricCatalog,
  corporateMcp,
  isCorporateDestination,
  issuer,
  makeAttempt,
  registration,
  tokenEndpoint,
} from '../lib/server/mcp-homologation';
import { schemaFingerprint } from '../lib/server/mcp-local-transport';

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
    { encoding: 'utf8', timeout: 5000 },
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
