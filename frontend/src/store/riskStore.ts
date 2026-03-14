import { create } from 'zustand';
import { RiskMetrics, TradingMode } from '../types/index.js';

interface RiskStore {
  metrics: RiskMetrics | null;
  mode: TradingMode;
  alerts: Array<{ id: string; message: string; level: 'warning' | 'critical'; timestamp: number }>;

  setMetrics: (metrics: RiskMetrics) => void;
  setMode: (mode: TradingMode) => void;
  addAlert: (message: string, level: 'warning' | 'critical') => void;
  dismissAlert: (id: string) => void;
}

export const useRiskStore = create<RiskStore>((set) => ({
  metrics: null,
  mode: 'PAPER',
  alerts: [],

  setMetrics: (metrics) => set({ metrics }),
  setMode: (mode) => set({ mode }),

  addAlert: (message, level) =>
    set((state) => ({
      alerts: [
        ...state.alerts,
        { id: `${Date.now()}`, message, level, timestamp: Date.now() },
      ].slice(-50), // Keep last 50 alerts
    })),

  dismissAlert: (id) =>
    set((state) => ({
      alerts: state.alerts.filter(a => a.id !== id),
    })),
}));
