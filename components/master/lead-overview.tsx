'use client';

import type { ReactNode } from 'react';
import {
  AreaChart,
  Area,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  leadDuration,
  leadSegments,
  leadStates,
  type LeadOverview,
  type LeadTiming,
} from '@/lib/commercial-leads';

function Panel({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="panel lead-chart-panel">
      <header>
        <h3>{title}</h3>
        {description && <p>{description}</p>}
      </header>
      {children}
    </section>
  );
}

function Metrics({ items }: { items: [string, number, string?][] }) {
  return (
    <dl className="lead-metrics">
      {items.map(([label, value, detail]) => (
        <div className="panel" key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
          {detail && <span>{detail}</span>}
        </div>
      ))}
    </dl>
  );
}

function Bars({
  values,
}: {
  values: { id?: string; name: string; count: number }[];
}) {
  const max = Math.max(1, ...values.map(({ count }) => count));
  return values.length ? (
    <ul className="lead-bars">
      {values.map(({ id, name, count }) => (
        <li key={id ?? name}>
          <div>
            <span>{name}</span>
            <strong>{count}</strong>
          </div>
          <span className="lead-bar-track" aria-hidden="true">
            <i style={{ width: (100 * count) / max + '%' }} />
          </span>
        </li>
      ))}
    </ul>
  ) : (
    <p className="lead-chart-empty">Sem registros para estes filtros.</p>
  );
}

function Timing({ label, value }: { label: string; value: LeadTiming }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value.count ? leadDuration(value.median) : 'Sem amostra'}</dd>
      {value.count > 0 && (
        <span>
          Média de {leadDuration(value.average)} · {value.count}{' '}
          {value.count === 1 ? 'demanda' : 'demandas'}
        </span>
      )}
    </div>
  );
}

const ranges = [
  'Menos de 1 h',
  '1 a menos de 4 h',
  '4 a menos de 24 h',
  '24 h ou mais',
];
const percentage = new Intl.NumberFormat('pt-BR', {
  style: 'percent',
  maximumFractionDigits: 1,
});
const chartDate = (day: string) => day.slice(8, 10) + '/' + day.slice(5, 7);

