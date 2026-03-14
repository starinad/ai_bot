/**
 * Breakout Strategy
 *
 * Trades breakouts of N-bar highs/lows, confirmed by above-average volume
 * (avoids low-volume false breaks).
 *
 * Entry:
 *  - LONG  when close > highest high of last `lookback` candles
 *          AND current volume > avgVolume * volumeMultiplier
 *  - SHORT when close < lowest low of last `lookback` candles
 *          AND current volume > avgVolume * volumeMultiplier
 *
 * Signal strength:
 *  - STRONG when volume ≥ avgVolume × (volumeMultiplier + 0.5)
 *
 * Stop-loss: placed just inside the broken level (+ ATR buffer).
 * Take-profit: ATR extension from entry.
 */
import { Signal, SignalDirection, SignalStrength } from '../../core/types/signal.types.js';
import { StrategyConfig, StrategyContext } from '../../core/types/strategy.types.js';
import { BaseStrategy } from './Strategy.base.js';
import { atrLast, smaLast } from '../indicators/index.js';

interface BreakoutParams {
  lookback:          number;
  volumeMultiplier:  number;
  volumeLookback:    number;
  atrPeriod:         number;
  atrStopMultiplier: number;
  atrTpMultiplier:   number;
  leverage:          number;
  sizeHint:          number;
}

export class BreakoutStrategy extends BaseStrategy {
  private readonly params: BreakoutParams;

  constructor(config: StrategyConfig) {
    super(config);
    this.params = {
      lookback:          Number(config.parameters['lookback']          ?? 20),
      volumeMultiplier:  Number(config.parameters['volumeMultiplier']  ?? 1.5),
      volumeLookback:    Number(config.parameters['volumeLookback']    ?? 20),
      atrPeriod:         Number(config.parameters['atrPeriod']         ?? 14),
      atrStopMultiplier: Number(config.parameters['atrStopMultiplier'] ?? 1.0),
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

    const { closes, highs, lows, volumes } = context;
    const minBars = Math.max(
      this.params.lookback + 1,
      this.params.volumeLookback,
      this.params.atrPeriod + 1,
    );
    if (closes.length < minBars) return null;

    // Lookback window excludes the current (closing) candle
    const prevHighs   = highs.slice(-(this.params.lookback + 1), -1);
    const prevLows    = lows.slice(-(this.params.lookback + 1), -1);
    const resistLevel = Math.max(...prevHighs);
    const supportLevel = Math.min(...prevLows);

    const avgVolume = smaLast(volumes.slice(0, -1), this.params.volumeLookback);
    const atrValue  = atrLast(highs, lows, closes, this.params.atrPeriod);

    if (avgVolume === undefined || atrValue === undefined) return null;

    const price      = parseFloat(context.candle.close);
    const curVolume  = parseFloat(context.candle.volume);
    const volRatio   = avgVolume > 0 ? curVolume / avgVolume : 0;

    if (volRatio < this.params.volumeMultiplier) return null;

    let direction: SignalDirection | null = null;
    let breakLevel  = 0;

    if (price > resistLevel) {
      direction  = 'LONG';
      breakLevel = resistLevel;
    } else if (price < supportLevel) {
      direction  = 'SHORT';
      breakLevel = supportLevel;
    }

    if (!direction) return null;

    const strength: SignalStrength =
      volRatio >= this.params.volumeMultiplier + 0.5 ? 'STRONG' : 'MODERATE';

    // SL: just inside the broken level with ATR buffer
    const stopDist   = atrValue * this.params.atrStopMultiplier;
    const stopLoss   = direction === 'LONG'
      ? breakLevel - stopDist
      : breakLevel + stopDist;

    const tpDist     = atrValue * this.params.atrTpMultiplier;
    const takeProfit = direction === 'LONG' ? price + tpDist : price - tpDist;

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
      reason:       `Breakout of ${direction === 'LONG' ? 'resistance' : 'support'} ${breakLevel.toFixed(2)}. Vol=${volRatio.toFixed(2)}x avg, ATR=${atrValue.toFixed(4)}`,
      indicators: {
        resistLevel,
        supportLevel,
        volRatio,
        atr: atrValue,
      },
    });
  }
}
