import { useRiskStore } from '../store/riskStore.js';
import { useSystemStore } from '../store/systemStore.js';
import { riskApi } from '../services/rest/risk.api.js';
import { usePolling } from './usePolling.js';

export function useRiskMetrics() {
  const { metrics, mode, alerts, dismissAlert } = useRiskStore();
  const { health } = useSystemStore();

  usePolling(async () => {
    try {
      const data = await riskApi.getMetrics();
      useRiskStore.getState().setMetrics(data);
    } catch {
      // silently fail — WS will keep data fresh
    }
  }, 5_000);

  usePolling(async () => {
    try {
      const h = await riskApi.getHealth();
      useSystemStore.getState().setHealth(h);
      useRiskStore.getState().setMode(h.mode);
    } catch {
      // silently fail
    }
  }, 10_000);

  return { metrics, mode, alerts, dismissAlert, health };
}
