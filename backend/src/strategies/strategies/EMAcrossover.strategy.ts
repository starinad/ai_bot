/**
 * EMA Crossover Strategy
 *
 * Entry:
 *  - LONG  when fast EMA crosses above slow EMA  AND RSI < 65  AND price > EMA200
 *  - SHORT when fast EMA crosses below slow EMA  AND RSI > 35  AND price < EMA200
 *
 * Exit: ATR-based stop-loss and take-profit levels.
 */
import { Signal, SignalDirection, SignalStrength } from '../../core/types/signal.types.js';
import { StrategyConfig, StrategyContext } from '../../core/types/strategy.types.js';
import { BaseStrategy } from './Strategy.base.js';
import { ema, emaLast, atrLast, rsiLast } from '../indicators/index.js';

interface EMACrossParams {
  fastPeriod:        number;
  slowPeriod:        number;
  trendPeriod:       number;
  rsiPeriod:         number;
  atrPeriod:         number;
  atrStopMultiplier: number;
  atrTpMultiplier:   number;
  leverage:          number;
  sizeHint:          number;
}

export class EMACrossoverStrategy extends BaseStrategy {
  private readonly params: EMACrossParams;

  constructor(config: StrategyConfig) {
    super(config);
    this.params = {
      fastPeriod:        Number(config.parameters['fastPeriod']        ?? 9),
      slowPeriod:        Number(config.parameters['slowPeriod']        ?? 21),
      trendPeriod:       Number(config.parameters['trendPeriod']       ?? 200),
      rsiPeriod:         Number(config.parameters['rsiPeriod']         ?? 14),
      atrPeriod:         Number(config.parameters['atrPeriod']         ?? 14),
      atrStopMultiplier: Number(config.parameters['atrStopMultiplier'] ?? 2.0),
      atrTpMultiplier:   Number(config.parameters['atrTpMultiplier']   ?? 3.0),
      leverage:          Number(config.parameters['leverage']          ?? 5),
      sizeHint:          Number(config.parameters['sizeHint']          ?? 0.5),
    };
  }

  generateSignal(context: StrategyContext): Signal | null {
    if (!this.isEnabled)                                     return null;
    if (!this.config.symbols.includes(context.symbol))      return null;
    if (!this.config.intervals.includes(context.interval))  return null;
    if (!this.canOpenPosition())                             return null;

    const { closes, highs, lows } = context;
    if (closes.length < this.params.slowPeriod + 2)         return null;

    const fastEmas = ema(closes, this.params.fastPeriod);
    const slowEmas = ema(closes, this.params.slowPeriod);
    if (fastEmas.length < 2 || slowEmas.length < 2)         return null;

    const fastNow  = fastEmas[fastEmas.length - 1]!;
    const fastPrev = fastEmas[fastEmas.length - 2]!;
    const slowNow  = slowEmas[slowEmas.length - 1]!;
    const slowPrev = slowEmas[slowEmas.length - 2]!;

    const ema200   = emaLast(closes, this.params.trendPeriod);
    const rsiValue = rsiLast(closes, this.params.rsiPeriod);
    const atrValue = atrLast(highs, lows, closes, this.params.atrPeriod);

    if (ema200 === undefined || rsiValue === undefined || atrValue === undefined) return null;

    const price            = parseFloat(context.candle.close);
    const fastCrossedAbove = fastPrev <= slowPrev && fastNow > slowNow;
    const fastCrossedBelow = fastPrev >= slowPrev && fastNow < slowNow;

    let direction: SignalDirection | null = null;
    let strength: SignalStrength          = 'MODERATE';

    if (fastCrossedAbove && rsiValue < 65 && price > ema200) {
      direction = 'LONG';
      if (rsiValue < 50) strength = 'STRONG';
    } else if (fastCrossedBelow && rsiValue > 35 && price < ema200) {
      direction = 'SHORT';
      if (rsiValue > 50) strength = 'STRONG';
    }

    if (!direction) return null;

    const stopDist = atrValue * this.params.atrStopMultiplier;
    const tpDist   = atrValue * this.params.atrTpMultiplier;
    const stopLoss   = direction === 'LONG' ? price - stopDist : price + stopDist;
    const takeProfit = direction === 'LONG' ? price + tpDist   : price - tpDist;

    return this.emitSignal({
      symbol:       context.symbol,
      direction,
      positionSide: direction === 'LONG' ? 'LONG' : 'SHORT',
      strength,
      entryPrice:   price.toFixed(8),
      stopLoss:     stopLoss.toFixed(8),
      takeProfit:   takeProfit.toFixed(8),
      sizeHint:     String(this.params.sizeHint),
      leverage:     this.params.leverage,
      reason:       `EMA${this.params.fastPeriod}/${this.params.slowPeriod} crossover. RSI=${rsiValue.toFixed(1)}, ATR=${atrValue.toFixed(4)}`,
      indicators: {
        fastEma:  fastNow,
        slowEma:  slowNow,
        ema200,
        rsi:      rsiValue,
        atr:      atrValue,
      },
    });
  }
}
