import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireAdmin } from '../middleware/auth.middleware.js';
import { RiskManager } from '../../risk/RiskManager.js';
import { TradingEngine } from '../../services/TradingEngine.js';

// ─── Risk parameter validation ────────────────────────────────────────────────
//
// All fields are optional (partial update).  Unknown keys are rejected (.strict())
// to prevent silent typos from reaching production.
//
// Ranges are intentionally conservative — callers wanting to disable a guard
// must set it to the maximum allowed value, not zero.

const riskParamPatchSchema = z.object({
  // Position limits
  maxPositionSizeUsdt:          z.number().positive().optional(),
  maxTotalExposureUsdt:         z.number().positive().optional(),
  maxPositionsCount:            z.number().int().min(1).max(100).optional(),
  maxLeverage:                  z.number().min(1).max(125).optional(),
  maxPositionSizePercent:       z.number().min(0.1).max(100).optional(),

  // Risk per trade
  maxRiskPerTradePercent:       z.number().min(0.01).max(10).optional(),

  // Loss limits
  maxDailyLossUsdt:             z.number().positive().optional(),
  maxDailyLossPercent:          z.number().min(0.1).max(100).optional(),
  maxDrawdownPercent:           z.number().min(1).max(100).optional(),

  // Drawdown graduated response
  drawdownWarningPercent:       z.number().min(1).max(100).optional(),
  drawdownReduceSizePercent:    z.number().min(1).max(100).optional(),
  drawdownBlockEntryPercent:    z.number().min(1).max(100).optional(),
  drawdownEmergencyPercent:     z.number().min(1).max(100).optional(),

  // Trade-count limit
  maxDailyTrades:               z.number().int().min(0).max(1000).optional(),

  // Margin safety
  minAvailableMarginPercent:    z.number().min(0).max(100).optional(),

  // Liquidation protection
  minLiquidationBufferPercent:  z.number().min(0).max(50).optional(),

  // Funding rate filter
  fundingRateWarnThreshold:     z.number().min(0).optional(),
  fundingRateRejectThreshold:   z.number().min(0).optional(),

  // Volatility filter
  atrWarnPercent:               z.number().min(0).optional(),
  atrRejectPercent:             z.number().min(0).optional(),

  // Order-book liquidity
  minBookLiquidityUsdt:         z.number().min(0).optional(),

  // Consecutive-loss cooldown
  consecutiveLossCooldownCount: z.number().int().min(0).optional(),
  consecutiveLossCooldownMs:    z.number().min(0).optional(),

  // Signal controls
  signalCooldownMs:             z.number().min(0).optional(),
  maxSlippagePercent:           z.number().min(0).max(10).optional(),

  // Symbol lists
  allowedSymbols:               z.array(z.string()).optional(),
  blacklistedSymbols:           z.array(z.string()).optional(),

  // Hard circuit breaker
  consecutiveLossLimit:         z.number().int().min(1).max(50).optional(),
  circuitBreakerResetMs:        z.number().min(0).optional(),
}).strict();

// ─── Router ───────────────────────────────────────────────────────────────────

export function createRiskRouter(riskManager: RiskManager, tradingEngine: TradingEngine): Router {
  const router = Router();

  router.get('/risk/metrics', requireAuth, (_req, res) => {
    res.json(riskManager.getMetrics());
  });

  router.get('/risk/parameters', requireAuth, (_req, res) => {
    res.json(riskManager.getMetrics().parameters);
  });

  router.patch('/risk/parameters', requireAdmin, (req, res) => {
    const parsed = riskParamPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error:   'Invalid risk parameter update',
        details: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }
    riskManager.updateParameters(parsed.data);
    res.json({ success: true, parameters: riskManager.getMetrics().parameters });
  });

  router.post('/control/halt', requireAdmin, (req, res) => {
    const { reason, authorizedBy } = req.body as { reason?: string; authorizedBy?: string };
    // riskManager.halt() sets isHalted=true AND publishes SYSTEM_HALTED (single source of truth).
    // tradingEngine.setMode() cancels open orders but does NOT re-publish the event.
    riskManager.halt(reason ?? 'Manual halt via API');
    tradingEngine.setMode('HALTED', authorizedBy ?? 'api');
    res.json({ success: true, mode: tradingEngine.getMode() });
  });

  router.post('/control/resume', requireAdmin, (req, res) => {
    const { authorizedBy } = req.body as { authorizedBy?: string };
    // tradingEngine.setMode() transitions to PAPER and calls riskManager.resume() internally.
    // Do NOT call riskManager.resume() here — that would emit SYSTEM_RESUMED twice.
    tradingEngine.setMode('PAPER', authorizedBy ?? 'api');
    res.json({ success: true, mode: tradingEngine.getMode() });
  });

  router.post('/control/mode', requireAdmin, (req, res) => {
    const { mode, authorizedBy } = req.body as {
      mode: 'LIVE' | 'PAPER' | 'HALTED';
      authorizedBy?: string;
    };
    if (mode === 'HALTED') {
      // Route through halt path to ensure isHalted is set and SYSTEM_HALTED fires once.
      riskManager.halt(`Mode set to HALTED by ${authorizedBy ?? 'api'}`);
    }
    tradingEngine.setMode(mode, authorizedBy ?? 'api');
    res.json({ success: true, mode: tradingEngine.getMode() });
  });

  return router;
}
