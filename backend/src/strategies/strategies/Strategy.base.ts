import { Signal } from '../../core/types/signal.types.js';
import { StrategyConfig, StrategyContext, StrategyState, StrategyStatus } from '../../core/types/strategy.types.js';
import { eventBus } from '../../events/EventBus.js';
import { EVENT_TYPES } from '../../events/event.constants.js';
import { createLogger } from '../../utils/logger.js';
import { v4 as uuidv4 } from 'uuid';

export abstract class BaseStrategy {
  protected readonly logger;
  private _state: StrategyState;

  constructor(protected readonly config: StrategyConfig) {
    this.logger = createLogger(`Strategy:${config.id}`);
    this._state = {
      id:                  config.id,
      status:              'INITIALIZING',
      config,
      openPositionsCount:  0,
      todaySignalsCount:   0,
      startedAt:           Date.now(),
      performance: {
        totalSignals:      0,
        executedSignals:   0,
        rejectedSignals:   0,
        winRate:           0,
        totalPnl:          '0',
      },
    };
  }

  /**
   * Core strategy logic.  Called once per closed candle for every symbol+interval
   * the strategy is configured to watch.
   *
   * Return a Signal to act (use `emitSignal` helper), or `null` to hold.
   */
  abstract generateSignal(context: StrategyContext): Signal | null;

  initialize(): void {
    this._state.status = 'ENABLED';
    this.logger.info(`Strategy initialized: ${this.config.name}`);
  }

  protected emitSignal(
    partial: Omit<Signal, 'id' | 'strategyId' | 'status' | 'createdAt' | 'expiresAt'>,
  ): Signal {
    const signal: Signal = {
      ...partial,
      id:          uuidv4(),
      strategyId:  this.config.id,
      status:      'PENDING',
      createdAt:   Date.now(),
      expiresAt:   Date.now() + 60_000, // 1-minute expiry
    };

    this._state.performance.totalSignals++;
    this._state.todaySignalsCount++;
    this._state.lastSignalAt = Date.now();

    this.logger.info(`Signal generated: ${signal.direction} ${signal.symbol}`, {
      strength:   signal.strength,
      entryPrice: signal.entryPrice,
      stopLoss:   signal.stopLoss,
    });

    eventBus.publish(EVENT_TYPES.SIGNAL_GENERATED, signal, `Strategy:${this.config.id}`);
    return signal;
  }

  // ─── State accessors ──────────────────────────────────────────────────────

  get state(): StrategyState                { return { ...this._state }; }
  get id(): string                          { return this.config.id; }
  get isEnabled(): boolean                  { return this._state.status === 'ENABLED'; }

  setStatus(status: StrategyStatus): void   { this._state.status = status; }

  setError(err: string): void {
    this._state.status    = 'ERROR';
    this._state.lastError = err;
  }

  incrementOpenPositions(): void {
    this._state.openPositionsCount++;
  }

  decrementOpenPositions(): void {
    this._state.openPositionsCount = Math.max(0, this._state.openPositionsCount - 1);
  }

  canOpenPosition(): boolean {
    return this._state.openPositionsCount < this.config.maxConcurrentPositions;
  }
}
