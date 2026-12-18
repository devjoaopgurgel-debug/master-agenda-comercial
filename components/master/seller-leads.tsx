'use client';

import { useEffect, useState } from 'react';
import { Inbox, RefreshCw, ShieldCheck } from 'lucide-react';

type Lead = {
  id: string;
  display_name: string | null;
  segment: string | null;
  services: string[];
  event_date: string | null;
  captured_at: string;
  last_observed_at: string;
};

type LeadResponse = {
  leads: Lead[];
  total: number;
};

function formatDate(value: string | null, withTime = false) {
  if (!value) return 'Não informado';

  if (!withTime && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value.split('-').reverse().join('/');
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return 'Não informado';

  return date.toLocaleString('pt-BR', {
    timeZone: 'America/Fortaleza',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

export function SellerLeads() {
  const [data, setData] = useState<LeadResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    let controller: AbortController | undefined;

    async function load() {
      controller?.abort();

      const request = new AbortController();
      controller = request;

      setLoading(true);
      setError('');
      setData(null);

      const timeout = window.setTimeout(() => request.abort(), 10000);

      try {
        const response = await fetch('/api/meus-leads', {
          cache: 'no-store',
          credentials: 'same-origin',
          signal: request.signal,
        });

        if (!response.ok) {
          throw new Error('Consulta indisponível.');
        }

        const result: LeadResponse = await response.json();

        if (active && controller === request && !request.signal.aborted) {
          setData(result);
        }
      } catch {
        if (active && controller === request) {
          setData(null);
          setError('Não foi possível confirmar seus leads. Tente novamente.');
        }
      } finally {
        window.clearTimeout(timeout);

        if (active && controller === request) {
          setLoading(false);
        }
      }
    }

    function hide() {
      controller?.abort();
      controller = undefined;
      setData(null);
      setLoading(false);
    }

    function onVisibility() {
      if (document.visibilityState === 'visible') {
        void load();
      } else {
        hide();
      }
    }

    function onOffline() {
      hide();
      setError('Sem conexão. Seus leads foram ocultados.');
    }

    function onOnline() {
      if (document.visibilityState === 'visible') void load();
    }

    if (document.visibilityState === 'visible') void load();

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 30000);

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);

    return () => {
      active = false;
      controller?.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [revision]);

  return (
    <section className="lead-center" aria-busy={loading}>
      <div className="lead-integration">
        <ShieldCheck size={19} />
        <div>
          <strong>Seus atendimentos comerciais</strong>
          Somente leads atribuídos a você e com acesso confirmado.
        </div>
      </div>

      <div className="lead-filter-actions">
        <button
          type="button"
          className="secondary"
          disabled={loading}
          onClick={() => setRevision(value => value + 1)}
        >
          <RefreshCw size={15} />
          Atualizar
        </button>
      </div>

      {loading ? (
        <output className="lead-empty">
          Confirmando seus leads...
        </output>
      ) : error ? (
        <div className="lead-empty" role="alert">
          <h3>Consulta indisponível</h3>
          <p>{error}</p>
        </div>
      ) : data ? (
        <>
          <dl className="lead-metrics seller-lead-metrics">
            <div>
              <dt>Meus leads disponíveis</dt>
              <dd>{data.total}</dd>
              <span>Atendimentos comerciais confirmados</span>
            </div>
          </dl>

          {data.leads.length === 0 ? (
            <div className="lead-empty">
              <Inbox size={24} />
              <h3>Nenhum lead disponível</h3>
              <p>Não há leads com acesso confirmado neste momento.</p>
            </div>
          ) : (
            <ul className="lead-list">
              {data.leads.map(lead => (
                <li key={lead.id} className="lead-record">
                  <header>
                    <div>
                      <span>Atendimento comercial</span>
                      <h3>{lead.display_name || 'Cliente sem nome'}</h3>
                    </div>
                    <span className="lead-badge">Atribuído a você</span>
                  </header>

                  <dl className="lead-facts">
                    <div>
                      <dt>Segmento</dt>
                      <dd>{lead.segment || 'Não informado'}</dd>
                    </div>
                    <div>
                      <dt>Serviços</dt>
                      <dd>{lead.services.join(', ') || 'Não informado'}</dd>
                    </div>
                    <div>
                      <dt>Data do evento</dt>
                      <dd>{formatDate(lead.event_date)}</dd>
                    </div>
                    <div>
                      <dt>Recebido em</dt>
                      <dd>{formatDate(lead.captured_at, true)}</dd>
                    </div>
                    <div>
                      <dt>Última confirmação</dt>
                      <dd>{formatDate(lead.last_observed_at, true)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </section>
  );
}