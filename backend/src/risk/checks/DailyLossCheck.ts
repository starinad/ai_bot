import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';
import Decimal from 'decimal.js';

export class DailyLossCheck extends RiskCheck {
  readonly name = 'DailyLossCheck';

  evaluate({ parameters, state, account }: RiskCheckContext): RiskCheckOutcome {
    const dailyPnl = new Decimal(state.dailyRealizedPnl);
    const equity = new Decimal(account.totalMarginBalance);

    // Check absolute daily loss limit
    if (dailyPnl.lt(-Math.abs(parameters.maxDailyLossUsdt))) {
      return {
        passed: false,
        reason: `Daily loss limit reached: $${dailyPnl.toFixed(2)} (limit: -$${parameters.maxDailyLossUsdt})`,
      };
    }

    // Check percent daily loss limit
    if (equity.gt(0)) {
      const dailyLossPct = dailyPnl.div(equity).mul(100).abs();
      if (dailyLossPct.gt(parameters.maxDailyLossPercent) && dailyPnl.lt(0)) {
        return {
          passed: false,
          reason: `Daily loss ${dailyLossPct.toFixed(2)}% exceeds limit of ${parameters.maxDailyLossPercent}%`,
        };
      }
    }

    return { passed: true };
  }
}
