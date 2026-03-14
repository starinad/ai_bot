import { Router } from 'express';
import { requireAuth, requireAdmin } from '../middleware/auth.middleware.js';
import { StrategyEngine } from '../../strategies/StrategyEngine.js';
import { eventBus } from '../../events/EventBus.js';
import { EVENT_TYPES } from '../../events/event.constants.js';

export function createStrategyRouter(strategyEngine: StrategyEngine): Router {
  const router = Router();

  router.get('/strategies', requireAuth, (_req, res) => {
    res.json(strategyEngine.getAllStates());
  });

  router.get('/strategies/:id', requireAuth, (req, res) => {
    const state = strategyEngine.getState(req.params['id']!);
    if (!state) {
      res.status(404).json({ error: 'Strategy not found' });
      return;
    }
    res.json(state);
  });

  router.post('/strategies/:id/enable', requireAdmin, (req, res) => {
    const id    = req.params['id']!;
    const state = strategyEngine.getState(id);
    if (!state) {
      res.status(404).json({ error: 'Strategy not found' });
      return;
    }
    eventBus.publish(EVENT_TYPES.STRATEGY_ENABLED, {
      strategyId: id,
      config:     state.config,
    }, 'API');
    res.json({ success: true });
  });

  router.post('/strategies/:id/disable', requireAdmin, (req, res) => {
    const id = req.params['id']!;
    const { reason } = req.body as { reason?: string };
    eventBus.publish(EVENT_TYPES.STRATEGY_DISABLED, {
      strategyId: id,
      reason:     reason ?? 'manual',
    }, 'API');
    res.json({ success: true });
  });

  /**
   * PATCH /strategies/:id/parameters — hot-reload a strategy with new parameters.
   *
   * The strategy is unloaded and immediately re-loaded with the merged config.
   * If the reload fails (e.g. unknown strategy type), the original config is
   * restored so the strategy continues running.
   */
  router.patch('/strategies/:id/parameters', requireAdmin, (req, res) => {
    const id    = req.params['id']!;
    const state = strategyEngine.getState(id);
    if (!state) {
      res.status(404).json({ error: 'Strategy not found' });
      return;
    }

    const newParams     = req.body as Record<string, unknown>;
    // Cast via unknown to merge parameters without fighting the index signature
    const originalConfig = state.config as unknown as {
      parameters?: Record<string, unknown>;
      [key: string]: unknown;
    };
    const updatedConfig = {
      ...originalConfig,
      parameters: { ...(originalConfig.parameters ?? {}), ...newParams },
    };

    // Unload first — loadStrategy() throws if the ID is already registered.
    strategyEngine.unloadStrategy(id);

    try {
      strategyEngine.loadStrategy(updatedConfig as Parameters<typeof strategyEngine.loadStrategy>[0]);
    } catch (err) {
      // Reload failed: restore original config so the strategy keeps running.
      try {
        strategyEngine.loadStrategy(state.config as Parameters<typeof strategyEngine.loadStrategy>[0]);
      } catch {
        // Should never happen — original config was valid moments ago.
      }
      res.status(500).json({
        error: `Failed to reload strategy with new parameters: ${(err as Error).message}`,
      });
      return;
    }

    res.json({ success: true, state: strategyEngine.getState(id) });
  });

  return router;
}
