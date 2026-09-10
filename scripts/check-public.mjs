// Explicit opt-in: exercises real HTTPS endpoints using fictitious demo data.
import assert from 'node:assert/strict';
const base = process.env.TEST_PUBLIC_URL;
if (
  !base ||
  (!base.startsWith('https://') && !/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
)
  throw new Error(
    'Defina TEST_PUBLIC_URL com HTTPS ou servidor local 127.0.0.1.',
  );
const password = process.env.TEST_DEMO_PASSWORD;
if (!password) throw new Error('Defina TEST_DEMO_PASSWORD.');
const sessions = [];
let checks = 0;
async function request(
  route,
  { session, method = 'GET', body, expected = 200, origin = base } = {},
) {
  const response = await fetch(base + route, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(45000),
    headers: {
      Origin: origin,
      ...(session ? { Cookie: session.cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal(
    response.status,
    expected,
    `${method} ${route}: esperado ${expected}, recebido ${response.status}`,
  );
  checks++;
  return response;
}
async function login(name) {
  const response = await request('/api/auth/login', {
    method: 'POST',
    body: { email: `${name}@demo.master.local`, password, remember: false },
  });
  const raw = response.headers.get('set-cookie');
  assert(
    raw?.includes('HttpOnly') &&
      (!base.startsWith('https://') || raw.includes('Secure')),
    'Cookie deve ser HttpOnly e Secure em HTTPS',
  );
  const data = await response.json();
  assert.equal(data.redirect, name === 'georginia' ? '/painel' : '/inicio');
  const session = { cookie: raw.split(';')[0] };
  sessions.push(session);
  session.user = await (await request('/api/auth/me', { session })).json();
  return session;
}
try {
  await request('/');
  await request('/api/auth/me', { expected: 401 });
  const admin = await login('georginia'),
    seller = await login('carlos'),
    other = await login('maria');
  assert(
    admin.user.demo && seller.user.demo && other.user.demo,
    'Este teste exige contas DEMO.',
  );
  assert.equal(admin.user.role, 'ADMIN');
  assert.equal(seller.user.role, 'VENDEDOR');
  for (const route of [
    '/painel',
    '/agenda',
    '/quadro',
    '/equipe',
    '/convites',
    '/relatorios',
    '/configuracoes',
  ])
    await request(route, { session: admin });
  const all = await (
    await request('/api/appointments', { session: admin })
  ).json();
  const mine = await (
    await request('/api/appointments', { session: seller })
  ).json();
  assert(all.length >= 30 && mine.length > 0);
  assert(mine.every((a) => a.owner_id === seller.user.id));
  const foreign = all.find((a) => a.owner_id !== seller.user.id);
  assert(foreign);
  await request(`/api/appointments/${foreign.id}`, {
    session: seller,
    expected: 404,
  });
  await request('/api/team', {
    session: seller,
    method: 'POST',
    body: {},
    expected: 403,
  });
  for (const route of ['/api/team', '/api/invitations'])
    await request(route, { session: seller, expected: 403 });
  for (const route of ['/painel', '/equipe', '/convites']) {
    const response = await request(route, { session: seller, expected: 307 });
    assert.equal(response.headers.get('location'), '/inicio');
  }
  for (const route of [
    '/inicio',
    '/agenda',
    '/quadro',
    '/relatorios',
    '/configuracoes',
  ])
    await request(route, { session: seller });
  const otherArea = await (
    await request('/api/appointments?category=Batizado', { session: seller })
  ).json();
  assert.equal(otherArea.length, 0);
  const privateReport = await (
    await request('/api/reports/csv', { session: seller })
  ).text();
  assert(!privateReport.includes('Batizado'));
  await request('/api/appointments', {
    session: seller,
    method: 'POST',
    body: {},
    origin: 'https://example.invalid',
    expected: 403,
  });
  const input = {
    client: 'DEMO · Verificação dos fluxos',
    category: 'Casamento',
    type: 'Tarefa',
    starts_at: '2026-09-14T18:00:00-03:00',
    ends_at: '2026-09-14T18:30:00-03:00',
    owner_id: seller.user.id,
    phone: '11999990000',
    location: 'Master · teste',
    link: 'https://meet.google.com/abc-defg-hij',
    notes: 'Registro fictício do teste de persistência e permissões.',
    status: 'PENDENTE',
    reminder_minutes: [15, 30],
  };
  await request('/api/appointments', {
    session: admin,
    method: 'POST',
    body: {
      ...input,
      owner_id: other.user.id,
      starts_at: '2026-09-15T18:00:00-03:00',
      ends_at: '2026-09-15T18:30:00-03:00',
    },
    expected: 400,
  });
  await request('/api/appointments?status=FORJADO', {
    session: admin,
    expected: 400,
  });
  const created = await (
    await request('/api/appointments', {
      session: seller,
      method: 'POST',
      body: input,
    })
  ).json();
  for (const field of ['phone', 'location', 'link', 'notes', 'category'])
    assert.equal(created[field], input[field]);
  assert.deepEqual(created.reminder_minutes, [15, 30]);
  await request('/api/appointments', {
    session: seller,
    method: 'POST',
    body: { ...input, override_conflict: true },
    expected: 409,
  });
  await request(`/api/appointments/${created.id}`, {
    session: seller,
    method: 'PUT',
    body: { ...input, version: created.version, location: 'Master · editado' },
  });
  await request(`/api/appointments/${created.id}`, {
    session: other,
    expected: 404,
  });
  await request(`/api/appointments/${created.id}/status`, {
    session: seller,
    method: 'PATCH',
    body: { status: 'NAO_REALIZADA', reason: '', version: created.version + 1 },
    expected: 400,
  });
  await request(`/api/appointments/${created.id}/status`, {
    session: seller,
    method: 'PATCH',
    body: { status: 'CANCELADA', reason: ' ', version: created.version + 1 },
    expected: 400,
  });
  const done = await (
    await request(`/api/appointments/${created.id}/status`, {
      session: seller,
      method: 'PATCH',
      body: { status: 'REALIZADA', reason: '', version: created.version + 1 },
    })
  ).json();
  assert.equal(done.status, 'REALIZADA');
  const persisted = await (
    await request(`/api/appointments/${created.id}`, { session: admin })
  ).json();
  assert.equal(persisted.appointment.status, 'REALIZADA');
  assert.equal(persisted.appointment.location, 'Master · editado');
  assert(persisted.history.length >= 3);
  const filtered = await (
    await request(
      `/api/appointments?category=Casamento&owner=${seller.user.id}&from=2026-09-14&to=2026-09-15&q=Verificação`,
      { session: seller },
    )
  ).json();
  assert(filtered.some((a) => a.id === created.id));
  assert(
    filtered.every(
      (a) => a.owner_id === seller.user.id && a.category === 'Casamento',
    ),
  );
  await request('/api/reports/csv', { session: admin });
  await invitationChecks(admin, seller);
  console.log(
    `OK: ${checks} verificações HTTP; login ADMIN/VENDEDOR, páginas, criação, persistência, histórico, RLS, motivo, CSV e origem.`,
  );
} finally {
  for (const session of sessions) {
    await request('/api/auth/logout', { session, method: 'POST', body: {} });
    await request('/api/auth/me', { session, expected: 401 });
  }
  console.log('Logout e revogação de todas as sessões de teste: OK.');
}

async function invitationChecks(admin, seller) {
  const stamp = Date.now();
  for (const role of ['ADMIN', 'VENDEDOR']) {
    const identity = {
      name: 'DEMO QA · Convite ' + role,
      phone: '11999999999',
      email: 'qa-' + role.toLowerCase() + '-' + stamp + '@test.invalid',
      role,
      commercial_area: role === 'VENDEDOR' ? 'CASAMENTO' : null,
    };
    const created = await (
      await request('/api/invitations', {
        session: admin,
        method: 'POST',
        body: identity,
      })
    ).json();
    let code = new URLSearchParams(new URL(created.url).hash.slice(1)).get(
      'token',
    );
    await request('/api/auth/activate', {
      method: 'POST',
      body: {
        email: identity.email,
        token: code,
        password,
        confirmation: password,
        role: 'ADMIN',
      },
      expected: 400,
    });
    await request('/api/auth/invitation', {
      method: 'POST',
      body: { email: 'nao-convidado@test.invalid', token: code },
      expected: 400,
    });
    await request('/api/invitations/' + created.id + '/resend', {
      session: seller,
      method: 'POST',
      body: {},
      expected: 403,
    });
    const resent = await (
      await request('/api/invitations/' + created.id + '/resend', {
        session: admin,
        method: 'POST',
        body: {},
      })
    ).json();
    await request('/api/auth/invitation', {
      method: 'POST',
      body: { email: identity.email, token: code },
      expected: 400,
    });
    code = new URLSearchParams(new URL(resent.url).hash.slice(1)).get('token');
    await request('/api/auth/invitation', {
      method: 'POST',
      body: { email: identity.email, token: code },
    });
    await request('/api/auth/activate', {
      method: 'POST',
      body: {
        email: identity.email,
        token: code,
        password,
        confirmation: password,
      },
    });
    await request('/api/auth/activate', {
      method: 'POST',
      body: {
        email: identity.email,
        token: code,
        password,
        confirmation: password,
      },
      expected: 400,
    });
    const signed = await request('/api/auth/login', {
      method: 'POST',
      body: { email: identity.email, password },
    });
    const result = await signed.json();
    assert.equal(result.redirect, role === 'ADMIN' ? '/painel' : '/inicio');
    const session = { cookie: signed.headers.get('set-cookie').split(';')[0] };
    sessions.push(session);
    const profile = await (await request('/api/auth/me', { session })).json();
    assert.equal(profile.role, role);
    assert(profile.last_login_at);
    const edit = { ...identity, status: 'ATIVO', confirmed: true };
    await request('/api/team/' + profile.id, {
      session: admin,
      method: 'PUT',
      body: {
        ...edit,
        role: role === 'ADMIN' ? 'VENDEDOR' : 'ADMIN',
        commercial_area: role === 'ADMIN' ? 'BATIZADO' : null,
      },
    });
    await request('/api/auth/me', { session, expected: 401 });
    await request('/api/team/' + profile.id, {
      session: admin,
      method: 'PUT',
      body: {
        ...edit,
        role: 'VENDEDOR',
        commercial_area: 'BATIZADO',
        status: 'DESATIVADO',
      },
    });
    await request('/api/auth/login', {
      method: 'POST',
      body: { email: identity.email, password },
      expected: 401,
    });
    const history = await (
      await request('/api/team/' + profile.id + '/history', { session: admin })
    ).json();
    assert(history.length >= 5);
    assert(!JSON.stringify(history).includes(password));
  }
  // Last-admin protection is tested against isolated fixtures in security.test.ts.
}
