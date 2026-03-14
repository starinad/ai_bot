import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

/**
 * @deprecated
 * The 1%-equity-per-trade risk rule is now enforced inside `PositionSizer`,
 * which is called by `PositionSizeCheck`.  This class is kept only to avoid
 * breaking existing imports; it is no longer registered in the RiskManager
 * pipeline and emits no result.
 */
export class RiskPerTradeCheck extends RiskCheck {
  readonly name = 'RiskPerTradeCheck';

  evaluate(_ctx: RiskCheckContext): RiskCheckOutcome {
    return { passed: true };
  }
}
