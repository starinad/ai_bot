import { X, AlertTriangle, AlertCircle } from 'lucide-react';
import { clsx } from 'clsx';

interface Alert {
  id: string;
  message: string;
  level: 'warning' | 'critical';
  timestamp: number;
}

interface AlertBannerProps {
  alerts: Alert[];
  onDismiss: (id: string) => void;
}

export function AlertBanner({ alerts, onDismiss }: AlertBannerProps) {
  if (alerts.length === 0) return null;

  return (
    <div className="space-y-2">
      {alerts.map((alert) => (
        <div
          key={alert.id}
          className={clsx(
            'flex items-start gap-3 rounded-lg border px-4 py-3',
            alert.level === 'critical'
              ? 'border-red-500/50 bg-red-500/10 text-red-300'
              : 'border-yellow-500/50 bg-yellow-500/10 text-yellow-300',
          )}
        >
          {alert.level === 'critical'
            ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          }
          <span className="flex-1 text-sm">{alert.message}</span>
          <button
            onClick={() => onDismiss(alert.id)}
            className="shrink-0 opacity-60 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
