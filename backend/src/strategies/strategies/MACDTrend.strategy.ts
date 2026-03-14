/**
 * MACD Trend Strategy
 *
 * Trades in the direction of the MACD histogram crossover, confirmed by a
 * short-term trend filter.
 *
 * Entry:
 *  - LONG  when histogram crosses above 0  AND MACD line > 0  AND price > EMA(trendPeriod)
 *  - SHORT when histogram crosses below 0  AND MACD line < 0  AND price < EMA(trendPeriod)
 *
 * Signal strength:
 *  - STRONG when the histogram value (absolute) is in the top 20% of the recent
 *    histogram range (momentum is expanding).
 *
 * Stop-loss / take-profit: ATR-based.
 */
import { Signal, SignalDirection, SignalStrength } from '../../core/types/signal.types.js';
import { StrategyConfig, StrategyContext } from '../../core/types/strategy.types.js';
import { BaseStrategy } from './Strategy.base.js';
import { macd, emaLast, atrLast } from '../indicators/index.js';

interface MACDTrendParams {
  fastPeriod:        number;
  slowPeriod:        number;
  signalPeriod:      number;
  trendPeriod:       number;
  atrPeriod:         number;
  atrStopMultiplier: number;
  atrTpMultiplier:   number;
  leverage:          number;
  sizeHint:          number;
}

export class MACDTrendStrategy extends BaseStrategy {
  private readonly params: MACDTrendParams;

  constructor(config: StrategyConfig) {
    super(config);
    this.params = {
      fastPeriod:        Number(config.parameters['fastPeriod']        ?? 12),
      slowPeriod:        Number(config.parameters['slowPeriod']        ?? 26),
      signalPeriod:      Number(config.parameters['signalPeriod']      ?? 9),
      trendPeriod:       Number(config.parameters['trendPeriod']       ?? 50),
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
    const minBars = this.params.slowPeriod + this.params.signalPeriod + 2;
    if (closes.length < minBars) return null;

    const { macdLine, histogram } = macd(
      closes,
      this.params.fastPeriod,
      this.params.slowPeriod,
      this.params.signalPeriod,
    );
    if (histogram.length < 2) return null;

    const histNow  = histogram[histogram.length - 1]!;
    const histPrev = histogram[histogram.length - 2]!;
    const macdNow  = macdLine[macdLine.length - 1]!;

    const trend    = emaLast(closes, this.params.trendPeriod);
    const atrValue = atrLast(highs, lows, closes, this.params.atrPeriod);

    if (trend === undefined || atrValue === undefined) return null;

    const price = parseFloat(context.candle.close);

    // Crossovers: histogram flips sign this bar
    const bullishCross = histPrev <= 0 && histNow > 0;
    const bearishCross = histPrev >= 0 && histNow < 0;

    let direction: SignalDirection | null = null;

    if (bullishCross && macdNow > 0 && price > trend) {
      direction = 'LONG';
    } else if (bearishCross && macdNow < 0 && price < trend) {
      direction = 'SHORT';
    }

    if (!direction) return null;

    // Momentum strength: compare |histNow| to recent range
    const histAbs     = Math.abs(histNow);
    const recentHist  = histogram.slice(-20).map(Math.abs);
    const maxHist     = Math.max(...recentHist);
    const strength: SignalStrength = maxHist > 0 && histAbs >= maxHist * 0.8 ? 'STRONG' : 'MODERATE';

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
      reason:       `MACD histogram cross. hist=${histNow.toFixed(4)}, macd=${macdNow.toFixed(4)}, trend=${trend.toFixed(2)}`,
      indicators: {
        macd:          macdNow,
        macdHistogram: histNow,
        trend,
        atr:           atrValue,
      },
    });
  }
}
