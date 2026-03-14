import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

/**
 * Rejects new entries once the daily trade-count cap is reached.
 *
 * The counter is incremented in `RiskManager.evaluate()` when a trade is
 * approved, and reset to zero at each calendar-day rollover in
 * `RiskManager.updateAccount()`.
 */
export class MaxTradesPerDayCheck extends RiskCheck {
  readonly name = 'MaxTradesPerDayCheck';

  evaluate({ parameters, state }: RiskCheckContext): RiskCheckOutcome {
    const max = parameters.maxDailyTrades;
    if (max <= 0) return { passed: true }; // 0 = unlimited

    if (state.dailyTradesCount >= max) {
      return {
        passed: false,
        reason: `Daily trade limit reached: ${state.dailyTradesCount}/${max} trades today`,
      };
    }

    const remaining = max - state.dailyTradesCount;
    const warning   = remaining <= 2
      ? `Only ${remaining} trade(s) remaining today`
      : undefined;

    return { passed: true, warning };
  }
}