export function LeadOverviewPanel({ overview: o }: { overview: LeadOverview }) {
  const states = new Map(o.states.map((entry) => [entry.state, entry.count]));
  const pending = states.get('PENDENCIA') ?? 0;
  const owned = states.get('ATENDIMENTO_PROPRIO') ?? 0;
  const hasTrend = o.received > 0 || o.distributed > 0;
  return (
    <>
      <section
        className="lead-overview-group"
        aria-labelledby="lead-period-overview"
      >
        <div className="lead-section-heading">
          <h3 id="lead-period-overview">Movimentação no período</h3>
          <p>Uma demanda pode ter mais de um encaminhamento.</p>
        </div>
        <Metrics
          items={[
            ['Recebidos', o.received, 'Demandas únicas'],
            [
              'Distribuídos',
              o.distributed,
              o.dispatches + ' encaminhamentos confirmados',
            ],
            ['Encerrados', o.closed, 'Encerramentos confirmados'],
            ['Redistribuições', o.reassigned, 'Entre vendedores'],
            ['Devoluções', o.returned, 'À supervisão'],
          ]}
        />
        <div className="lead-chart-grid">
          <Panel
            title="Recebimentos e distribuições"
            description="Demandas únicas por dia. Redistribuições em dias distintos podem reaparecer na série."
          >
            {hasTrend ? (
              <div
                className="lead-trend"
                aria-label="Série diária de demandas recebidas e distribuídas"
              >
                <ResponsiveContainer width="100%" height={235}>
                  <AreaChart
                    data={o.trend}
                    margin={{ top: 12, right: 12, bottom: 4, left: 0 }}
                  >
                    <CartesianGrid
                      vertical={false}
                      stroke="var(--studio-line)"
                    />
                    <XAxis
                      dataKey="date"
                      tickFormatter={chartDate}
                      minTickGap={24}
                      tick={{ fontSize: 11 }}
                    />
                    <YAxis
                      allowDecimals={false}
                      width={26}
                      tick={{ fontSize: 11 }}
                    />
                    <Tooltip
                      labelFormatter={(value) => chartDate(String(value))}
                    />
                    <Legend />
                    <Area
                      type="linear"
                      dataKey="received"
                      name="Recebidos"
                      stroke="var(--studio-accent)"
                      fill="var(--studio-accent-light)"
                      fillOpacity={0.7}
                      isAnimationActive={false}
                    />
                    <Area
                      type="linear"
                      dataKey="distributed"
                      name="Distribuídos"
                      stroke="var(--studio-chart-neutral)"
                      fill="var(--studio-chart-fill)"
                      fillOpacity={0.3}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="lead-chart-empty">
                Sem movimentação confirmada no período.
              </p>
            )}
          </Panel>
          <Panel
            title="Distribuição por segmento"
            description="Demandas únicas com encaminhamento confirmado."
          >
            <Bars
              values={o.segments.map((item) => ({
                name: leadSegments[item.segment],
                count: item.count,
              }))}
            />
          </Panel>
        </div>
        <Panel
          title="Distribuição por vendedor"
          description="A participação refere-se aos encaminhamentos do período. Uma demanda redistribuída pode aparecer para mais de um vendedor."
        >
          <Bars
            values={o.sellers.map((seller) => ({
              id: seller.id,
              name: seller.name,
              count: seller.events,
            }))}
          />
          {o.sellers.length > 0 && (
            <section
              className="lead-table-scroll"
              aria-label="Detalhamento por vendedor"
            >
              <table className="lead-seller-table">
                <thead>
                  <tr>
                    {[
                      'Vendedor',
                      'Demandas únicas',
                      'Eventos',
                      'Participação',
                      'Redistribuições',
                      'Devoluções',
                      'Segmentos',
                    ].map((name) => (
                      <th scope="col" key={name}>
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {o.sellers.map((seller) => (
                    <tr key={seller.id}>
                      <th scope="row">{seller.name}</th>
                      <td>{seller.uniqueLeads}</td>
                      <td>{seller.events}</td>
                      <td>
                        {o.dispatches
                          ? percentage.format(seller.events / o.dispatches)
                          : '—'}
                      </td>
                      <td>{seller.reassigned}</td>
                      <td>{seller.returned}</td>
                      <td>
                        {seller.segments
                          .map((segment) => leadSegments[segment])
                          .join(', ') || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </Panel>
        <Panel
          title="Até a primeira distribuição"
          description="Tempo entre uma entrada confirmada na fila e o primeiro encaminhamento confirmado."
        >
          <dl className="lead-timing">
            <Timing label="Mediana no período" value={o.firstDelay} />
          </dl>
        </Panel>
      </section>
      <section
        className="lead-overview-group"
        aria-labelledby="lead-queue-overview"
      >
        <div className="lead-section-heading">
          <h3 id="lead-queue-overview">Fila e estados atuais</h3>
          <p>
            Somente demandas comerciais com confirmação vigente. Esta visão não usa o filtro de período ou vendedor.
          </p>
        </div>
        <Metrics
          items={[
            ['Aguardando distribuição', pending],
            ['Em atendimento próprio', owned],
          ]}
        />
        <div className="lead-chart-grid">
          <Panel title="Composição dos estados">
            <Bars
              values={o.states.map((item) => ({
                name: leadStates[item.state],
                count: item.count,
              }))}
            />
          </Panel>
          <Panel
            title="Espera das pendências"
            description="Faixas descritivas para entradas confirmadas na origem."
          >
            <Bars
              values={o.waiting.map((item) => ({
                name: ranges[item.range - 1],
                count: item.count,
              }))}
            />
          </Panel>
        </div>
        <Panel
          title="Tempo de espera por tipo de registro"
          description="Medianas e médias separadas conforme a origem do horário."
        >
          <dl className="lead-timing">
            <Timing label="Confirmado pela origem" value={o.waitConfirmed} />
            <Timing label="Desde a detecção" value={o.waitDetected} />
            <Timing label="Desde o retorno local" value={o.waitLocal} />
          </dl>
        </Panel>
      </section>
    </>
  );
}
