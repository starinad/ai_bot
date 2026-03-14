import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

/**
 * Soft cooldown after consecutive losses.
 *
 * Unlike the hard circuit-breaker halt (which requires a manual `resume()`),
 * this check imposes a time-limited pause that expires automatically.
 *
 * When `consecutiveLosses >= consecutiveLossCooldownCount` the check reads
 * `state.cooldownUntil`.  If the deadline is in the future the trade is
 * rejected with the remaining wait time shown.  Once expired, trading resumes
 * automatically — no manual intervention required.
 *
 * `state.cooldownUntil` is set by `RiskManager.recordTradePnl()` whenever
 * the cooldown threshold is crossed.
 */
export class ConsecutiveLossCooldownCheck extends RiskCheck {
  readonly name = 'ConsecutiveLossCooldownCheck';

  evaluate({ parameters, state }: RiskCheckContext): RiskCheckOutcome {
    const triggerCount = parameters.consecutiveLossCooldownCount;
    if (triggerCount <= 0) return { passed: true }; // disabled

    const now = Date.now();

    if (state.cooldownUntil > now) {
      const remainSec = Math.ceil((state.cooldownUntil - now) / 1_000);
      const remainMin = (remainSec / 60).toFixed(1);
      return {
        passed: false,
        reason:
          `Cooldown active after ${state.consecutiveLosses} consecutive ` +
          `losses (${triggerCount} required). ` +
          `Resumes in ${remainMin} min (${remainSec}s).`,
      };
    }

    // Cooldown has expired but losses count is still elevated — just warn.
    if (state.consecutiveLosses >= triggerCount) {
      return {
        passed:  true,
        warning: `${state.consecutiveLosses} consecutive losses — stay cautious`,
      };
    }

    return { passed: true };
  }
}
