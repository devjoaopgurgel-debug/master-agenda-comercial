import {
  formatCurrency,
  type PerformanceMetricAlert,
  type TargetMetricProgress,
} from '@/lib/domain';
import type { LucideIcon } from 'lucide-react';
import type { CSSProperties } from 'react';

export function PerformanceMetricCard({
  icon: Icon,
  label,
  progress,
  currency = false,
  alert,
  releasedAlert,
  onRelease,
  onReactivate,
}: {
  icon: LucideIcon;
  label: string;
  progress: TargetMetricProgress | null;
  currency?: boolean;
  alert?: PerformanceMetricAlert | null;
  releasedAlert?: PerformanceMetricAlert | null;
  onRelease?: (alert: PerformanceMetricAlert) => void;
  onReactivate?: (alert: PerformanceMetricAlert) => void;
}) {
  const target = progress?.target ?? null;
  const realized = progress?.realized ?? null;
  const attainment = progress?.attainment ?? null;
  const remaining =
    target === null || realized === null
      ? null
      : Math.max(0, target - realized);
  const format = (value: number) =>
    currency ? formatCurrency(value) : value.toLocaleString('pt-BR');

  return (
    <article
      className={`performance-metric-card${alert ? ' performance-metric-alert' : ''}`}
      aria-label={`${label}${alert ? ', alerta ativo' : ''}`}
    >
      <div className="performance-metric-topline">
        <i aria-hidden="true">
          <Icon size={18} />
        </i>
        <span>{label}</span>
        {alert && <em>Alerta ativo</em>}
        <b data-achieved={attainment !== null && attainment >= 100}>
          {attainment !== null && (
            <span
              className="studio-progress-ring"
              aria-hidden="true"
              style={
                {
                  '--attainment': `${Math.max(0, Math.min(100, attainment))}%`,
                } as CSSProperties
              }
            />
          )}
          {attainment === null
            ? '—'
            : `${attainment.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`}
        </b>
      </div>
      <strong>{realized === null ? '—' : format(realized)}</strong>
      <small>
        {target === null ? 'Meta não definida' : `de ${format(target)} de meta`}
      </small>
      {attainment !== null && target !== null && target > 0 && (
        <progress
          className="performance-metric-track"
          aria-label={`Progresso de ${label}`}
          max={100}
          value={Math.min(100, Math.max(0, attainment))}
        />
      )}
      <p>
        {alert
          ? 'Abaixo do ritmo esperado.'
          : target === null
            ? 'O progresso aparece quando houver uma meta.'
            : remaining === null
              ? 'Realizado indisponível.'
              : target === 0
                ? 'Meta cadastrada em zero, sem percentual de progresso.'
                : remaining === 0
                  ? 'Meta atingida.'
                  : `Faltam ${format(remaining)}.`}
      </p>
      {alert && onRelease && (
        <button
          className="performance-alert-release"
          onClick={() => onRelease(alert)}
        >
          Liberar alerta
        </button>
      )}
      {!alert && releasedAlert && onReactivate && (
        <div className="performance-alert-released">
          <small>Alerta liberado pela administração</small>
          <button onClick={() => onReactivate(releasedAlert)}>
            Reativar alerta
          </button>
        </div>
      )}
    </article>
  );
}
