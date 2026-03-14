import { useState } from 'react';
import { AlertOctagon, Play } from 'lucide-react';
import { clsx } from 'clsx';
import { riskApi } from '../../services/rest/risk.api.js';
import { useRiskStore } from '../../store/riskStore.js';

export function HaltButton() {
  const { mode } = useRiskStore();
  const [loading, setLoading] = useState(false);

  const isHalted = mode === 'HALTED';

  const handleClick = async () => {
    if (loading) return;
    setLoading(true);
    try {
      if (isHalted) {
        await riskApi.resume();
        useRiskStore.getState().setMode('PAPER');
      } else {
        const confirm = window.confirm('Halt all trading? This will cancel open orders.');
        if (!confirm) return;
        await riskApi.halt('Manual halt via dashboard');
        useRiskStore.getState().setMode('HALTED');
      }
    } catch (err) {
      console.error('Halt/resume failed:', err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <button
      onClick={() => void handleClick()}
      disabled={loading}
      className={clsx(
        'flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold transition-all',
        'disabled:cursor-not-allowed disabled:opacity-50',
        isHalted
          ? 'border-green-500/50 bg-green-500/10 text-green-400 hover:bg-green-500/20'
          : 'border-red-500/50 bg-red-500/10 text-red-400 hover:bg-red-500/20',
      )}
    >
      {isHalted
        ? <><Play className="h-4 w-4" /> Resume Trading</>
        : <><AlertOctagon className="h-4 w-4" /> Emergency Halt</>
      }
    </button>
  );
}
