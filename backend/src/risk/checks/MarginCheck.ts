import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';
import Decimal from 'decimal.js';

export class MarginCheck extends RiskCheck {
  readonly name = 'MarginCheck';

  evaluate({ parameters, account }: RiskCheckContext): RiskCheckOutcome {
    const marginBalance = new Decimal(account.totalMarginBalance);
    if (marginBalance.lte(0)) {
      return { passed: false, reason: 'No margin balance available' };
    }

    const available = new Decimal(account.availableBalance);
    const availablePercent = available.div(marginBalance).mul(100).toNumber();

    if (availablePercent < parameters.minAvailableMarginPercent) {
      return {
        passed: false,
        reason: `Available margin ${availablePercent.toFixed(1)}% below minimum ${parameters.minAvailableMarginPercent}%`,
      };
    }

    if (availablePercent < parameters.minAvailableMarginPercent * 1.5) {
      return {
        passed: true,
        warning: `Available margin is low: ${availablePercent.toFixed(1)}%`,
      };
    }

    return { passed: true };
  }
}
