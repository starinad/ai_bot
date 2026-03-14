import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { PortfolioManager } from '../../portfolio/PortfolioManager.js';

export function createAccountRouter(portfolio: PortfolioManager): Router {
  const router = Router();

  router.use(requireAuth);

  router.get('/account', (_req, res) => {
    const account = portfolio.getAccount();
    if (!account) {
      res.status(503).json({ error: 'Account data not yet available' });
      return;
    }
    res.json(account);
  });

  router.get('/positions', (_req, res) => {
    res.json(portfolio.getOpenPositions());
  });

  router.get('/trades', (req, res) => {
    const limit = Math.min(Number(req.query['limit'] ?? 100), 1000);
    res.json(portfolio.getTradeHistory(limit));
  });

  router.get('/performance', (_req, res) => {
    res.json(portfolio.getPerformanceMetrics());
  });

  return router;
}
