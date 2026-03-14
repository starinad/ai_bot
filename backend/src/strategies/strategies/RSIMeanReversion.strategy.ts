/**
 * RSI Mean Reversion Strategy
 *
 * Buys extreme oversold conditions in an uptrend; sells extreme overbought
 * conditions in a downtrend.
 *
 * Entry:
 *  - LONG  when RSI < oversoldLevel  AND price > EMA(trendPeriod)
 *  - SHORT when RSI > overboughtLevel AND price < EMA(trendPeriod)
 *
 * Signal strength tiers:
 *  - STRONG  when RSI < (oversoldLevel − 10) or RSI > (overboughtLevel + 10)
 *  - MODERATE otherwise
 *
 * Stop-loss / take-profit: ATR-based.
 */
import { Signal, SignalDirection, SignalStrength } from '../../core/types/signal.types.js';
import { StrategyConfig, StrategyContext } from '../../core/types/strategy.types.js';
import { BaseStrategy } from './Strategy.base.js';
import { emaLast, rsiLast, atrLast } from '../indicators/index.js';

interface RSIMRParams {
  rsiPeriod:         number;
  oversoldLevel:     number;
  overboughtLevel:   number;
  trendPeriod:       number;
  atrPeriod:         number;
  atrStopMultiplier: number;
  atrTpMultiplier:   number;
  leverage:          number;
  sizeHint:          number;
}

export class RSIMeanReversionStrategy extends BaseStrategy {
  private readonly params: RSIMRParams;

  constructor(config: StrategyConfig) {
    super(config);
    this.params = {
      rsiPeriod:         Number(config.parameters['rsiPeriod']         ?? 14),
      oversoldLevel:     Number(config.parameters['oversoldLevel']     ?? 30),
      overboughtLevel:   Number(config.parameters['overboughtLevel']   ?? 70),
      trendPeriod:       Number(config.parameters['trendPeriod']       ?? 200),
      atrPeriod:         Number(config.parameters['atrPeriod']         ?? 14),
      atrStopMultiplier: Number(config.parameters['atrStopMultiplier'] ?? 2.0),
      atrTpMultiplier:   Number(config.parameters['atrTpMultiplier']   ?? 2.5),
      leverage:          Number(config.parameters['leverage']          ?? 3),
      sizeHint:          Number(config.parameters['sizeHint']          ?? 0.4),
    };
  }

  generateSignal(context: StrategyContext): Signal | null {
    if (!this.isEnabled)                                     return null;
    if (!this.config.symbols.includes(context.symbol))      return null;
    if (!this.config.intervals.includes(context.interval))  return null;
    if (!this.canOpenPosition())                             return null;

    const { closes, highs, lows } = context;
    const minBars = Math.max(
      this.params.rsiPeriod + 1,
      this.params.trendPeriod,
      this.params.atrPeriod + 1,
    );
    if (closes.length < minBars) return null;

    const rsiValue = rsiLast(closes, this.params.rsiPeriod);
    const trend    = emaLast(closes, this.params.trendPeriod);
    const atrValue = atrLast(highs, lows, closes, this.params.atrPeriod);

    if (rsiValue === undefined || trend === undefined || atrValue === undefined) return null;

    const price = parseFloat(context.candle.close);
    const { oversoldLevel, overboughtLevel } = this.params;

    let direction: SignalDirection | null = null;
    let strength: SignalStrength          = 'MODERATE';

    if (rsiValue < oversoldLevel && price > trend) {
      direction = 'LONG';
      if (rsiValue < oversoldLevel - 10) strength = 'STRONG';
    } else if (rsiValue > overboughtLevel && price < trend) {
      direction = 'SHORT';
      if (rsiValue > overboughtLevel + 10) strength = 'STRONG';
    }

    if (!direction) return null;

    const stopDist   = atrValue * this.params.atrStopMultiplier;
    const tpDist     = atrValue * this.params.atrTpMultiplier;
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
      reason:       `RSI mean reversion. RSI=${rsiValue.toFixed(1)}, trend=${trend.toFixed(2)}, ATR=${atrValue.toFixed(4)}`,
      indicators: {
        rsi:   rsiValue,
        trend,
        atr:   atrValue,
      },
    });
  }
}
