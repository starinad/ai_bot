import { useState } from 'react';
import { clsx } from 'clsx';
import { PageHeader } from '../../components/common/PageHeader.js';
import { StatusBadge } from '../../components/common/StatusBadge.js';
import { useTradesStore } from '../../store/tradesStore.js';
import { useAccountStore } from '../../store/accountStore.js';
import { accountApi } from '../../services/rest/account.api.js';
import { usePolling } from '../../hooks/usePolling.js';

function fmtDuration(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function TradesPage() {
  const { trades } = useTradesStore();
  const storeTrades = useAccountStore((s) => s.trades);
  const [filter, setFilter] = useState<'all' | 'BUY' | 'SELL'>('all');

  // Merge WS-prepended trades with REST-loaded trades, deduplicate
  const allTrades = [...trades];
  for (const t of storeTrades) {
    if (!allTrades.find(x => x.id === t.id)) allTrades.push(t);
  }
  allTrades.sort((a, b) => b.closedAt - a.closedAt);

  usePolling(async () => {
    try {
      const data = await accountApi.getTrades(200);
      useAccountStore.getState().setTrades(data);
    } catch { /* ws prepends live trades */ }
  }, 30_000);

  const visible = filter === 'all' ? allTrades : allTrades.filter(t => t.side === filter);

  const totalPnl = visible.reduce((sum, t) => sum + parseFloat(t.netPnl), 0);
  const wins     = visible.filter(t => parseFloat(t.netPnl) > 0).length;
  const losses   = visible.filter(t => parseFloat(t.netPnl) <= 0).length;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Trade History"
        subtitle={`${visible.length} trades · Net PnL: ${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}`}
      />

      {/* Summary row */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: 'Trades',   value: visible.length },
          { label: 'Wins',     value: wins,   color: 'text-green-400' },
          { label: 'Losses',   value: losses, color: 'text-red-400'   },
        ].map(({ label, value, color }) => (
          <div key={label} className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-4 text-center">
            <p className="text-xs uppercase tracking-wider text-gray-500">{label}</p>
            <p className={clsx('mt-1 text-2xl font-bold font-mono', color ?? 'text-white')}>{value}</p>
          </div>
        ))}
      </div>

      {/* Filter */}
      <div className="flex items-center gap-2">
        {(['all', 'BUY', 'SELL'] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={clsx(
              'rounded-lg px-4 py-1.5 text-sm font-semibold transition-colors',
              filter === f
                ? 'bg-blue-600/20 text-blue-400 ring-1 ring-blue-500/50'
                : 'text-gray-400 hover:bg-gray-700/50 hover:text-white',
            )}
          >
            {f}
          </button>
        ))}
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-gray-700/50 bg-gray-800/50">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-700/50 text-xs uppercase tracking-wider text-gray-500">
                <th className="px-4 py-3 text-left">Symbol</th>
                <th className="px-4 py-3 text-left">Side</th>
                <th className="px-4 py-3 text-right">Qty</th>
                <th className="px-4 py-3 text-right">Entry</th>
                <th className="px-4 py-3 text-right">Exit</th>
                <th className="px-4 py-3 text-right">Gross PnL</th>
                <th className="px-4 py-3 text-right">Fees</th>
                <th className="px-4 py-3 text-right">Net PnL</th>
                <th className="px-4 py-3 text-right">Duration</th>
                <th className="px-4 py-3 text-right">Closed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700/30">
              {visible.length === 0 && (
                <tr>
                  <td colSpan={10} className="px-4 py-12 text-center text-gray-500">
                    No trades yet
                  </td>
                </tr>
              )}
              {visible.map((t) => {
                const netPnl   = parseFloat(t.netPnl);
                const grossPnl = parseFloat(t.realizedPnl);
                const isWin    = netPnl > 0;
                return (
                  <tr key={t.id} className="hover:bg-gray-700/20 transition-colors">
                    <td className="px-4 py-3 font-semibold text-white">{t.symbol}</td>
                    <td className="px-4 py-3"><StatusBadge status={t.side} /></td>
                    <td className="px-4 py-3 text-right font-mono text-gray-300">{t.qty}</td>
                    <td className="px-4 py-3 text-right font-mono text-gray-300">${parseFloat(t.entryPrice).toFixed(2)}</td>
                    <td className="px-4 py-3 text-right font-mono text-gray-300">${parseFloat(t.exitPrice).toFixed(2)}</td>
                    <td className={clsx('px-4 py-3 text-right font-mono', isWin ? 'text-green-400' : 'text-red-400')}>
                      {grossPnl >= 0 ? '+' : ''}${grossPnl.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-gray-500">-${parseFloat(t.fees).toFixed(2)}</td>
                    <td className={clsx('px-4 py-3 text-right font-mono font-bold', isWin ? 'text-green-400' : 'text-red-400')}>
                      {netPnl >= 0 ? '+' : ''}${netPnl.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-gray-400">{fmtDuration(t.holdDurationMs)}</td>
                    <td className="px-4 py-3 text-right text-xs text-gray-500">
                      {new Date(t.closedAt).toLocaleDateString()}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
