import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

/**
 * ATR-based volatility filter.
 *
 * Extremely volatile markets generate larger slippage, wider spreads, and
 * unpredictable fills.  This check uses the ATR-to-price ratio as a
 * normalised volatility measure:
 *
 *   atrPercent = ATR / currentPrice × 100
 *
 * Thresholds (configurable):
 *   atrWarnPercent   — emit warning, allow trade
 *   atrRejectPercent — reject trade
 *
 * If ATR data is unavailable (market data not yet seeded) the check passes
 * with a warning so a cold-start does not block all entries.
 */
export class VolatilityCheck extends RiskCheck {
  readonly name = 'VolatilityCheck';

  evaluate({ signal, parameters, marketData }: RiskCheckContext): RiskCheckOutcome {
    // Accept either a pre-computed percentage or raw atr + markPrice
    let atrPct = marketData?.atrPercent;

    if (atrPct === undefined && marketData?.atr !== undefined && marketData.markPrice) {
      const price = marketData.markPrice > 0 ? marketData.markPrice : parseFloat(signal.entryPrice);
      atrPct = (marketData.atr / price) * 100;
    }

    if (atrPct === undefined) {
      return {
        passed:  true,
        warning: 'ATR data unavailable — volatility check skipped',
      };
    }

    const warnThresh   = parameters.atrWarnPercent;
    const rejectThresh = parameters.atrRejectPercent;

    if (atrPct >= rejectThresh) {
      return {
        passed: false,
        reason:
          `Volatility too high: ATR=${atrPct.toFixed(3)}% of price ` +
          `(reject threshold: ${rejectThresh}%). ` +
          `Wait for calmer conditions before entering.`,
      };
    }

    if (atrPct >= warnThresh) {
      return {
        passed:  true,
        warning: `Elevated volatility: ATR=${atrPct.toFixed(3)}% of price (warn threshold: ${warnThresh}%)`,
      };
    }

    return { passed: true };
  }
}
