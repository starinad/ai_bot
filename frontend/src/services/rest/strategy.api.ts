import { apiClient } from './api.js';
import { StrategyState } from '../../types/index.js';

export const strategyApi = {
  getAll: async (): Promise<StrategyState[]> => {
    const res = await apiClient.get<StrategyState[]>('/strategies');
    return res.data;
  },

  enable: async (id: string): Promise<void> => {
    await apiClient.post(`/strategies/${id}/enable`);
  },

  disable: async (id: string, reason?: string): Promise<void> => {
    await apiClient.post(`/strategies/${id}/disable`, { reason });
  },
};
