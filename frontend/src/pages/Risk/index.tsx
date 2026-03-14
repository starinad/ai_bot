import { useState } from 'react';
import { ShieldAlert, AlertCircle } from 'lucide-react';
import { clsx } from 'clsx';
import { useRiskMetrics } from '../../hooks/useRiskMetrics.js';
import { RiskGauge } from '../../components/risk/RiskGauge.js';
import { PageHeader } from '../../components/common/PageHeader.js';
import { ControlPanel } from '../../components/common/ControlPanel.js';
import { AlertBanner } from '../../components/common/AlertBanner.js';
import { riskApi } from '../../services/rest/risk.api.js';
import { useRiskStore } from '../../store/riskStore.js';
import { RiskParameters } from '../../types/index.js';

const PARAM_GROUPS: Array<{
  label: string;
  fields: Array<{ name: keyof RiskParameters; label: string; unit?: string }>;
}> = [
  {
    label: 'Position Limits',
    fields: [
      { name: 'maxPositionSizeUsdt',  label: 'Max Position Size', unit: 'USDT' },
      { name: 'maxTotalExposureUsdt', label: 'Max Total Exposure', unit: 'USDT' },
      { name: 'maxPositionsCount',    label: 'Max Positions' },
      { name: 'maxLeverage',          label: 'Max Leverage', unit: 'x' },
      { name: 'maxRiskPerTradePercent', label: 'Max Risk / Trade', unit: '%' },
    ],
  },
  {
    label: 'Loss Limits',
    fields: [
      { name: 'maxDailyLossUsdt',    label: 'Max Daily Loss', unit: 'USDT' },
      { name: 'maxDailyLossPercent', label: 'Max Daily Loss', unit: '%' },
      { name: 'maxDrawdownPercent',  label: 'Max Drawdown', unit: '%' },
    ],
  },
  {
    label: 'Drawdown Thresholds',
    fields: [
      { name: 'drawdownWarningPercent',   label: 'Warning Threshold', unit: '%' },
      { name: 'drawdownEmergencyPercent', label: 'Emergency Halt', unit: '%' },
    ],
  },
  {
    label: 'Margin Safety',
    fields: [
      { name: 'minAvailableMarginPercent', label: 'Min Available Margin', unit: '%' },
    ],
  },
  {
    label: 'Cooldown',
    fields: [
      { name: 'consecutiveLossCooldownCount', label: 'Consec. Loss Count' },
      { name: 'consecutiveLossCooldownMs',    label: 'Cooldown Duration', unit: 'ms' },
    ],
  },
];

