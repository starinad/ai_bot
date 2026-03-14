import { create } from 'zustand';
import { BacktestSummary, BacktestResult } from '../types/index.js';

interface BacktestStore {
  summaries: BacktestSummary[];
  selected: BacktestResult | null;
  loading: boolean;
  runningId: string | null;
  progress: number;
  setSummaries: (summaries: BacktestSummary[]) => void;
  setSelected: (result: BacktestResult | null) => void;
  setLoading: (loading: boolean) => void;
  setRunning: (runId: string | null) => void;
  setProgress: (progress: number) => void;
  removeSummary: (runId: string) => void;
}

export const useBacktestStore = create<BacktestStore>((set) => ({
  summaries: [],
  selected: null,
  loading: false,
  runningId: null,
  progress: 0,

  setSummaries: (summaries) => set({ summaries }),
  setSelected: (selected) => set({ selected }),
  setLoading: (loading) => set({ loading }),
  setRunning: (runningId) => set({ runningId, progress: runningId ? 0 : 100 }),
  setProgress: (progress) => set({ progress }),
  removeSummary: (runId) =>
    set((state) => ({
      summaries: state.summaries.filter(s => s.runId !== runId),
      selected: state.selected?.runId === runId ? null : state.selected,
    })),
}));
