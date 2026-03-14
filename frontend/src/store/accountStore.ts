import { create } from 'zustand';
import { Account, Position, TradeRecord, PerformanceMetrics } from '../types/index.js';

interface AccountStore {
  account: Account | null;
  positions: Position[];
  trades: TradeRecord[];
  performance: PerformanceMetrics | null;

  setAccount: (account: Account) => void;
  setPositions: (positions: Position[]) => void;
  updatePosition: (position: Position) => void;
  removePosition: (positionId: string) => void;
  setTrades: (trades: TradeRecord[]) => void;
  setPerformance: (metrics: PerformanceMetrics) => void;
}

export const useAccountStore = create<AccountStore>((set) => ({
  account: null,
  positions: [],
  trades: [],
  performance: null,

  setAccount: (account) => set({ account }),

  setPositions: (positions) => set({ positions }),

  updatePosition: (position) =>
    set((state) => ({
      positions: state.positions.some(p => p.id === position.id)
        ? state.positions.map(p => p.id === position.id ? position : p)
        : [...state.positions, position],
    })),

  removePosition: (positionId) =>
    set((state) => ({
      positions: state.positions.filter(p => p.id !== positionId),
    })),

  setTrades: (trades) => set({ trades }),
  setPerformance: (metrics) => set({ performance: metrics }),
}));
