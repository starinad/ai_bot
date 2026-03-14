import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';
import { PositionSizer } from '../PositionSizer.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('PositionSizeCheck');

/**
 * Calculates and approves the final position size using `PositionSizer`.
 *
 * This is the sole size-producing check in the pipeline.  It encapsulates the
 * complete sizing algorithm:
 *
 *   1. Primary size from SL-distance risk budget
 *        qty = (equity × riskPercent / 100) / |entry − stopLoss|
 *
 *   2. Hard caps (applied in order, each can only reduce qty):
 *        A. Absolute notional cap       (maxPositionSizeUsdt)
 *        B. Equity-percentage cap       (maxPositionSizePercent)
 *        C. Available-margin cap        (account.availableBalance × leverage)
 *
 *   3. Invariant verification:
 *        finalQty × slDistance ≤ equity × riskPercent / 100
 *
 * The verified invariant guarantees that a stop-loss fill at exactly the
 * configured price cannot lose more than `maxRiskPerTradePercent` of equity —
 * regardless of leverage, notional, or how many caps were applied.
 */
export class PositionSizeCheck extends RiskCheck {
  readonly name = 'PositionSizeCheck';

  evaluate({ signal, parameters, account }: RiskCheckContext): RiskCheckOutcome {
    const isEntry = signal.direction === 'LONG' || signal.direction === 'SHORT';

    // Close/reduce orders use approvedSize from elsewhere (just pass through)
    if (!isEntry) {
      return { passed: true };
    }

    const equity    = parseFloat(account.totalMarginBalance);
    const available = parseFloat(account.availableBalance);

    const result = PositionSizer.calculate({
      equity,
      availableMargin:  available,
      entryPrice:       parseFloat(signal.entryPrice),
      stopLoss:         parseFloat(signal.stopLoss),
      leverage:         signal.leverage,
      direction:        signal.direction as 'LONG' | 'SHORT',
      riskPercent:      parameters.maxRiskPerTradePercent,
      maxNotionalUsdt:  parameters.maxPositionSizeUsdt,
      maxEquityPct:     parameters.maxPositionSizePercent,
    });

    if (!result.valid) {
      return {
        passed: false,
        reason: result.errors.join(' | '),
      };
    }

    logger.debug(`Sizing: ${PositionSizer.summarise(result)}`, {
      symbol:    signal.symbol,
      direction: signal.direction,
    });

    // Accumulate all warnings (sizing adjustments + margin warnings)
    const allWarnings: string[] = [
      ...result.adjustments.map(a => a.reason),
      ...result.warnings,
    ];

    const warning = allWarnings.length > 0 ? allWarnings.join(' | ') : undefined;

    return {
      passed:           true,
      adjustedSize:     result.quantity.toFixed(8),
      adjustedLeverage: signal.leverage,  // leverage was validated upstream (LeverageCheck)
      warning,
    };
  }
}
