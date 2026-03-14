import { Interval } from './market.types.js';
import { Candle } from './market.types.js';

export type StrategyStatus = 'ENABLED' | 'DISABLED' | 'ERROR' | 'INITIALIZING';

/**
 * Pre-built context passed to every strategy's `generateSignal()` call.
 * The engine assembles this once per candle-closed event.
 */
export interface StrategyContext {
  /** The symbol this context belongs to. */
  symbol:          string;
  /** The interval that just closed. */
  interval:        Interval;
  /** The candle that just closed (triggers evaluation). */
  candle:          Candle;

  // ─── OHLCV arrays (oldest → newest, includes the closing candle) ──────────
  closes:          number[];
  highs:           number[];
  lows:            number[];
  opens:           number[];
  volumes:         number[];
  /** Unix-ms open time for each candle, aligned with the arrays above. */
  times:           number[];
  /** Total candles currently in the ring buffer. */
  candleCount:     number;

  // ─── Optional market-context enrichment ──────────────────────────────────
  /** Latest mark price from the futures stream. */
  markPrice?:      number;
  /** Current funding rate (decimal, e.g. 0.0001 = 0.01%). */
  fundingRate?:    number;
  /** Order-book imbalance over top-5 levels. Range [-1, +1]. */
  bookImbalance?:  number;
  /** Relative bid-ask spread (ask - bid) / mid. */
  spreadPct?:      number;
}

export interface StrategyConfig {
  id: string;
  name: string;
  description: string;
  version: string;
  enabled: boolean;
  symbols: string[];          // Symbols to trade
  intervals: Interval[];      // Required candle intervals
  maxConcurrentPositions: number;
  parameters: Record<string, number | string | boolean>;
  riskOverrides?: {           // Per-strategy risk overrides
    maxPositionSizeUsdt?: number;
    maxLeverage?: number;
    stopLossPercent?: number;
    takeProfitPercent?: number;
  };
}

export interface StrategyState {
  id: string;
  status: StrategyStatus;
  config: StrategyConfig;
  openPositionsCount: number;
  todaySignalsCount: number;
  lastSignalAt?: number;
  lastError?: string;
  startedAt: number;
  performance: {
    totalSignals: number;
    executedSignals: number;
    rejectedSignals: number;
    winRate: number;
    totalPnl: string;
  };
}
