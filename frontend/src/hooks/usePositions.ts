import { useAccountStore } from '../store/accountStore.js';
import { accountApi } from '../services/rest/account.api.js';
import { usePolling } from './usePolling.js';

export function usePositions() {
  const { positions, account, trades, performance } = useAccountStore();

  usePolling(async () => {
    try {
      const [acc, pos, perf] = await Promise.all([
        accountApi.getAccount(),
        accountApi.getPositions(),
        accountApi.getPerformance(),
      ]);
      useAccountStore.getState().setAccount(acc);
      useAccountStore.getState().setPositions(pos);
      useAccountStore.getState().setPerformance(perf);
    } catch {
      // silently fail — WS updates will keep positions fresh
    }
  }, 15_000);

  return { positions, account, trades, performance };
}
