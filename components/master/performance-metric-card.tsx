import {
  formatCurrency,
  type PerformanceMetricAlert,
  type TargetMetricProgress,
} from '@/lib/domain';
import type { LucideIcon } from 'lucide-react';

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
  const realized = progress?.realized ?? 0;
  const attainment = progress?.attainment ?? null;
  const remaining = target === null ? null : Math.max(0, target - realized);
  const format = (value: number) =>
    currency ? formatCurrency(value) : String(value);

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
        <b>
          {attainment === null
            ? '—'
            : `${attainment.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`}
        </b>
      </div>
      <strong>{format(realized)}</strong>
      <small>
        {target === null ? 'Meta não definida' : `de ${format(target)} de meta`}
      </small>
      {target !== null && (
        <progress
          className="performance-metric-track"
          aria-label={`Progresso de ${label}`}
          max={100}
          value={Math.min(100, Math.max(0, attainment || 0))}
        />
      )}
      <p>
        {alert
          ? 'Abaixo do ritmo esperado.'
          : remaining === null
            ? 'Defina uma meta para acompanhar o progresso.'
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
