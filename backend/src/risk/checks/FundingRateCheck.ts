import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

/**
 * Filters trades based on the current perpetual-futures funding rate.
 *
 * Binance funding convention:
 *   rate > 0  →  longs pay shorts
 *   rate < 0  →  shorts pay longs
 *
 * A position that continuously pays funding erodes returns.
 * This check rejects trades when the funding cost is extreme:
 *
 *   - WARN:   |rate| > fundingRateWarnThreshold
 *   - REJECT: |rate| > fundingRateRejectThreshold  AND  the direction is
 *             the paying side (unfavourable for this trade)
 *
 * If market data is unavailable the check passes with a warning so that
 * an absent data feed does not block all trading.
 */
export class FundingRateCheck extends RiskCheck {
  readonly name = 'FundingRateCheck';

  evaluate({ signal, parameters, marketData }: RiskCheckContext): RiskCheckOutcome {
    const fundingRate = marketData?.fundingRate;

    if (fundingRate === undefined) {
      return {
        passed:  true,
        warning: 'Funding rate unavailable — check skipped',
      };
    }

    const absRate   = Math.abs(fundingRate);
    const isLong    = signal.direction === 'LONG';
    // Is this position on the paying side?
    const isPaying  = (isLong && fundingRate > 0) || (!isLong && fundingRate < 0);
    const warnThresh   = parameters.fundingRateWarnThreshold;
    const rejectThresh = parameters.fundingRateRejectThreshold;

    // Always warn when rate is elevated regardless of direction
    if (absRate > warnThresh) {
      const annualised = absRate * 3 * 365 * 100; // 3 payments/day × 365 days
      const warning =
        `Elevated funding rate: ${(fundingRate * 100).toFixed(4)}% ` +
        `(≈${annualised.toFixed(1)}% APR). ` +
        (isPaying ? 'This position PAYS funding.' : 'This position RECEIVES funding.');

      if (absRate > rejectThresh && isPaying) {
        return {
          passed: false,
          reason:
            `Funding rate ${(fundingRate * 100).toFixed(4)}% exceeds reject threshold ` +
            `${(rejectThresh * 100).toFixed(4)}% and this ${signal.direction} position ` +
            `would be on the paying side. Trade rejected to avoid excessive carry cost.`,
        };
      }

      return { passed: true, warning };
    }

    return { passed: true };
  }
}
