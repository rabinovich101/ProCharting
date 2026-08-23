import type { ChartAlertToast as ChartAlertToastState } from '../lib/use-chart-alerts';

interface ChartAlertToastProps {
  toast: ChartAlertToastState | null;
  onDismiss: (toastId?: string) => void;
}

export function ChartAlertToast({ toast, onDismiss }: ChartAlertToastProps) {
  if (!toast) return null;

  return (
    <div className="chart-alert-toast" role="status" aria-live="polite" aria-atomic="true">
      <div className="chart-alert-toast-copy">
        <strong className="chart-alert-toast-title">{toast.title}</strong>
        <span className="chart-alert-toast-message">{toast.message}</span>
      </div>
      <button
        type="button"
        className="chart-alert-toast-close"
        aria-label={`Dismiss ${toast.title} alert`}
        onClick={() => onDismiss(toast.id)}
      >
        ×
      </button>
    </div>
  );
}
