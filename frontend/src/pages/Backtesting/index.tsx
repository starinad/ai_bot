import { useState } from 'react';
import { Trash2, ChevronRight, BarChart3 } from 'lucide-react';
import { clsx } from 'clsx';
import { PageHeader } from '../../components/common/PageHeader.js';
import { PageSpinner } from '../../components/common/Spinner.js';
import { Modal } from '../../components/common/Modal.js';
import { EquityChart } from '../../components/charts/EquityChart.js';
import { backtestApi } from '../../services/rest/backtest.api.js';
import { useBacktestStore } from '../../store/backtestStore.js';
import { usePolling } from '../../hooks/usePolling.js';
import { BacktestResult, BacktestSummary } from '../../types/index.js';

function MetricRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex items-center justify-between border-b border-gray-700/30 py-2">
      <span className="text-xs text-gray-500">{label}</span>
      <span className={clsx('font-mono text-sm', highlight ? 'font-bold text-white' : 'text-gray-300')}>{value}</span>
    </div>
  );
}

function SummaryCard({ s, onSelect, onDelete }: { s: BacktestSummary; onSelect: () => void; onDelete: () => void }) {
  const ret = s.totalReturn * 100;
  return (
    <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-4 hover:border-gray-600/50 transition-colors">
      <div className="flex items-start justify-between mb-3">
        <div>
          <p className="text-sm font-semibold text-white">{s.strategyIds.join(', ')}</p>
          <p className="mt-0.5 text-xs text-gray-500">
            {s.symbols.join(', ')} · {s.interval} · {new Date(s.startTime).toLocaleDateString()} – {new Date(s.endTime).toLocaleDateString()}
          </p>
        </div>
        <div className="flex items-center gap-1 ml-2">
          <button onClick={onSelect} className="rounded p-1.5 text-gray-400 hover:bg-gray-700/50 hover:text-white" title="View details">
            <ChevronRight className="h-4 w-4" />
          </button>
          <button onClick={onDelete} className="rounded p-1.5 text-gray-400 hover:bg-red-500/20 hover:text-red-400" title="Delete">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-4 gap-2 text-center">
        {[
          { label: 'Return', value: (ret >= 0 ? '+' : '') + ret.toFixed(2) + '%', color: ret >= 0 ? 'text-green-400' : 'text-red-400' },
          { label: 'Trades', value: String(s.totalTrades) },
          { label: 'Win Rate', value: (s.winRate * 100).toFixed(1) + '%' },
          { label: 'Sharpe', value: s.sharpeRatio.toFixed(2) },
        ].map(({ label, value, color }) => (
          <div key={label} className="rounded-lg bg-gray-700/30 p-2">
            <p className="text-xs text-gray-500">{label}</p>
            <p className={clsx('font-mono text-sm font-bold mt-0.5', color ?? 'text-white')}>{value}</p>
          </div>
        ))}
      </div>

      <div className="mt-3 flex justify-between text-xs text-gray-500">
        <span>Capital: ${s.initialCapital.toLocaleString()} → ${s.finalCapital.toLocaleString()}</span>
        <span>DD: {(s.maxDrawdown * 100).toFixed(1)}%</span>
      </div>
    </div>
  );
}

