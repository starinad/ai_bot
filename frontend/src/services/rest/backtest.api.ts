import { apiClient } from './api.js';
import { BacktestSummary, BacktestResult } from '../../types/index.js';

export const backtestApi = {
  list: async (limit = 50, offset = 0): Promise<BacktestSummary[]> => {
    const res = await apiClient.get<BacktestSummary[]>('/backtests', { params: { limit, offset } });
    return res.data;
  },

  get: async (runId: string): Promise<BacktestResult> => {
    const res = await apiClient.get<BacktestResult>(`/backtests/${runId}`);
    return res.data;
  },

  delete: async (runId: string): Promise<void> => {
    await apiClient.delete(`/backtests/${runId}`);
  },
};
