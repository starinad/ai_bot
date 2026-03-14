import { Router } from 'express';
import { requireAuth, requireAdmin } from '../middleware/auth.middleware.js';
import { BacktestRepository } from '../../infrastructure/database/repositories/BacktestRepository.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('BacktestRoutes');

export function createBacktestRouter(): Router {
  const router = Router();
  const repo = new BacktestRepository();

  router.use(requireAuth);

  /** GET /backtests — list summaries */
  router.get('/backtests', async (req, res) => {
    try {
      const limit  = Math.min(Number(req.query['limit']  ?? 50), 200);
      const offset = Number(req.query['offset'] ?? 0);
      const results = await repo.list(limit, offset);
      res.json(results);
    } catch (err) {
      logger.error('Failed to list backtests', { error: (err as Error).message });
      res.status(500).json({ error: 'Failed to list backtests' });
    }
  });

  /** GET /backtests/:runId — full result with trades & equity curve */
  router.get('/backtests/:runId', async (req, res) => {
    try {
      const result = await repo.findByRunId(req.params['runId']!);
      if (!result) {
        res.status(404).json({ error: 'Backtest not found' });
        return;
      }
      res.json(result);
    } catch (err) {
      logger.error('Failed to get backtest', { error: (err as Error).message });
      res.status(500).json({ error: 'Failed to get backtest' });
    }
  });

  /** DELETE /backtests/:runId */
  router.delete('/backtests/:runId', requireAdmin, async (req, res) => {
    try {
      const exists = await repo.exists(req.params['runId']!);
      if (!exists) {
        res.status(404).json({ error: 'Backtest not found' });
        return;
      }
      await repo.delete(req.params['runId']!);
      res.json({ success: true });
    } catch (err) {
      logger.error('Failed to delete backtest', { error: (err as Error).message });
      res.status(500).json({ error: 'Failed to delete backtest' });
    }
  });

  return router;
}
