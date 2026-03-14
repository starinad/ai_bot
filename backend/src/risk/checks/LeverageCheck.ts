import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

export class LeverageCheck extends RiskCheck {
  readonly name = 'LeverageCheck';

  evaluate({ signal, parameters }: RiskCheckContext): RiskCheckOutcome {
    const requestedLeverage = signal.leverage;
    const maxLeverage = parameters.maxLeverage;

    if (requestedLeverage > maxLeverage) {
      return {
        passed: true, // Pass but adjust
        adjustedLeverage: maxLeverage,
        warning: `Leverage reduced from ${requestedLeverage}x to max ${maxLeverage}x`,
      };
    }

    if (requestedLeverage < 1) {
      return { passed: false, reason: 'Leverage must be at least 1x' };
    }

    return { passed: true, adjustedLeverage: requestedLeverage };
  }
}
