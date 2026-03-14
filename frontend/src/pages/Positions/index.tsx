import { clsx } from 'clsx';
import { PageHeader } from '../../components/common/PageHeader.js';
import { StatusBadge } from '../../components/common/StatusBadge.js';
import { useAccountStore } from '../../store/accountStore.js';
import { useMarketStore } from '../../store/marketStore.js';
import { accountApi } from '../../services/rest/account.api.js';
import { usePolling } from '../../hooks/usePolling.js';

function pnlColor(v: number) {
  return v >= 0 ? 'text-green-400' : 'text-red-400';
}

function fmt(v: string | number, decimals = 2) {
  return parseFloat(String(v)).toFixed(decimals);
}

export function PositionsPage() {
  const positions  = useAccountStore((s) => s.positions);
  const markPrices = useMarketStore((s) => s.markPrices);

  usePolling(async () => {
    try {
      const pos = await accountApi.getPositions();
      useAccountStore.getState().setPositions(pos);
    } catch { /* ws keeps it fresh */ }
  }, 10_000);

  const totalUpnl = positions.reduce((sum, p) => sum + parseFloat(p.unrealizedPnl), 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Positions"
        subtitle={`${positions.length} open · Total uPnL: ${totalUpnl >= 0 ? '+' : ''}$${totalUpnl.toFixed(2)}`}
      />

      {positions.length === 0 ? (
        <div className="flex h-64 items-center justify-center rounded-xl border border-gray-700/50 bg-gray-800/50">
          <p className="text-gray-500">No open positions</p>
        </div>
      ) : (
        <div className="space-y-3">
          {positions.map((pos) => {
            const mp     = markPrices[pos.symbol];
            const mark   = mp ? parseFloat(mp.markPrice) : parseFloat(pos.markPrice);
            const entry  = parseFloat(pos.entryPrice);
            const liq    = parseFloat(pos.liquidationPrice);
            const upnl   = parseFloat(pos.unrealizedPnl);
            const roe    = parseFloat(pos.roe) * 100;
            const margin = parseFloat(pos.margin);
            const liqDist = pos.side === 'LONG'
              ? ((mark - liq) / mark * 100)
              : ((liq - mark) / mark * 100);

            return (
              <div key={pos.id} className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  {/* Symbol + side */}
                  <div className="flex items-center gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-lg font-bold text-white">{pos.symbol}</span>
                        <StatusBadge status={pos.side} />
                        <span className="rounded bg-gray-700 px-2 py-0.5 text-xs font-mono text-gray-300">{pos.leverage}x</span>
                      </div>
                      <p className="mt-0.5 text-xs text-gray-500">
                        {pos.strategyId} · opened {new Date(pos.openedAt).toLocaleString()}
                      </p>
                    </div>
                  </div>

                  {/* uPnL */}
                  <div className="text-right">
                    <p className={clsx('text-2xl font-bold font-mono', pnlColor(upnl))}>
                      {upnl >= 0 ? '+' : ''}${upnl.toFixed(2)}
                    </p>
                    <p className={clsx('text-sm font-mono', pnlColor(roe))}>
                      {roe >= 0 ? '+' : ''}{roe.toFixed(2)}% ROE
                    </p>
                  </div>
                </div>

                {/* Metrics grid */}
                <div className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-6">
                  {[
                    { label: 'Size',        value: pos.size },
                    { label: 'Entry',       value: '$' + fmt(entry) },
                    { label: 'Mark',        value: '$' + mark.toLocaleString() },
                    { label: 'Liq Price',   value: '$' + fmt(liq), color: 'text-orange-400' },
                    { label: 'Margin',      value: '$' + fmt(margin) },
                    { label: 'Liq Buffer',  value: liqDist.toFixed(2) + '%', color: liqDist < 5 ? 'text-red-400' : 'text-gray-300' },
                  ].map(({ label, value, color }) => (
                    <div key={label} className="rounded-lg bg-gray-700/30 p-2 text-center">
                      <p className="text-xs text-gray-500 mb-0.5">{label}</p>
                      <p className={clsx('font-mono text-sm font-semibold', color ?? 'text-white')}>{value}</p>
                    </div>
                  ))}
                </div>

                {/* Liquidation progress bar */}
                <div className="mt-3">
                  <div className="mb-1 flex justify-between text-xs text-gray-500">
                    <span>Distance to liquidation</span>
                    <span className={clsx('font-mono', liqDist < 5 ? 'text-red-400' : liqDist < 15 ? 'text-yellow-400' : 'text-green-400')}>
                      {liqDist.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-700">
                    <div
                      className={clsx(
                        'h-full rounded-full transition-all duration-500',
                        liqDist < 5 ? 'bg-red-500' : liqDist < 15 ? 'bg-yellow-500' : 'bg-green-500',
                      )}
                      style={{ width: `${Math.min(100, liqDist)}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
