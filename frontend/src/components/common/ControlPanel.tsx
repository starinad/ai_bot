import { useState } from 'react';
import { Play, AlertOctagon, ChevronDown } from 'lucide-react';
import { clsx } from 'clsx';
import { riskApi } from '../../services/rest/risk.api.js';
import { useRiskStore } from '../../store/riskStore.js';
import { TradingMode } from '../../types/index.js';

const MODE_CONFIG: Record<TradingMode, { label: string; color: string }> = {
  LIVE:   { label: 'LIVE',   color: 'text-green-400 border-green-500/50 bg-green-500/10' },
  PAPER:  { label: 'PAPER',  color: 'text-blue-400  border-blue-500/50  bg-blue-500/10'  },
  HALTED: { label: 'HALTED', color: 'text-red-400   border-red-500/50   bg-red-500/10'   },
};

export function ControlPanel() {
  const { mode, setMode } = useRiskStore();
  const [loading, setLoading] = useState(false);
  const [dropOpen, setDropOpen] = useState(false);

  const cfg = MODE_CONFIG[mode];

  const handleHaltResume = async () => {
    if (loading) return;
    setLoading(true);
    try {
      if (mode === 'HALTED') {
        await riskApi.resume();
        setMode('PAPER');
      } else {
        if (!window.confirm('Halt all trading now? This stops all active strategies.')) return;
        await riskApi.halt('Manual halt via dashboard');
        setMode('HALTED');
      }
    } catch (err) {
      console.error('Halt/resume failed:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleSetMode = async (newMode: TradingMode) => {
    setDropOpen(false);
    if (newMode === mode || loading) return;
    setLoading(true);
    try {
      await riskApi.setMode(newMode);
      setMode(newMode);
    } catch (err) {
      console.error('Set mode failed:', err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      {/* Mode selector */}
      <div className="relative">
        <button
          onClick={() => setDropOpen((o) => !o)}
          disabled={loading}
          className={clsx(
            'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold transition-colors',
            'disabled:opacity-50',
            cfg.color,
          )}
        >
          {cfg.label}
          <ChevronDown className="h-3 w-3" />
        </button>

        {dropOpen && (
          <div className="absolute right-0 top-full z-10 mt-1 w-32 overflow-hidden rounded-lg border border-gray-700 bg-gray-800 shadow-xl">
            {(Object.keys(MODE_CONFIG) as TradingMode[]).map((m) => (
              <button
                key={m}
                onClick={() => void handleSetMode(m)}
                className={clsx(
                  'w-full px-4 py-2 text-left text-sm transition-colors hover:bg-gray-700',
                  m === mode ? 'text-white font-semibold' : 'text-gray-400',
                )}
              >
                {m}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Halt / Resume */}
      <button
        onClick={() => void handleHaltResume()}
        disabled={loading}
        className={clsx(
          'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold transition-all',
          'disabled:cursor-not-allowed disabled:opacity-50',
          mode === 'HALTED'
            ? 'border-green-500/50 bg-green-500/10 text-green-400 hover:bg-green-500/20'
            : 'border-red-500/50   bg-red-500/10   text-red-400   hover:bg-red-500/20',
        )}
      >
        {mode === 'HALTED'
          ? <><Play className="h-3.5 w-3.5" /> Resume</>
          : <><AlertOctagon className="h-3.5 w-3.5" /> Halt</>
        }
      </button>
    </div>
  );
}
