import { apiClient } from './api.js';
import { Account, Position, TradeRecord, PerformanceMetrics } from '../../types/index.js';

export const accountApi = {
  getAccount: async (): Promise<Account> => {
    const res = await apiClient.get<Account>('/account');
    return res.data;
  },

  getPositions: async (): Promise<Position[]> => {
    const res = await apiClient.get<Position[]>('/positions');
    return res.data;
  },

  getTrades: async (limit = 100): Promise<TradeRecord[]> => {
    const res = await apiClient.get<TradeRecord[]>('/trades', { params: { limit } });
    return res.data;
  },

  getPerformance: async (): Promise<PerformanceMetrics> => {
    const res = await apiClient.get<PerformanceMetrics>('/performance');
    return res.data;
  },
};
