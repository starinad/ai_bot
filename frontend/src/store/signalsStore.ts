import { create } from 'zustand';
import { Signal } from '../types/index.js';

interface SignalsStore {
  signals: Signal[];
  addSignal: (signal: Signal) => void;
  updateSignal: (id: string, updates: Partial<Signal>) => void;
}

export const useSignalsStore = create<SignalsStore>((set) => ({
  signals: [],

  addSignal: (signal) =>
    set((state) => ({
      signals: [signal, ...state.signals].slice(0, 200),
    })),

  updateSignal: (id, updates) =>
    set((state) => ({
      signals: state.signals.map(s => s.id === id ? { ...s, ...updates } : s),
    })),
}));
