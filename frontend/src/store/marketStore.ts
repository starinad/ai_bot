import { create } from 'zustand';
import { MarkPrice, Candle } from '../types/index.js';

interface MarketStore {
  markPrices: Record<string, MarkPrice>;
  recentCandles: Record<string, Candle[]>; // symbol:interval -> candles
  updateMarkPrice: (mp: MarkPrice) => void;
  updateCandle: (candle: Candle) => void;
}

export const useMarketStore = create<MarketStore>((set) => ({
  markPrices: {},
  recentCandles: {},

  updateMarkPrice: (mp) =>
    set((state) => ({
      markPrices: { ...state.markPrices, [mp.symbol]: mp },
    })),

  updateCandle: (candle) =>
    set((state) => {
      const key = `${candle.symbol}:${candle.interval}`;
      const existing = state.recentCandles[key] ?? [];
      const updated = existing.some(c => c.openTime === candle.openTime)
        ? existing.map(c => c.openTime === candle.openTime ? candle : c)
        : [...existing.slice(-499), candle];
      return { recentCandles: { ...state.recentCandles, [key]: updated } };
    }),
}));
