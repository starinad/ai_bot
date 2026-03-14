import { create } from 'zustand';
import { TradeRecord } from '../types/index.js';

interface TradesStore {
  trades: TradeRecord[];
  total: number;
  setTrades: (trades: TradeRecord[], total?: number) => void;
  prependTrade: (trade: TradeRecord) => void;
}

export const useTradesStore = create<TradesStore>((set) => ({
  trades: [],
  total: 0,

  setTrades: (trades, total) =>
    set({ trades, total: total ?? trades.length }),

  prependTrade: (trade) =>
    set((state) => ({
      trades: [trade, ...state.trades].slice(0, 500),
      total: state.total + 1,
    })),
}));
