import { apiClient } from './api.js';
import { RiskMetrics, RiskParameters, TradingMode, SystemHealth } from '../../types/index.js';

export const riskApi = {
  getMetrics: async (): Promise<RiskMetrics> => {
    const res = await apiClient.get<RiskMetrics>('/risk/metrics');
    return res.data;
  },

  updateParameters: async (params: Partial<RiskParameters>): Promise<RiskParameters> => {
    const res = await apiClient.patch<{ parameters: RiskParameters }>('/risk/parameters', params);
    return res.data.parameters;
  },

  halt: async (reason: string): Promise<void> => {
    await apiClient.post('/control/halt', { reason, authorizedBy: 'dashboard' });
  },

  resume: async (): Promise<void> => {
    await apiClient.post('/control/resume', { authorizedBy: 'dashboard' });
  },

  setMode: async (mode: TradingMode): Promise<void> => {
    await apiClient.post('/control/mode', { mode, authorizedBy: 'dashboard' });
  },

  getHealth: async (): Promise<SystemHealth> => {
    const res = await apiClient.get<SystemHealth>('/health');
    return res.data;
  },
};
