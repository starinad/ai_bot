import { DollarSign, TrendingUp, AlertTriangle, Activity, Zap } from 'lucide-react';
import { clsx } from 'clsx';
import { usePositions } from '../../hooks/usePositions.js';
import { useRiskMetrics } from '../../hooks/useRiskMetrics.js';
import { MetricCard } from '../../components/risk/MetricCard.js';
import { RiskGauge } from '../../components/risk/RiskGauge.js';
import { AlertBanner } from '../../components/common/AlertBanner.js';
import { ControlPanel } from '../../components/common/ControlPanel.js';
import { PositionTable } from '../../components/positions/PositionTable.js';
import { CandleChart } from '../../components/charts/CandleChart.js';
import { StatusBadge } from '../../components/common/StatusBadge.js';
import { useSystemStore } from '../../store/systemStore.js';
import { useSignalsStore } from '../../store/signalsStore.js';
import { useMarketStore } from '../../store/marketStore.js';

export function DashboardPage() {
  const { positions, account, performance } = usePositions();
  const { metrics, alerts, dismissAlert } = useRiskMetrics();
  const { wsConnected, health } = useSystemStore();
  const signals    = useSignalsStore((s) => s.signals.slice(0, 8));
  const markPrices = useMarketStore((s) => s.markPrices);

  const equity   = account ? parseFloat(account.totalMarginBalance) : 0;
  const upnl     = account ? parseFloat(account.totalUnrealizedProfit) : 0;
  const dailyPnl = metrics?.current.dailyRealizedPnl
    ? parseFloat(metrics.current.dailyRealizedPnl) : 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Dashboard</h1>
          <p className="text-xs text-gray-500">
            {new Date().toLocaleString()}
            {health ? ' · Uptime ' + Math.floor(health.uptime / 3600) + 'h' : ''}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className={clsx('flex items-center gap-1 text-xs', wsConnected ? 'text-green-400' : 'text-red-400')}>
            <span className={clsx('h-1.5 w-1.5 rounded-full', wsConnected ? 'bg-green-400 animate-pulse' : 'bg-red-400')} />
            {wsConnected ? 'Live' : 'Offline'}
          </span>
          <ControlPanel />
        </div>
      </div>

      <AlertBanner alerts={alerts} onDismiss={dismissAlert} />

      {/* Key metrics */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <MetricCard
          label="Account Equity"
          value={'$' + equity.toFixed(2)}
          subValue={upnl !== 0 ? (upnl >= 0 ? '+' : '') + '$' + upnl.toFixed(2) + ' unrealized' : undefined}
          trend={upnl > 0 ? 'up' : upnl < 0 ? 'down' : 'neutral'}
          icon={DollarSign}
        />
        <MetricCard
          label="Daily PnL"
          value={(dailyPnl >= 0 ? '+' : '') + '$' + dailyPnl.toFixed(2)}
          subValue={performance ? (performance.winRate * 100).toFixed(1) + '% win rate' : undefined}
          trend={dailyPnl > 0 ? 'up' : dailyPnl < 0 ? 'down' : 'neutral'}
          valueColor={dailyPnl >= 0 ? 'text-green-400' : 'text-red-400'}
          icon={TrendingUp}
        />
        <MetricCard
          label="Open Positions"
          value={positions.length}
          subValue={'/ ' + (metrics?.parameters.maxPositionsCount ?? '--') + ' max'}
          icon={Activity}
        />
        <MetricCard
          label="Drawdown"
          value={(metrics?.current.drawdownPercent ?? 0).toFixed(2) + '%'}
          subValue={'Peak $' + parseFloat(metrics?.current.peakEquity ?? '0').toFixed(0)}
          valueColor={
            (metrics?.current.drawdownPercent ?? 0) >= (metrics?.parameters.drawdownEmergencyPercent ?? 15)
              ? 'text-red-400'
              : (metrics?.current.drawdownPercent ?? 0) >= (metrics?.parameters.drawdownWarningPercent ?? 5)
              ? 'text-yellow-400'
              : 'text-white'
          }
          icon={AlertTriangle}
        />
      </div>

      {/* Mark prices */}
      {Object.keys(markPrices).length > 0 && (
        <div className="flex gap-3 overflow-x-auto pb-1">
          {Object.values(markPrices).map((mp) => {
            const rate = parseFloat(mp.lastFundingRate) * 100;
            return (
              <div key={mp.symbol} className="flex min-w-fit items-center gap-3 rounded-lg border border-gray-700/50 bg-gray-800/50 px-4 py-2">
                <span className="text-sm font-semibold text-white">{mp.symbol}</span>
                <span className="font-mono text-sm text-gray-200">{'$' + parseFloat(mp.markPrice).toLocaleString()}</span>
                <span className={clsx('font-mono text-xs', rate >= 0 ? 'text-green-400' : 'text-red-400')}>
                  {(rate >= 0 ? '+' : '') + rate.toFixed(4) + '%'}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Chart + Risk */}
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-xl border border-gray-700/50 bg-gray-800/50 p-4">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-400">BTC/USDT 1H</h2>
          <CandleChart symbol="BTCUSDT" interval="1h" height={300} />
        </div>
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-5 space-y-4">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-400">Risk</h2>
          <RiskGauge label="Drawdown" value={metrics?.current.drawdownPercent ?? 0} warningAt={metrics?.parameters.drawdownWarningPercent ?? 5} criticalAt={metrics?.parameters.drawdownEmergencyPercent ?? 15} />
          <RiskGauge label="Margin Usage" value={account ? (1 - parseFloat(account.availableBalance) / parseFloat(account.totalMarginBalance)) * 100 : 0} warningAt={60} criticalAt={80} />
          <RiskGauge label="Daily Loss" value={metrics ? Math.abs(Math.min(0, dailyPnl)) / (metrics.parameters.maxDailyLossUsdt || 1) * 100 : 0} warningAt={60} criticalAt={90} />
          <div className="space-y-2 pt-1 text-xs">
            <div className="flex justify-between">
              <span className="text-gray-500">Consecutive losses</span>
              <span className={clsx('font-mono', (metrics?.current.consecutiveLosses ?? 0) >= 3 ? 'text-red-400' : 'text-gray-300')}>
                {metrics?.current.consecutiveLosses ?? 0}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">Total exposure</span>
              <span className="font-mono text-gray-300">{'$' + parseFloat(metrics?.current.totalExposureUsdt ?? '0').toFixed(0)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Positions + Signals */}
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-xl border border-gray-700/50 bg-gray-800/50 p-5">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-gray-400">
            Open Positions ({positions.length})
          </h2>
          <PositionTable positions={positions} />
        </div>
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-5">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-400 flex items-center gap-2">
            <Zap className="h-3.5 w-3.5" /> Recent Signals
          </h2>
          <div className="space-y-2">
            {signals.length === 0 && (
              <p className="py-6 text-center text-xs text-gray-600">No signals yet</p>
            )}
            {signals.map((sig) => (
              <div key={sig.id} className="flex items-center justify-between rounded-lg bg-gray-700/30 px-3 py-2">
                <div className="flex items-center gap-2">
                  <StatusBadge status={sig.direction} size="sm" />
                  <span className="text-xs font-semibold text-white">{sig.symbol}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500">{sig.strength}</span>
                  <StatusBadge status={sig.status} size="sm" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
