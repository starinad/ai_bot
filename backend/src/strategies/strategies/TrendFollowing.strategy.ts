/**
 * Trend Following Strategy
 *
 * Enters when three EMA ribbons are fully stacked in the same direction,
 * RSI confirms momentum (not yet overextended), and price is on the
 * correct side of all three EMAs.
 *
 * Entry:
 *  - LONG  when EMA(fast) > EMA(mid) > EMA(slow)
 *          AND price > EMA(fast)
 *          AND rsiMin < RSI < rsiMaxLong
 *  - SHORT when EMA(fast) < EMA(mid) < EMA(slow)
 *          AND price < EMA(fast)
 *          AND rsiMinShort < RSI < rsiMax
 *
 * Signal strength:
 *  - STRONG when the three EMAs are diverging (EMA spread expanding vs. ATR)
 *
 * Stop-loss / take-profit: ATR-based.
 */
import { Signal, SignalDirection, SignalStrength } from '../../core/types/signal.types.js';
import { StrategyConfig, StrategyContext } from '../../core/types/strategy.types.js';
import { BaseStrategy } from './Strategy.base.js';
import { emaLast, rsiLast, atrLast, ema } from '../indicators/index.js';

interface TrendFollowingParams {
  fastPeriod:        number;
  midPeriod:         number;
  slowPeriod:        number;
  rsiPeriod:         number;
  rsiMinLong:        number;   // RSI must be above this to go long (not oversold)
  rsiMaxLong:        number;   // RSI must be below this to go long (not overbought)
  rsiMinShort:       number;
  rsiMaxShort:       number;
  atrPeriod:         number;
  atrStopMultiplier: number;
  atrTpMultiplier:   number;
  leverage:          number;
  sizeHint:          number;
}

export class TrendFollowingStrategy extends BaseStrategy {
  private readonly params: TrendFollowingParams;

  constructor(config: StrategyConfig) {
    super(config);
    this.params = {
      fastPeriod:        Number(config.parameters['fastPeriod']        ?? 20),
      midPeriod:         Number(config.parameters['midPeriod']         ?? 50),
      slowPeriod:        Number(config.parameters['slowPeriod']        ?? 200),
      rsiPeriod:         Number(config.parameters['rsiPeriod']         ?? 14),
      rsiMinLong:        Number(config.parameters['rsiMinLong']        ?? 45),
      rsiMaxLong:        Number(config.parameters['rsiMaxLong']        ?? 70),
      rsiMinShort:       Number(config.parameters['rsiMinShort']       ?? 30),
      rsiMaxShort:       Number(config.parameters['rsiMaxShort']       ?? 55),
      atrPeriod:         Number(config.parameters['atrPeriod']         ?? 14),
      atrStopMultiplier: Number(config.parameters['atrStopMultiplier'] ?? 2.5),
      atrTpMultiplier:   Number(config.parameters['atrTpMultiplier']   ?? 4.0),
      leverage:          Number(config.parameters['leverage']          ?? 5),
      sizeHint:          Number(config.parameters['sizeHint']          ?? 0.6),
    };
  }

  generateSignal(context: StrategyContext): Signal | null {
    if (!this.isEnabled)                                     return null;
    if (!this.config.symbols.includes(context.symbol))      return null;
    if (!this.config.intervals.includes(context.interval))  return null;
    if (!this.canOpenPosition())                             return null;

    const { closes, highs, lows } = context;
    const minBars = Math.max(
      this.params.slowPeriod,
      this.params.rsiPeriod + 1,
      this.params.atrPeriod + 1,
    );
    if (closes.length < minBars) return null;

    const fastNow  = emaLast(closes, this.params.fastPeriod);
    const midNow   = emaLast(closes, this.params.midPeriod);
    const slowNow  = emaLast(closes, this.params.slowPeriod);
    const rsiValue = rsiLast(closes, this.params.rsiPeriod);
    const atrValue = atrLast(highs, lows, closes, this.params.atrPeriod);

    if (
      fastNow  === undefined ||
      midNow   === undefined ||
      slowNow  === undefined ||
      rsiValue === undefined ||
      atrValue === undefined
    ) return null;

    const price = parseFloat(context.candle.close);

    const bullStack = fastNow > midNow && midNow > slowNow && price > fastNow;
    const bearStack = fastNow < midNow && midNow < slowNow && price < fastNow;

    let direction: SignalDirection | null = null;

    if (bullStack && rsiValue >= this.params.rsiMinLong && rsiValue <= this.params.rsiMaxLong) {
      direction = 'LONG';
    } else if (bearStack && rsiValue >= this.params.rsiMinShort && rsiValue <= this.params.rsiMaxShort) {
      direction = 'SHORT';
    }

    if (!direction) return null;

    // Measure EMA spread divergence vs ATR to gauge trend strength
    const emaSeparation = Math.abs(fastNow - slowNow);
    const strength: SignalStrength = emaSeparation > atrValue * 2 ? 'STRONG' : 'MODERATE';

    // Optionally detect accelerating spread (look at EMA-fast 2 bars ago)
    const fastArr = ema(closes, this.params.fastPeriod);
    const fastPrev2 = fastArr.length >= 3 ? fastArr[fastArr.length - 3] : undefined;
    const accelerating = fastPrev2 !== undefined && direction === 'LONG'
      ? fastNow - fastPrev2 > 0
      : fastPrev2 !== undefined
        ? fastNow - fastPrev2 < 0
        : false;

    const finalStrength: SignalStrength = accelerating && strength === 'STRONG' ? 'STRONG' : strength;

    const stopDist   = atrValue * this.params.atrStopMultiplier;
    const tpDist     = atrValue * this.params.atrTpMultiplier;
    const stopLoss   = direction === 'LONG' ? price - stopDist : price + stopDist;
    const takeProfit = direction === 'LONG' ? price + tpDist   : price - tpDist;

    return this.emitSignal({
      symbol:       context.symbol,
      direction,
      positionSide: direction === 'LONG' ? 'LONG' : 'SHORT',
      strength:     finalStrength,
      entryPrice:   price.toFixed(8),
      stopLoss:     stopLoss.toFixed(8),
      takeProfit:   takeProfit.toFixed(8),
      sizeHint:     String(this.params.sizeHint),
      leverage:     this.params.leverage,
      reason:       `Trend follow. EMA${this.params.fastPeriod}/${this.params.midPeriod}/${this.params.slowPeriod} stacked ${direction}. RSI=${rsiValue.toFixed(1)}, ATR=${atrValue.toFixed(4)}`,
      indicators: {
        fastEma:        fastNow,
        midEma:         midNow,
        slowEma:        slowNow,
        emaSeparation,
        rsi:            rsiValue,
        atr:            atrValue,
      },
    });
  }
}
