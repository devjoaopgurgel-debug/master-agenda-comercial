'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Brand } from './brand';
import { api } from './shared';
import { AREA_LABEL, type Profile } from '@/lib/domain';
export function Activation() {
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [person, setPerson] = useState<Pick<
    Profile,
    'name' | 'role' | 'commercial_area'
  > | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get(
      'token',
    );
    if (value) {
      queueMicrotask(() => setToken(value));
      window.history.replaceState(null, '', '/ativar');
    }
  }, []);
  function code(value: string) {
    try {
      return (
        new URLSearchParams(new URL(value).hash.slice(1)).get('token') || value
      );
    } catch {
      return value.trim();
    }
  }
  return (
    <main className="activation-page">
      <section className="panel activation-card">
        <Brand small />
        <span className="eyebrow">ACESSO À EQUIPE MASTER</span>
        <h1>Criar / definir senha</h1>
        {done ? (
          <>
            <output className="alert success">
              Conta ativada. Sua senha está pronta para uso.
            </output>
            <Link className="primary" href="/">
              Entrar
            </Link>
          </>
        ) : (
          <>
            <p className="muted">
              Use o convite enviado pela administração. Seu cargo e sua área já
              estão definidos.
            </p>
            <form
              className="login-form"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError('');
                try {
                  if (person) {
                    await api('/api/auth/activate', {
                      method: 'POST',
                      body: JSON.stringify({
                        email,
                        token: code(token),
                        password,
                        confirmation,
                      }),
                    });
                    setToken('');
                    setPassword('');
                    setConfirmation('');
                    setDone(true);
                  } else
                    setPerson(
                      await api('/api/auth/invitation', {
                        method: 'POST',
                        body: JSON.stringify({ email, token: code(token) }),
                      }),
                    );
                } catch (e) {
                  setError(
                    e instanceof Error
                      ? e.message
                      : 'Não foi possível validar o convite.',
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label>
                E-mail convidado
                <input
                  type="email"
                  required
                  maxLength={250}
                  value={email}
                  readOnly={!!person}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              {!person && (
                <label>
                  Link ou código do convite
                  <input
                    required
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="Cole o link recebido da administração"
                  />
                </label>
              )}
              {person && (
                <>
                  <div className="locked-field">
                    {person.name} ·{' '}
                    {person.role === 'ADMIN'
                      ? 'Administração'
                      : `Comercial • ${person.commercial_area ? AREA_LABEL[person.commercial_area] : ''}`}
                  </div>
                  <label>
                    Senha
                    <input
                      type="password"
                      required
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={256}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>
                  <label>
                    Confirmar senha
                    <input
                      type="password"
                      required
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={256}
                      value={confirmation}
                      onChange={(e) => setConfirmation(e.target.value)}
                    />
                  </label>
                  <p className="field-help">Use pelo menos 12 caracteres.</p>
                </>
              )}
              {error && (
                <p role="alert" className="alert error">
                  {error}
                </p>
              )}
              <button className="primary" disabled={busy}>
                {busy
                  ? 'Aguarde…'
                  : person
                    ? 'Definir senha e ativar conta'
                    : 'Validar convite'}
              </button>
              {person && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setPerson(null);
                    setPassword('');
                    setConfirmation('');
                  }}
                >
                  Usar outro convite
                </button>
              )}
            </form>
            <Link className="text-button" href="/">
              Voltar para entrar
            </Link>
          </>
        )}
      </section>
    </main>
  );
}
