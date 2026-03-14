import { clsx } from 'clsx';
import { Position } from '../../types/index.js';
import { StatusBadge } from '../common/StatusBadge.js';

interface PositionTableProps {
  positions: Position[];
}

function formatPnl(pnl: string): JSX.Element {
  const n = parseFloat(pnl);
  return (
    <span className={clsx('font-mono font-semibold', n >= 0 ? 'text-green-400' : 'text-red-400')}>
      {n >= 0 ? '+' : ''}${n.toFixed(2)}
    </span>
  );
}

export function PositionTable({ positions }: PositionTableProps) {
  if (positions.length === 0) {
    return (
      <div className="py-12 text-center text-gray-500">
        No open positions
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-700/50 text-xs uppercase tracking-wider text-gray-500">
            <th className="pb-3 text-left">Symbol</th>
            <th className="pb-3 text-left">Side</th>
            <th className="pb-3 text-right">Size</th>
            <th className="pb-3 text-right">Entry</th>
            <th className="pb-3 text-right">Mark</th>
            <th className="pb-3 text-right">Unrealized PnL</th>
            <th className="pb-3 text-right">ROE %</th>
            <th className="pb-3 text-right">Liq Price</th>
            <th className="pb-3 text-right">Leverage</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-700/30">
          {positions.map((pos) => (
            <tr key={pos.id} className="hover:bg-gray-700/20 transition-colors">
              <td className="py-3 font-semibold text-white">{pos.symbol}</td>
              <td className="py-3">
                <StatusBadge status={pos.side} />
              </td>
              <td className="py-3 text-right font-mono text-gray-300">{pos.size}</td>
              <td className="py-3 text-right font-mono text-gray-300">${parseFloat(pos.entryPrice).toFixed(2)}</td>
              <td className="py-3 text-right font-mono text-gray-300">${parseFloat(pos.markPrice).toFixed(2)}</td>
              <td className="py-3 text-right">{formatPnl(pos.unrealizedPnl)}</td>
              <td className="py-3 text-right">
                <span className={clsx('font-mono', parseFloat(pos.roe) >= 0 ? 'text-green-400' : 'text-red-400')}>
                  {(parseFloat(pos.roe) * 100).toFixed(2)}%
                </span>
              </td>
              <td className="py-3 text-right font-mono text-orange-400">
                ${parseFloat(pos.liquidationPrice).toFixed(2)}
              </td>
              <td className="py-3 text-right font-mono text-gray-400">{pos.leverage}x</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
