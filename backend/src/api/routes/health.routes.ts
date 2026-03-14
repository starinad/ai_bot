import { Router } from 'express';
import { eventBus } from '../../events/EventBus.js';
import { TradingEngine } from '../../services/TradingEngine.js';

export function createHealthRouter(tradingEngine: TradingEngine): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    const stats = eventBus.getMetrics();
    res.json({
      status: 'ok',
      mode: tradingEngine.getMode(),
      timestamp: Date.now(),
      eventBus: stats,
      uptime: process.uptime(),
      memory: process.memoryUsage(),
    });
  });

  return router;
}
