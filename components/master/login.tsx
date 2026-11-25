'use client';
import Link from 'next/link';
import Image from 'next/image';
import { useState } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  LockKeyhole,
  LoaderCircle,
} from 'lucide-react';
import { AppearanceControl } from './appearance';

export function Login({ reviewDemo }: { reviewDemo: boolean }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [recover, setRecover] = useState(false);
  const [message, setMessage] = useState('');
  async function enterDemo(role: 'ADMIN' | 'VENDEDOR') {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/auth/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || 'Não foi possível abrir o acesso DEMO.');
      window.location.assign(data.redirect);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verifique sua conexão.');
    } finally {
      setBusy(false);
    }
  }
  async function submit(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch(
        recover ? '/api/auth/forgot' : '/api/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, remember }),
        },
      );
      const data = await response.json();
      if (!response.ok)
        throw new Error(
          data.error || 'Não foi possível entrar. Tente novamente.',
        );
      if (recover) setMessage(data.message);
      else window.location.assign(data.redirect);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verifique sua conexão.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="studio-login">
      <section className="studio-login-brand" aria-label="Master Produções e Eventos">
        <div className="studio-login-signature">
          <div className="studio-login-mark">
            <Image src="/master-logo.png" alt="Master Produções e Eventos" width={484} height={413} preload unoptimized />
          </div>
          <p>Agenda Comercial</p>
        </div>
      </section>
      <section className="studio-login-access">
        <div className="studio-login-appearance"><AppearanceControl /></div>
        <div className="studio-login-form-wrap">
          <h1>{recover ? 'Recuperar acesso' : 'Acesse sua agenda'}</h1>
          <p className="muted">
            {recover
              ? 'Informe o e-mail cadastrado na sua equipe.'
              : 'Entre para acompanhar sua agenda comercial.'}
          </p>
          <form onSubmit={submit} className="login-form">
            <label>
              E-mail corporativo
              <input
                type="email"
                autoComplete="username"
                placeholder="voce@empresa.com.br"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            {!recover && (
              <>
                <label>
                  Senha
                  <div className="password-field">
                    <input
                      type={show ? 'text' : 'password'}
                      autoComplete="current-password"
                      placeholder="Digite sua senha"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      aria-label={show ? 'Ocultar senha' : 'Mostrar senha'}
                      onClick={() => setShow(!show)}
                    >
                      {show ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </label>
                <div className="login-options">
                  <label className="check-label">
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                    />
                    Lembrar acesso
                  </label>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setRecover(true);
                      setError('');
                    }}
                  >
                    Esqueci minha senha
                  </button>
                </div>
              </>
            )}
            {error && (
              <div role="alert" className="alert error">
                {error}
              </div>
            )}
            {message && <output className="alert success">{message}</output>}
            <button className="primary login-submit" disabled={busy}>
              {busy ? (
                <LoaderCircle className="spin" size={18} />
              ) : (
                <>
                  {recover ? 'Solicitar recuperação' : 'Entrar'}
                  <ArrowRight size={18} />
                </>
              )}
            </button>
            {recover && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setRecover(false);
                  setMessage('');
                }}
              >
                Voltar ao login
              </button>
            )}
          </form>
          {reviewDemo && !recover && (
            <section className="review-demo-entry" aria-label="Acesso de demonstração local">
              <strong>Versão DEMO para revisão</strong>
              <p>Use dados fictícios. Seu login oficial não funciona nesta cópia isolada.</p>
              <button type="button" className="primary"
                onClick={() => void enterDemo('ADMIN')} disabled={busy}>
                Entrar como ADMIN DEMO
              </button>
              <button type="button" className="secondary"
                onClick={() => void enterDemo('VENDEDOR')} disabled={busy}>
                Entrar como VENDEDOR DEMO
              </button>
              <small>Apenas neste computador. Nenhuma alteração será enviada para a produção.</small>
            </section>
          )}
          <Link className="studio-login-invite" href="/ativar">Criar senha de acesso</Link>
        </div>
        <footer className="studio-login-footer">
          <LockKeyhole size={13} />
          <span>Acesso exclusivo à equipe Master.</span>
          <span>© {new Date().getFullYear()} Master</span>
        </footer>
      </section>
    </main>
  );
}