export function RiskPage() {
  const { metrics, mode, alerts, dismissAlert } = useRiskMetrics();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  if (!metrics) {
    return (
      <div className="flex h-64 items-center justify-center text-gray-500">
        Loading risk metrics…
      </div>
    );
  }

  const { current, parameters } = metrics;
  const dailyPnl = parseFloat(current.dailyRealizedPnl);

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd   = new FormData(form);
    const updates: Partial<RiskParameters> = {};
    for (const [k, v] of fd.entries()) {
      const n = Number(v);
      if (!isNaN(n) && v !== '') {
        (updates as Record<string, number>)[k] = n;
      }
    }
    setSaving(true);
    try {
      const updated = await riskApi.updateParameters(updates);
      useRiskStore.getState().setMetrics({ ...metrics, parameters: { ...parameters, ...updated } });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      alert('Failed: ' + (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Risk Monitor" actions={<ControlPanel />} />

      <AlertBanner alerts={alerts} onDismiss={dismissAlert} />

      {/* Halt banner */}
      {current.isHalted && (
        <div className="flex items-start gap-3 rounded-xl border border-red-500/50 bg-red-500/10 p-4">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
          <div>
            <p className="font-semibold text-red-400">System is HALTED</p>
            {current.haltReason && <p className="mt-0.5 text-sm text-red-300">{current.haltReason}</p>}
          </div>
        </div>
      )}

      {/* Status cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        {[
          { label: 'Mode', value: mode },
          { label: 'Drawdown', value: current.drawdownPercent.toFixed(2) + '%', warn: current.drawdownPercent >= parameters.drawdownWarningPercent },
          { label: 'Daily PnL', value: (dailyPnl >= 0 ? '+' : '') + '$' + dailyPnl.toFixed(2), warn: dailyPnl < 0 },
          { label: 'Consec. Losses', value: String(current.consecutiveLosses), warn: current.consecutiveLosses >= (parameters.consecutiveLossCooldownCount ?? 3) },
          { label: 'Open Positions', value: current.openPositionsCount + ' / ' + parameters.maxPositionsCount, warn: false },
        ].map(({ label, value, warn }) => (
          <div key={label} className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-3 text-center">
            <p className="text-xs uppercase tracking-wider text-gray-500">{label}</p>
            <p className={clsx('mt-1 font-mono font-bold', warn ? 'text-red-400' : 'text-white')}>{value}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Gauges */}
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-5 space-y-5">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-gray-400" />
            <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-400">Live Gauges</h2>
          </div>
          <RiskGauge
            label="Drawdown"
            value={current.drawdownPercent}
            warningAt={parameters.drawdownWarningPercent}
            criticalAt={parameters.drawdownEmergencyPercent}
          />
          <RiskGauge
            label="Daily Loss"
            value={Math.abs(Math.min(0, dailyPnl)) / (parameters.maxDailyLossUsdt || 1) * 100}
            warningAt={50}
            criticalAt={90}
          />
          <RiskGauge
            label="Exposure"
            value={parseFloat(current.totalExposureUsdt) / (parameters.maxTotalExposureUsdt || 1) * 100}
            warningAt={60}
            criticalAt={90}
          />
          <RiskGauge
            label="Positions"
            value={(current.openPositionsCount / (parameters.maxPositionsCount || 1)) * 100}
            warningAt={80}
            criticalAt={100}
            unit=""
            decimals={0}
          />

          <div className="border-t border-gray-700/50 pt-3 text-xs space-y-2">
            <div className="flex justify-between text-gray-500">
              <span>Peak equity</span>
              <span className="font-mono text-gray-300">${parseFloat(current.peakEquity).toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-gray-500">
              <span>Current equity</span>
              <span className="font-mono text-gray-300">${parseFloat(current.currentEquity).toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-gray-500">
              <span>Total exposure</span>
              <span className="font-mono text-gray-300">${parseFloat(current.totalExposureUsdt).toFixed(2)}</span>
            </div>
          </div>
        </div>

        {/* Parameter editor */}
        <div className="rounded-xl border border-gray-700/50 bg-gray-800/50 p-5">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-gray-400">Parameters</h2>
          <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
            {PARAM_GROUPS.map((group) => (
              <div key={group.label}>
                <h3 className="mb-2 text-xs font-semibold text-gray-500 uppercase tracking-wider">{group.label}</h3>
                <div className="space-y-2">
                  {group.fields.map(({ name, label, unit }) => {
                    const val = parameters[name];
                    if (val === undefined) return null;
                    return (
                      <div key={name} className="flex items-center gap-3">
                        <label className="w-44 shrink-0 text-xs text-gray-400">
                          {label}{unit ? <span className="ml-1 text-gray-600">({unit})</span> : ''}
                        </label>
                        <input
                          name={name}
                          type="number"
                          defaultValue={Number(val)}
                          step="any"
                          className="flex-1 rounded-lg bg-gray-700 px-3 py-1.5 text-sm font-mono text-white outline-none focus:ring-1 focus:ring-blue-500"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            <button
              type="submit"
              disabled={saving}
              className={clsx(
                'mt-2 w-full rounded-lg py-2 text-sm font-semibold text-white transition-colors',
                saved
                  ? 'bg-green-600 hover:bg-green-700'
                  : 'bg-blue-600 hover:bg-blue-700',
                'disabled:opacity-50',
              )}
            >
              {saving ? 'Saving…' : saved ? 'Saved!' : 'Save Parameters'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
