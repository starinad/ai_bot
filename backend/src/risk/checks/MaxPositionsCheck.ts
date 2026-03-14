import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

export class MaxPositionsCheck extends RiskCheck {
  readonly name = 'MaxPositionsCheck';

  evaluate({ parameters, state }: RiskCheckContext): RiskCheckOutcome {
    if (state.openPositionsCount >= parameters.maxPositionsCount) {
      return {
        passed: false,
        reason: `Max open positions reached: ${state.openPositionsCount}/${parameters.maxPositionsCount}`,
      };
    }
    return { passed: true };
  }
}
