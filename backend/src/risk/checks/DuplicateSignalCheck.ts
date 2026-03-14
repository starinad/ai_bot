import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

export class DuplicateSignalCheck extends RiskCheck {
  readonly name = 'DuplicateSignalCheck';
  private readonly recentSignals = new Map<string, number>(); // key -> timestamp

  evaluate({ signal, parameters }: RiskCheckContext): RiskCheckOutcome {
    const key = `${signal.symbol}:${signal.direction}:${signal.strategyId}`;
    const lastTs = this.recentSignals.get(key);
    const now = Date.now();

    if (lastTs && now - lastTs < parameters.signalCooldownMs) {
      return {
        passed: false,
        reason: `Duplicate signal cooldown: ${signal.symbol} ${signal.direction} (last: ${now - lastTs}ms ago, cooldown: ${parameters.signalCooldownMs}ms)`,
      };
    }

    this.recentSignals.set(key, now);

    // Clean up old entries
    if (this.recentSignals.size > 1000) {
      for (const [k, ts] of this.recentSignals.entries()) {
        if (now - ts > parameters.signalCooldownMs * 10) {
          this.recentSignals.delete(k);
        }
      }
    }

    return { passed: true };
  }
}
