import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

/**
 * Ensures there is an adequate buffer between the entry price and the
 * estimated liquidation price so that the stop-loss fires well before
 * the position is liquidated.
 *
 * Two independent sub-checks are performed:
 *
 * 1. Estimated liq-price buffer
 *    For isolated margin at leverage L the approximate liquidation price is:
 *      LONG:  liqPrice ≈ entry × (1 − 1/L)
 *      SHORT: liqPrice ≈ entry × (1 + 1/L)
 *    The buffer % = 1/L × 100.  If this is below `minLiquidationBufferPercent`
 *    the trade is rejected (leverage is too high relative to the policy).
 *
 * 2. Stop-loss vs liquidation ordering
 *    The stop-loss must be on the safe side of the liquidation price so the
 *    position exits at SL before it gets liquidated.
 */
export class LiquidationProtectionCheck extends RiskCheck {
  readonly name = 'LiquidationProtectionCheck';

  evaluate({ signal, parameters }: RiskCheckContext): RiskCheckOutcome {
    const entry    = parseFloat(signal.entryPrice);
    const stopLoss = parseFloat(signal.stopLoss);
    const leverage = signal.leverage;

    if (entry <= 0 || leverage <= 0) return { passed: true }; // can't check

    const minBuffer = parameters.minLiquidationBufferPercent;

    // ── 1. Leverage-implied liq-price buffer ──────────────────────────────────
    const bufferPct = (1 / leverage) * 100; // approx for isolated margin
    if (bufferPct < minBuffer) {
      return {
        passed: false,
        reason:
          `Leverage ${leverage}x gives only ${bufferPct.toFixed(2)}% buffer to liquidation ` +
          `(minimum required: ${minBuffer}%). Reduce leverage or increase buffer threshold.`,
      };
    }

    // ── 2. Ensure SL fires before liquidation ────────────────────────────────
    const isLong = signal.direction === 'LONG';
    const estLiqPrice = isLong
      ? entry * (1 - 1 / leverage)
      : entry * (1 + 1 / leverage);

    if (isLong) {
      // SL must be above liq price so it triggers first
      if (stopLoss <= estLiqPrice) {
        return {
          passed: false,
          reason:
            `Long stop-loss ${stopLoss.toFixed(4)} is at or below estimated ` +
            `liquidation price ${estLiqPrice.toFixed(4)}. ` +
            `SL would not fire before liquidation.`,
        };
      }
    } else {
      // Short: SL must be below liq price
      if (stopLoss >= estLiqPrice) {
        return {
          passed: false,
          reason:
            `Short stop-loss ${stopLoss.toFixed(4)} is at or above estimated ` +
            `liquidation price ${estLiqPrice.toFixed(4)}. ` +
            `SL would not fire before liquidation.`,
        };
      }
    }

    const slDistPct   = Math.abs(entry - stopLoss) / entry * 100;
    const liqDistPct  = Math.abs(entry - estLiqPrice) / entry * 100;
    const safetyRatio = liqDistPct > 0 ? slDistPct / liqDistPct : 0;

    const warning = safetyRatio > 0.85
      ? `Stop-loss is ${(safetyRatio * 100).toFixed(0)}% of the way to liquidation — consider reducing leverage`
      : undefined;

    return {
      passed: true,
      warning,
    };
  }
}
