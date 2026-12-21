import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { bindLeadRefresh, createLeadRefresh } from '../lib/lead-refresh';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

void test('atualização elimina dados e autorização da confirmação e ignora respostas antigas', async () => {
  const responses = [
    deferred<string>(),
    deferred<string>(),
    deferred<string>(),
  ];
  const signals: AbortSignal[] = [];
  const request = createLeadRefresh<string>(
    (signal) => responses[signals.push(signal) - 1].promise,
  );
  const first = request.refresh();
  responses[0].resolve('primeiro');
  await first;
  const ready = request.getSnapshot();
  assert.equal(ready.status, 'ready');
  assert.ok(request.isCurrent(ready.lease));
  const second = request.refresh();
  assert.deepEqual(request.getSnapshot(), { status: 'loading' });
  assert.equal(request.isCurrent(ready.lease), false);
  const third = request.refresh();
  assert.equal(signals[1].aborted, true);
  responses[2].resolve('novo');
  await third;
  responses[1].resolve('antigo');
  await second;
  const current = request.getSnapshot();
  assert.equal(current.status, 'ready');
  assert.equal(current.data, 'novo');
  request.clear();
  assert.equal(request.isCurrent(current.lease), false);
});

void test('timeout, falha e resposta tardia não preservam dados', async () => {
  const first = deferred<string>();
  const second = deferred<string>();
  let count = 0;
  let signal: AbortSignal | undefined;
  const request = createLeadRefresh<string>((s) => {
    signal = s;
    return (count++ === 0 ? first : second).promise;
  }, 15);
  const delayed = request.refresh();
  await delay(40);
  assert.equal(signal?.aborted, true);
  assert.equal(request.getSnapshot().status, 'error');
  first.resolve('tarde');
  await delayed;
  assert.equal(request.getSnapshot().status, 'error');
  const failing = request.refresh();
  second.reject(new Error('Sessão inválida'));
  await failing;
  assert.deepEqual(request.getSnapshot(), {
    status: 'error',
    error: 'Sessão inválida',
  });
});

void test('ocultar, offline, pagehide e pageshow invalidam o resultado e revalidam a sessão', async () => {
  const browser = new EventTarget();
  const page = Object.assign(new EventTarget(), {
    visibilityState: 'visible' as DocumentVisibilityState,
  });
  let online = true;
  let calls = 0;
  const request = createLeadRefresh(async () => ++calls);
  const dispose = bindLeadRefresh(request, browser, page, () => online, 20);
  try {
    await delay(0);
    assert.equal(request.getSnapshot().status, 'ready');
    page.visibilityState = 'hidden';
    page.dispatchEvent(new Event('visibilitychange'));
    assert.equal(request.getSnapshot().status, 'loading');
    const hiddenCalls = calls;
    await delay(35);
    assert.equal(calls, hiddenCalls);
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    await delay(0);
    assert.ok(calls > hiddenCalls);
    online = false;
    browser.dispatchEvent(new Event('offline'));
    assert.equal(request.getSnapshot().status, 'error');
    const offlineCalls = calls;
    await delay(35);
    assert.equal(calls, offlineCalls);
    online = true;
    browser.dispatchEvent(new Event('online'));
    await delay(0);
    assert.equal(request.getSnapshot().status, 'ready');
    browser.dispatchEvent(new Event('pagehide'));
    assert.equal(request.getSnapshot().status, 'loading');
    const hiddenPageCalls = calls;
    await delay(35);
    assert.equal(calls, hiddenPageCalls);
    browser.dispatchEvent(new Event('pageshow'));
    assert.equal(request.getSnapshot().status, 'loading');
    await delay(0);
    assert.ok(calls > hiddenPageCalls);
    const beforePoll = calls;
    await delay(35);
    assert.ok(calls > beforePoll);
  } finally {
    dispose();
  }
  assert.equal(request.getSnapshot().status, 'loading');
});
