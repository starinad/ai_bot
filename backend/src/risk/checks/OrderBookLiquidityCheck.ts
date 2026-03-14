import Decimal from 'decimal.js';
import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

/**
 * Order-book liquidity check.
 *
 * For a new trade to execute without excessive slippage the order book must
 * have sufficient depth on the side we are hitting:
 *
 *   LONG  entry → we are buying  → check ASK-side depth
 *   SHORT entry → we are selling → check BID-side depth
 *
 * The required depth is the estimated notional value of the trade.
 * If `minBookLiquidityUsdt` is set in parameters that value is used as
 * the floor regardless of trade size.
 *
 * When order-book data is unavailable the check passes with a warning.
 */
export class OrderBookLiquidityCheck extends RiskCheck {
  readonly name = 'OrderBookLiquidityCheck';

  evaluate({ signal, parameters, account, marketData }: RiskCheckContext): RiskCheckOutcome {
    const minLiq = parameters.minBookLiquidityUsdt;
    if (minLiq <= 0) return { passed: true }; // check disabled

    const { bidDepthUsdt, askDepthUsdt } = marketData ?? {};

    const isLong       = signal.direction === 'LONG';
    const relevantDepth = isLong ? askDepthUsdt : bidDepthUsdt;
    const sideName      = isLong ? 'ask' : 'bid';

    if (relevantDepth === undefined) {
      return {
        passed:  true,
        warning: `Order-book ${sideName}-side depth unavailable — liquidity check skipped`,
      };
    }

    // Estimate trade notional: use equity × maxRiskPerTradePercent / SL% as proxy,
    // falling back to a simpler equity × maxPositionSizePercent figure.
    const equity      = parseFloat(account.totalMarginBalance);
    const entry       = parseFloat(signal.entryPrice);
    const stopLoss    = parseFloat(signal.stopLoss);
    const slDistance  = Math.abs(entry - stopLoss);

    let estimatedNotional: number;
    if (slDistance > 0 && entry > 0) {
      const maxRiskUsdt    = equity * parameters.maxRiskPerTradePercent / 100;
      const approxQty      = maxRiskUsdt / slDistance;
      estimatedNotional    = approxQty * entry;
    } else {
      estimatedNotional    = equity * parameters.maxPositionSizePercent / 100;
    }

    // The order book must be able to absorb the trade with acceptable slippage.
    // Required depth = notional / (1 - maxSlippage%)
    const slippageFactor  = 1 - parameters.maxSlippagePercent / 100;
    const requiredDepth   = slippageFactor > 0
      ? new Decimal(estimatedNotional).div(slippageFactor).toNumber()
      : estimatedNotional;

    const effectiveMin = Math.max(minLiq, requiredDepth);

    if (relevantDepth < effectiveMin) {
      return {
        passed: false,
        reason:
          `Insufficient ${sideName}-side liquidity: ` +
          `$${relevantDepth.toFixed(0)} available, ` +
          `$${effectiveMin.toFixed(0)} required ` +
          `(trade notional ≈$${estimatedNotional.toFixed(0)})`,
      };
    }

    const utilizationPct = (estimatedNotional / relevantDepth) * 100;
    const warning = utilizationPct > 20
      ? `Trade would consume ${utilizationPct.toFixed(1)}% of ${sideName}-side book depth`
      : undefined;

    return { passed: true, warning };
  }
}
