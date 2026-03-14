import { create } from 'zustand';
import { SystemHealth, StrategyState } from '../types/index.js';

interface SystemStore {
  health: SystemHealth | null;
  strategies: StrategyState[];
  wsConnected: boolean;
  wsReconnecting: boolean;
  lastEventAt: number | null;

  setHealth: (health: SystemHealth) => void;
  setStrategies: (strategies: StrategyState[]) => void;
  updateStrategy: (strategy: StrategyState) => void;
  setWsConnected: (connected: boolean) => void;
  setWsReconnecting: (reconnecting: boolean) => void;
  setLastEventAt: (ts: number) => void;
}

export const useSystemStore = create<SystemStore>((set) => ({
  health: null,
  strategies: [],
  wsConnected: false,
  wsReconnecting: false,
  lastEventAt: null,

  setHealth: (health) => set({ health }),

  setStrategies: (strategies) => set({ strategies }),

  updateStrategy: (strategy) =>
    set((state) => ({
      strategies: state.strategies.some(s => s.id === strategy.id)
        ? state.strategies.map(s => s.id === strategy.id ? strategy : s)
        : [...state.strategies, strategy],
    })),

  setWsConnected: (wsConnected) => set({ wsConnected }),
  setWsReconnecting: (wsReconnecting) => set({ wsReconnecting }),
  setLastEventAt: (lastEventAt) => set({ lastEventAt }),
}));
