'use client';
import Link from 'next/link';
import { useState } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  LockKeyhole,
  LoaderCircle,
  CalendarDays,
} from 'lucide-react';
import { Brand } from './brand';
export function Login() {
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
    <main className="login-page">
      <section className="login-brand-panel">
        <Brand />
        <span className="eyebrow login-edition">AGENDA COMERCIAL · MASTER</span>
        <div className="login-statement">
          <span className="small-line" />
          <h1>
            Grandes eventos.
            <br />
            <span>
              Cada detalhe
              <br />
              no seu tempo.
            </span>
          </h1>
          <p>
            Uma agenda que acompanha o ritmo
            <br />
            de quem faz acontecer.
          </p>
        </div>
        <div className="login-panel-footer">
          <span>PRODUÇÕES & EVENTOS</span>
          <span>ORGANIZAR. CONECTAR. REALIZAR.</span>
        </div>
      </section>
      <section className="login-form-panel">
        <div className="login-top-note">
          <CalendarDays size={17} />
          <span>Seu comercial, em sintonia.</span>
        </div>
        <div className="login-form-wrap">
          <div className="login-symbol">
            <LockKeyhole size={23} strokeWidth={1.5} />
          </div>
          <span className="eyebrow">BEM-VINDO À MASTER</span>
          <h2>{recover ? 'Recuperar acesso' : 'Seu dia começa aqui.'}</h2>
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
          {process.env.NEXT_PUBLIC_MASTER_REVIEW_DEMO === 'true' && !recover && (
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
          <Link className="secondary" href="/ativar">
            Criar / definir senha
          </Link>
        </div>
        <footer className="login-footer">
          <LockKeyhole size={13} />
          <span>Acesso exclusivo à equipe Master.</span>
          <span>© {new Date().getFullYear()} Master</span>
        </footer>
      </section>
    </main>
  );
}
