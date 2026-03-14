import { create } from 'zustand';
import { LogEntry, LogLevel } from '../types/index.js';

interface LogsStore {
  entries: LogEntry[];
  filter: LogLevel | 'all';
  search: string;
  addEntry: (entry: LogEntry) => void;
  setFilter: (filter: LogLevel | 'all') => void;
  setSearch: (search: string) => void;
  clear: () => void;
}

export const useLogsStore = create<LogsStore>((set) => ({
  entries: [],
  filter: 'all',
  search: '',

  addEntry: (entry) =>
    set((state) => ({
      entries: [...state.entries.slice(-999), entry],
    })),

  setFilter: (filter) => set({ filter }),
  setSearch: (search) => set({ search }),
  clear: () => set({ entries: [] }),
}));
