import { clsx } from 'clsx';

interface StatusBadgeProps {
  status: string;
  size?: 'sm' | 'md';
}

const STATUS_COLORS: Record<string, string> = {
  LIVE:         'bg-green-500/20 text-green-400 border-green-500/30',
  PAPER:        'bg-blue-500/20 text-blue-400 border-blue-500/30',
  HALTED:       'bg-red-500/20 text-red-400 border-red-500/30',
  ENABLED:      'bg-green-500/20 text-green-400 border-green-500/30',
  DISABLED:     'bg-gray-500/20 text-gray-400 border-gray-500/30',
  ERROR:        'bg-red-500/20 text-red-400 border-red-500/30',
  INITIALIZING: 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
  OPEN:         'bg-blue-500/20 text-blue-400 border-blue-500/30',
  CLOSED:       'bg-gray-500/20 text-gray-400 border-gray-500/30',
  LIQUIDATED:   'bg-orange-500/20 text-orange-400 border-orange-500/30',
  LONG:         'bg-green-500/20 text-green-400 border-green-500/30',
  SHORT:        'bg-red-500/20 text-red-400 border-red-500/30',
  FILLED:       'bg-green-500/20 text-green-400 border-green-500/30',
  CANCELED:     'bg-gray-500/20 text-gray-400 border-gray-500/30',
  NEW:          'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
  PENDING:      'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
  APPROVED:     'bg-green-500/20 text-green-400 border-green-500/30',
  REJECTED:     'bg-red-500/20 text-red-400 border-red-500/30',
  EXECUTED:     'bg-blue-500/20 text-blue-400 border-blue-500/30',
  EXPIRED:      'bg-gray-500/20 text-gray-400 border-gray-500/30',
  WEAK:         'bg-gray-500/20 text-gray-400 border-gray-500/30',
  MODERATE:     'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
  STRONG:       'bg-green-500/20 text-green-400 border-green-500/30',
  CLOSE_LONG:   'bg-orange-500/20 text-orange-400 border-orange-500/30',
  CLOSE_SHORT:  'bg-purple-500/20 text-purple-400 border-purple-500/30',
};

export function StatusBadge({ status, size = 'sm' }: StatusBadgeProps) {
  return (
    <span
      className={clsx(
        'inline-flex items-center rounded border font-medium uppercase tracking-wider',
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-3 py-1 text-sm',
        STATUS_COLORS[status] ?? 'bg-gray-500/20 text-gray-400 border-gray-500/30',
      )}
    >
      {status}
    </span>
  );
}
