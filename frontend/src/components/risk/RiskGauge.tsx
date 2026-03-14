import { clsx } from 'clsx';

interface RiskGaugeProps {
  label: string;
  value: number;      // 0-100
  warningAt: number;
  criticalAt: number;
  unit?: string;
  decimals?: number;
}

export function RiskGauge({ label, value, warningAt, criticalAt, unit = '%', decimals = 1 }: RiskGaugeProps) {
  const clampedValue = Math.min(100, Math.max(0, value));
  const isCritical = value >= criticalAt;
  const isWarning  = value >= warningAt && value < criticalAt;

  const barColor = isCritical ? 'bg-red-500' : isWarning ? 'bg-yellow-500' : 'bg-green-500';
  const textColor = isCritical ? 'text-red-400' : isWarning ? 'text-yellow-400' : 'text-green-400';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-sm">
        <span className="text-gray-400">{label}</span>
        <span className={clsx('font-mono font-semibold', textColor)}>
          {value.toFixed(decimals)}{unit}
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-gray-700">
        <div
          className={clsx('h-full rounded-full transition-all duration-500', barColor)}
          style={{ width: `${clampedValue}%` }}
        />
      </div>
      <div className="flex justify-between text-xs text-gray-600">
        <span>0{unit}</span>
        <span className="text-yellow-600">{warningAt}{unit}</span>
        <span className="text-red-600">{criticalAt}{unit}</span>
      </div>
    </div>
  );
}
