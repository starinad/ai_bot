import { clsx } from 'clsx';
import { LucideIcon } from 'lucide-react';

interface MetricCardProps {
  label: string;
  value: string | number;
  subValue?: string;
  icon?: LucideIcon;
  trend?: 'up' | 'down' | 'neutral';
  valueColor?: string;
}

export function MetricCard({ label, value, subValue, icon: Icon, trend, valueColor }: MetricCardProps) {
  return (
    <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-4">
      <div className="flex items-start justify-between">
        <div className="space-y-1">
          <p className="text-xs text-gray-500 uppercase tracking-wider">{label}</p>
          <p className={clsx(
            'text-2xl font-bold font-mono',
            valueColor ?? 'text-white',
          )}>
            {value}
          </p>
          {subValue && (
            <p className={clsx(
              'text-xs font-mono',
              trend === 'up'   ? 'text-green-400' :
              trend === 'down' ? 'text-red-400' :
              'text-gray-400',
            )}>
              {subValue}
            </p>
          )}
        </div>
        {Icon && (
          <div className="rounded-lg bg-gray-700/50 p-2">
            <Icon className="h-5 w-5 text-gray-400" />
          </div>
        )}
      </div>
    </div>
  );
}
