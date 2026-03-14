import { useState } from 'react';
import { Zap, ZapOff, Settings, ChevronDown, ChevronUp } from 'lucide-react';
import { clsx } from 'clsx';
import { PageHeader } from '../../components/common/PageHeader.js';
import { StatusBadge } from '../../components/common/StatusBadge.js';
import { Modal } from '../../components/common/Modal.js';
import { strategyApi } from '../../services/rest/strategy.api.js';
import { useSystemStore } from '../../store/systemStore.js';
import { usePolling } from '../../hooks/usePolling.js';
import { StrategyState } from '../../types/index.js';
import { apiClient } from '../../services/rest/api.js';

export function StrategiesPage() {
  const { strategies, setStrategies } = useSystemStore();
  const [editTarget, setEditTarget] = useState<StrategyState | null>(null);
  const [params, setParams] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  usePolling(async () => {
    try {
      const data = await strategyApi.getAll();
      setStrategies(data);
    } catch { /* ignore */ }
  }, 10_000);

  const refresh = async () => {
    const data = await strategyApi.getAll();
    setStrategies(data);
  };

  const handleToggle = async (s: StrategyState) => {
    if (s.status === 'ENABLED') {
      if (!window.confirm('Disable ' + s.config.name + '?')) return;
      await strategyApi.disable(s.id, 'manual');
    } else {
      await strategyApi.enable(s.id);
    }
    await refresh();
  };

  const openEdit = (s: StrategyState) => {
    setEditTarget(s);
    const p: Record<string, string> = {};
    if (s.config.parameters) {
      for (const [k, v] of Object.entries(s.config.parameters)) {
        p[k] = String(v);
      }
    }
    setParams(p);
  };

  const handleSaveParams = async () => {
    if (!editTarget) return;
    setSaving(true);
    try {
      const coerced: Record<string, number | string | boolean> = {};
      for (const [k, v] of Object.entries(params)) {
        const n = Number(v);
        coerced[k] = isNaN(n) ? v : n;
      }
      await apiClient.patch('/strategies/' + editTarget.id + '/parameters', coerced);
      await refresh();
      setEditTarget(null);
    } catch (err) {
      alert('Failed to save: ' + (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Strategies"
        subtitle={strategies.length + ' loaded · ' + strategies.filter(s => s.status === 'ENABLED').length + ' active'}
      />

      {strategies.length === 0 ? (
        <div className="flex h-64 items-center justify-center rounded-xl border border-gray-700/50 bg-gray-800/50">
          <p className="text-gray-500">No strategies loaded</p>
        </div>
      ) : (
        <div className="space-y-4">
          {strategies.map((s) => (
            <div key={s.id} className="rounded-xl border border-gray-700/50 bg-gray-800/50 overflow-hidden">
              <div className="flex items-start justify-between p-5">
                <div className="flex-1">
                  <div className="flex items-center gap-3">
                    <h3 className="font-semibold text-white">{s.config.name}</h3>
                    <StatusBadge status={s.status} />
                  </div>
                  <p className="mt-0.5 text-xs text-gray-500">{s.id}</p>
                  <p className="mt-1 text-sm text-gray-400">{s.config.description}</p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {s.config.symbols?.map((sym) => (
                      <span key={sym} className="rounded bg-gray-700/50 px-2 py-0.5 text-xs text-gray-300">{sym}</span>
                    ))}
                    {s.config.intervals?.map((iv) => (
                      <span key={iv} className="rounded bg-blue-500/10 px-2 py-0.5 text-xs text-blue-400">{iv}</span>
                    ))}
                  </div>
                </div>
                <div className="ml-4 flex items-center gap-2 shrink-0">
                  <button onClick={() => openEdit(s)} className="rounded p-1.5 text-gray-400 hover:bg-gray-700/50 hover:text-white" title="Edit parameters">
                    <Settings className="h-4 w-4" />
                  </button>
                  <button onClick={() => void handleToggle(s)} className="rounded p-1.5 text-gray-400 hover:bg-gray-700/50 hover:text-white" title={s.status === 'ENABLED' ? 'Disable' : 'Enable'}>
                    {s.status === 'ENABLED'
                      ? <ZapOff className="h-4 w-4 text-yellow-400" />
                      : <Zap className="h-4 w-4 text-green-400" />}
                  </button>
                  <button onClick={() => setExpanded(expanded === s.id ? null : s.id)} className="rounded p-1.5 text-gray-400 hover:bg-gray-700/50 hover:text-white">
                    {expanded === s.id ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-px bg-gray-700/30">
                {[
                  { label: 'Signals Today', value: String(s.todaySignalsCount) },
                  { label: 'Open Positions', value: String(s.openPositionsCount) },
                  { label: 'Win Rate', value: (s.performance.winRate * 100).toFixed(1) + '%' },
                  { label: 'Total PnL', value: '$' + parseFloat(s.performance.totalPnl).toFixed(2), color: parseFloat(s.performance.totalPnl) >= 0 ? 'text-green-400' : 'text-red-400' },
                ].map(({ label, value, color }) => (
                  <div key={label} className="bg-gray-800/50 p-3 text-center">
                    <p className="text-xs text-gray-500">{label}</p>
                    <p className={clsx('mt-0.5 font-mono font-bold', color ?? 'text-white')}>{value}</p>
                  </div>
                ))}
              </div>

              {expanded === s.id && s.config.parameters && (
                <div className="border-t border-gray-700/50 p-5">
                  <h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-gray-500">Parameters</h4>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {Object.entries(s.config.parameters).map(([k, v]) => (
                      <div key={k} className="rounded-lg bg-gray-700/30 p-3">
                        <p className="text-xs text-gray-500 mb-1">{k}</p>
                        <p className="font-mono text-sm text-white">{String(v)}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <Modal open={editTarget !== null} onClose={() => setEditTarget(null)} title={'Edit Parameters — ' + (editTarget?.config.name ?? '')} size="lg">
        {editTarget && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              {Object.entries(params).map(([key, val]) => (
                <div key={key}>
                  <label className="mb-1 block text-xs text-gray-400">{key}</label>
                  <input
                    type="text"
                    value={val}
                    onChange={(e) => setParams((p) => ({ ...p, [key]: e.target.value }))}
                    className="w-full rounded-lg bg-gray-700 px-3 py-2 text-sm font-mono text-white outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              ))}
            </div>
            <div className="border-t border-gray-700/50 pt-4 flex justify-between items-center">
              <p className="text-xs text-gray-500">Changes take effect on next signal</p>
              <div className="flex gap-3">
                <button onClick={() => setEditTarget(null)} className="rounded-lg border border-gray-600 px-4 py-2 text-sm text-gray-400 hover:bg-gray-700 hover:text-white">Cancel</button>
                <button onClick={() => void handleSaveParams()} disabled={saving} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                  {saving ? 'Saving…' : 'Save Parameters'}
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