function ResultDetail({ result }: { result: BacktestResult }) {
  const m = result.metrics;
  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-4">
        <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-400">Equity Curve</h3>
        <EquityChart
          data={result.equityCurve.map(p => ({ timestamp: p.timestamp, equity: p.equity, drawdown: p.drawdown }))}
          height={220}
          showDrawdown={true}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-4">
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-400">Returns</h3>
          <MetricRow label="Net PnL" value={'$' + m.netPnl.toFixed(2)} highlight />
          <MetricRow label="Total Return" value={(m.totalReturn * 100).toFixed(2) + '%'} highlight />
          <MetricRow label="CAGR" value={(m.cagr * 100).toFixed(2) + '%'} />
          <MetricRow label="Final Capital" value={'$' + m.finalCapital.toFixed(2)} />
          <MetricRow label="Annualized Vol" value={(m.annualizedVolatility * 100).toFixed(2) + '%'} />
        </div>
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-4">
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-400">Risk</h3>
          <MetricRow label="Max Drawdown" value={(m.maxDrawdown * 100).toFixed(2) + '%'} highlight />
          <MetricRow label="Max DD (USDT)" value={'$' + m.maxDrawdownUsdt.toFixed(2)} />
          <MetricRow label="Sharpe Ratio" value={m.sharpeRatio.toFixed(3)} />
          <MetricRow label="Sortino Ratio" value={m.sortinoRatio.toFixed(3)} />
          <MetricRow label="Calmar Ratio" value={m.calmarRatio.toFixed(3)} />
        </div>
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-4">
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-400">Trades</h3>
          <MetricRow label="Total Trades" value={String(m.totalTrades)} highlight />
          <MetricRow label="Win Rate" value={(m.winRate * 100).toFixed(1) + '%'} />
          <MetricRow label="Profit Factor" value={m.profitFactor.toFixed(3)} />
          <MetricRow label="Expectancy" value={'$' + m.expectancy.toFixed(2)} />
          <MetricRow label="Liquidations" value={String(m.liquidations)} />
        </div>
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-4">
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-gray-400">Avg Trade</h3>
          <MetricRow label="Avg Win" value={'$' + m.averageWin.toFixed(2)} />
          <MetricRow label="Avg Loss" value={'$' + m.averageLoss.toFixed(2)} />
          <MetricRow label="Largest Win" value={'$' + m.largestWin.toFixed(2)} />
          <MetricRow label="Largest Loss" value={'$' + m.largestLoss.toFixed(2)} />
          <MetricRow label="Total Fees" value={'$' + m.totalFees.toFixed(2)} />
        </div>
      </div>

      {/* Trades table */}
      <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 overflow-hidden">
        <div className="p-4 border-b border-gray-700/50">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-gray-400">
            Trades ({result.trades.length})
          </h3>
        </div>
        <div className="overflow-x-auto max-h-80">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-gray-800">
              <tr className="border-b border-gray-700/50 text-gray-500 uppercase tracking-wider">
                <th className="px-3 py-2 text-left">Symbol</th>
                <th className="px-3 py-2 text-left">Side</th>
                <th className="px-3 py-2 text-right">Entry</th>
                <th className="px-3 py-2 text-right">Exit</th>
                <th className="px-3 py-2 text-right">Qty</th>
                <th className="px-3 py-2 text-right">Net PnL</th>
                <th className="px-3 py-2 text-right">Exit Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700/20">
              {result.trades.map((t) => (
                <tr key={t.id} className="hover:bg-gray-700/20">
                  <td className="px-3 py-2 text-white">{t.symbol}</td>
                  <td className={clsx('px-3 py-2 font-semibold', t.side === 'LONG' ? 'text-green-400' : 'text-red-400')}>{t.side}</td>
                  <td className="px-3 py-2 text-right font-mono text-gray-300">${t.entryPrice.toFixed(2)}</td>
                  <td className="px-3 py-2 text-right font-mono text-gray-300">${t.exitPrice.toFixed(2)}</td>
                  <td className="px-3 py-2 text-right font-mono text-gray-400">{t.qty.toFixed(4)}</td>
                  <td className={clsx('px-3 py-2 text-right font-mono font-bold', t.netPnl >= 0 ? 'text-green-400' : 'text-red-400')}>
                    {t.netPnl >= 0 ? '+' : ''}${t.netPnl.toFixed(2)}
                  </td>
                  <td className="px-3 py-2 text-right text-gray-500">{t.exitReason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function BacktestingPage() {
  const { summaries, selected, loading, setSummaries, setSelected, setLoading, removeSummary } = useBacktestStore();
  const [detailOpen, setDetailOpen] = useState(false);

  usePolling(async () => {
    setLoading(true);
    try {
      const data = await backtestApi.list();
      setSummaries(data);
    } catch { /* ignore — db may not be connected */ } finally {
      setLoading(false);
    }
  }, 30_000);

  const handleView = async (runId: string) => {
    setLoading(true);
    try {
      const result = await backtestApi.get(runId);
      setSelected(result);
      setDetailOpen(true);
    } catch { /* ignore */ } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (runId: string) => {
    if (!window.confirm('Delete this backtest run?')) return;
    try {
      await backtestApi.delete(runId);
      removeSummary(runId);
    } catch { /* ignore */ }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Backtesting"
        subtitle={summaries.length + ' saved runs'}
        actions={
          <div className="flex items-center gap-2 rounded-lg border border-gray-700/50 bg-gray-700/30 px-3 py-1.5 text-xs text-gray-400">
            <BarChart3 className="h-3.5 w-3.5" />
            Run backtests via CLI or BacktestEngine
          </div>
        }
      />

      {loading && summaries.length === 0 ? (
        <PageSpinner />
      ) : summaries.length === 0 ? (
        <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-xl border border-gray-700/50 bg-gray-800/50">
          <BarChart3 className="h-8 w-8 text-gray-600" />
          <p className="text-gray-500">No backtest runs found</p>
          <p className="text-xs text-gray-600">Run a backtest via BacktestEngine to see results here</p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {summaries.map((s) => (
            <SummaryCard
              key={s.runId}
              s={s}
              onSelect={() => void handleView(s.runId)}
              onDelete={() => void handleDelete(s.runId)}
            />
          ))}
        </div>
      )}

      <Modal
        open={detailOpen && selected !== null}
        onClose={() => { setDetailOpen(false); setSelected(null); }}
        title={'Backtest Result — ' + (selected?.runId ?? '')}
        size="xl"
      >
        {selected && <ResultDetail result={selected} />}
      </Modal>
    </div>
  );
}
