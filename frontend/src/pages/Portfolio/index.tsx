import { DollarSign, TrendingUp, TrendingDown, BarChart3, Percent } from 'lucide-react';
import { usePositions } from '../../hooks/usePositions.js';
import { useRiskMetrics } from '../../hooks/useRiskMetrics.js';
import { MetricCard } from '../../components/risk/MetricCard.js';
import { PageHeader } from '../../components/common/PageHeader.js';
import { ControlPanel } from '../../components/common/ControlPanel.js';
import { PositionTable } from '../../components/positions/PositionTable.js';
import { clsx } from 'clsx';

export function PortfolioPage() {
  const { account, positions, performance } = usePositions();
  const { metrics } = useRiskMetrics();

  const equity    = account ? parseFloat(account.totalMarginBalance) : 0;
  const wallet    = account ? parseFloat(account.totalWalletBalance) : 0;
  const upnl      = account ? parseFloat(account.totalUnrealizedProfit) : 0;
  const available = account ? parseFloat(account.availableBalance) : 0;
  const netPnl    = performance ? parseFloat(performance.netPnl) : 0;

  const perfRows = performance
    ? [
        { label: 'Total Trades',    value: performance.totalTrades },
        { label: 'Winning Trades',  value: performance.winningTrades },
        { label: 'Losing Trades',   value: performance.losingTrades },
        { label: 'Win Rate',        value: (performance.winRate * 100).toFixed(1) + '%' },
        { label: 'Profit Factor',   value: performance.profitFactor?.toFixed(2) ?? '—' },
        { label: 'Sharpe Ratio',    value: performance.sharpeRatio?.toFixed(2) ?? '—' },
        { label: 'Sortino Ratio',   value: performance.sortinoRatio?.toFixed(2) ?? '—' },
        { label: 'Max Drawdown',    value: performance.maxDrawdown ? (performance.maxDrawdown * 100).toFixed(2) + '%' : '—' },
        { label: 'Avg Win',         value: '$' + parseFloat(performance.averageWin || '0').toFixed(2) },
        { label: 'Avg Loss',        value: '$' + parseFloat(performance.averageLoss || '0').toFixed(2) },
        { label: 'Largest Win',     value: '$' + parseFloat(performance.largestWin || '0').toFixed(2) },
        { label: 'Largest Loss',    value: '$' + parseFloat(performance.largestLoss || '0').toFixed(2) },
        { label: 'Total Fees',      value: '$' + parseFloat(performance.totalFees || '0').toFixed(2) },
      ]
    : [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Portfolio"
        subtitle="Account overview and performance statistics"
        actions={<ControlPanel />}
      />

      {/* Account metrics */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <MetricCard
          label="Margin Balance"
          value={'$' + equity.toFixed(2)}
          subValue={'Wallet: $' + wallet.toFixed(2)}
          icon={DollarSign}
        />
        <MetricCard
          label="Unrealized PnL"
          value={(upnl >= 0 ? '+' : '') + '$' + upnl.toFixed(2)}
          trend={upnl > 0 ? 'up' : upnl < 0 ? 'down' : 'neutral'}
          valueColor={upnl >= 0 ? 'text-green-400' : 'text-red-400'}
          icon={upnl >= 0 ? TrendingUp : TrendingDown}
        />
        <MetricCard
          label="Net PnL"
          value={(netPnl >= 0 ? '+' : '') + '$' + netPnl.toFixed(2)}
          trend={netPnl > 0 ? 'up' : netPnl < 0 ? 'down' : 'neutral'}
          valueColor={netPnl >= 0 ? 'text-green-400' : 'text-red-400'}
          icon={BarChart3}
        />
        <MetricCard
          label="Available Balance"
          value={'$' + available.toFixed(2)}
          subValue={equity > 0 ? ((available / equity) * 100).toFixed(1) + '% free' : undefined}
          icon={Percent}
        />
      </div>

      {/* Risk state */}
      {metrics && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {[
            { label: 'Drawdown',         value: metrics.current.drawdownPercent.toFixed(2) + '%',  warn: metrics.current.drawdownPercent >= metrics.parameters.drawdownWarningPercent },
            { label: 'Daily PnL',        value: '$' + parseFloat(metrics.current.dailyRealizedPnl).toFixed(2), warn: parseFloat(metrics.current.dailyRealizedPnl) < 0 },
            { label: 'Consec. Losses',   value: String(metrics.current.consecutiveLosses),         warn: metrics.current.consecutiveLosses >= 3 },
            { label: 'Open Positions',   value: String(metrics.current.openPositionsCount),         warn: false },
            { label: 'Total Exposure',   value: '$' + parseFloat(metrics.current.totalExposureUsdt).toFixed(0), warn: false },
          ].map(({ label, value, warn }) => (
            <div key={label} className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-3 text-center">
              <p className="text-xs text-gray-500 uppercase tracking-wider mb-1">{label}</p>
              <p className={clsx('font-mono font-bold', warn ? 'text-red-400' : 'text-white')}>{value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Performance stats */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-5">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-gray-400">Performance Statistics</h2>
          {performance ? (
            <div className="grid grid-cols-2 gap-y-3 gap-x-8">
              {perfRows.map(({ label, value }) => (
                <div key={label} className="flex items-center justify-between border-b border-gray-700/30 pb-2">
                  <span className="text-xs text-gray-500">{label}</span>
                  <span className="font-mono text-sm text-white">{value}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="py-8 text-center text-gray-600 text-sm">No performance data yet</p>
          )}
        </div>

        {/* Open positions */}
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-5">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-gray-400">
            Open Positions ({positions.length})
          </h2>
          <PositionTable positions={positions} />
        </div>
      </div>
    </div>
  );
}
