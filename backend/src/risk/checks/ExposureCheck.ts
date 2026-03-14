import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';
import Decimal from 'decimal.js';

export class ExposureCheck extends RiskCheck {
  readonly name = 'ExposureCheck';

  evaluate({ signal, parameters, openPositions }: RiskCheckContext): RiskCheckOutcome {
    // Compute current total notional exposure
    const currentExposure = openPositions.reduce(
      (sum, pos) => sum.plus(new Decimal(pos.size).mul(pos.markPrice)),
      new Decimal(0),
    );

    const maxExposure = new Decimal(parameters.maxTotalExposureUsdt);
    const entryNotional = new Decimal(signal.entryPrice).mul(signal.sizeHint).mul(parameters.maxPositionSizeUsdt);

    if (currentExposure.plus(entryNotional).gt(maxExposure)) {
      return {
        passed: false,
        reason: `Total exposure would exceed limit: current=$${currentExposure.toFixed(2)}, max=$${maxExposure.toFixed(2)}`,
      };
    }

    return { passed: true };
  }
}
