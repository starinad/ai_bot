/**
 * Bollinger Bands Reversion Strategy
 *
 * Fades extended moves back toward the mean (middle band).
 *
 * Entry:
 *  - LONG  when close < lower band  AND RSI < rsiOversold  AND %B < 0.05
 *  - SHORT when close > upper band  AND RSI > rsiOverbought AND %B > 0.95
 *
 * Signal strength:
 *  - STRONG when %B < 0 (below lower band) or %B > 1 (above upper band)
 *
 * Take-profit targets the middle band (mean reversion).
 * Stop-loss: ATR-based outside the band.
 */
import { Signal, SignalDirection, SignalStrength } from '../../core/types/signal.types.js';
import { StrategyConfig, StrategyContext } from '../../core/types/strategy.types.js';
import { BaseStrategy } from './Strategy.base.js';
import { bollingerBands, rsiLast, atrLast } from '../indicators/index.js';

interface BBReversionParams {
  bbPeriod:          number;
  bbStdDev:          number;
  rsiPeriod:         number;
  rsiOversold:       number;
  rsiOverbought:     number;
  atrPeriod:         number;
  atrStopMultiplier: number;
  leverage:          number;
  sizeHint:          number;
}

export class BollingerBandsReversionStrategy extends BaseStrategy {
  private readonly params: BBReversionParams;

  constructor(config: StrategyConfig) {
    super(config);
    this.params = {
      bbPeriod:          Number(config.parameters['bbPeriod']          ?? 20),
      bbStdDev:          Number(config.parameters['bbStdDev']          ?? 2),
      rsiPeriod:         Number(config.parameters['rsiPeriod']         ?? 14),
      rsiOversold:       Number(config.parameters['rsiOversold']       ?? 40),
      rsiOverbought:     Number(config.parameters['rsiOverbought']     ?? 60),
      atrPeriod:         Number(config.parameters['atrPeriod']         ?? 14),
      atrStopMultiplier: Number(config.parameters['atrStopMultiplier'] ?? 1.5),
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
    const minBars = Math.max(this.params.bbPeriod, this.params.rsiPeriod + 1, this.params.atrPeriod + 1);
    if (closes.length < minBars) return null;

    const bb       = bollingerBands(closes, this.params.bbPeriod, this.params.bbStdDev);
    const rsiValue = rsiLast(closes, this.params.rsiPeriod);
    const atrValue = atrLast(highs, lows, closes, this.params.atrPeriod);

    if (!bb || rsiValue === undefined || atrValue === undefined) return null;

    const price = parseFloat(context.candle.close);

    let direction: SignalDirection | null = null;
    let strength: SignalStrength          = 'MODERATE';

    if (price < bb.lower && rsiValue < this.params.rsiOversold && bb.percentB < 0.05) {
      direction = 'LONG';
      if (bb.percentB < 0) strength = 'STRONG';  // price below the lower band
    } else if (price > bb.upper && rsiValue > this.params.rsiOverbought && bb.percentB > 0.95) {
      direction = 'SHORT';
      if (bb.percentB > 1) strength = 'STRONG';  // price above the upper band
    }

    if (!direction) return null;

    // TP: middle band (mean reversion target)
    const takeProfit = bb.middle;
    // SL: ATR-based, placed beyond the band
    const stopDist   = atrValue * this.params.atrStopMultiplier;
    const stopLoss   = direction === 'LONG' ? price - stopDist : price + stopDist;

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
      reason:       `BB reversion. %B=${bb.percentB.toFixed(3)}, RSI=${rsiValue.toFixed(1)}, width=${bb.width.toFixed(4)}`,
      indicators: {
        bbUpper:    bb.upper,
        bbMiddle:   bb.middle,
        bbLower:    bb.lower,
        bbPercentB: bb.percentB,
        rsi:        rsiValue,
        atr:        atrValue,
      },
    });
  }
}
