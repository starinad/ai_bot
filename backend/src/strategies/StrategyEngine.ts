import { eventBus }                      from '../events/EventBus.js';
import { EVENT_TYPES }                   from '../events/event.constants.js';
import { createLogger }                  from '../utils/logger.js';
import { BaseStrategy }                  from './strategies/Strategy.base.js';
import { EMACrossoverStrategy }          from './strategies/EMAcrossover.strategy.js';
import { RSIMeanReversionStrategy }      from './strategies/RSIMeanReversion.strategy.js';
import { MACDTrendStrategy }             from './strategies/MACDTrend.strategy.js';
import { BollingerBandsReversionStrategy } from './strategies/BollingerBandsReversion.strategy.js';
import { BreakoutStrategy }              from './strategies/Breakout.strategy.js';
import { TrendFollowingStrategy }        from './strategies/TrendFollowing.strategy.js';
import { StrategyConfig, StrategyContext, StrategyState } from '../core/types/strategy.types.js';
import { CandleAggregator }              from '../data/CandleAggregator.js';
import { MarketDataService }             from '../data/MarketDataService.js';
import { StrategyError }                 from '../core/errors/index.js';
import { Candle, Interval }              from '../core/types/index.js';
import { PayloadOf }                     from '../events/event.types.js';

const logger = createLogger('StrategyEngine');

// ─── Strategy registry ────────────────────────────────────────────────────────

type StrategyConstructor = new (config: StrategyConfig) => BaseStrategy;

/** All built-in strategy names → constructor. */
const STRATEGY_REGISTRY = new Map<string, StrategyConstructor>([
  ['EMACrossover',          EMACrossoverStrategy],
  ['RSIMeanReversion',      RSIMeanReversionStrategy],
  ['MACDTrend',             MACDTrendStrategy],
  ['BollingerBandsReversion', BollingerBandsReversionStrategy],
  ['Breakout',              BreakoutStrategy],
  ['TrendFollowing',        TrendFollowingStrategy],
]);

// ─── StrategyEngine ───────────────────────────────────────────────────────────

export class StrategyEngine {
  private readonly strategies    = new Map<string, BaseStrategy>();
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    private readonly candleAggregator: CandleAggregator,
    private readonly marketDataService?: MarketDataService,
  ) {}

  // ─── Lifecycle ──────────────────────────────────────────────────────────

  /**
   * Load and initialise a strategy from config.
   * Throws `StrategyError` if the ID is already loaded or the name is unknown.
   */
  loadStrategy(config: StrategyConfig): void {
    if (this.strategies.has(config.id)) {
      throw new StrategyError(`Strategy already loaded: ${config.id}`, config.id);
    }

    const strategy = this.createStrategy(config);
    strategy.initialize();
    this.strategies.set(config.id, strategy);
    logger.info(`Strategy loaded: ${config.id} (${config.name})`);
  }

  /** Register a custom strategy class at runtime before loading configs. */
  registerStrategyType(name: string, ctor: StrategyConstructor): void {
    STRATEGY_REGISTRY.set(name, ctor);
    logger.info(`Custom strategy type registered: ${name}`);
  }

  unloadStrategy(strategyId: string): void {
    if (!this.strategies.has(strategyId)) return;
    this.strategies.delete(strategyId);
    logger.info(`Strategy unloaded: ${strategyId}`);
  }

  enableStrategy(strategyId: string): void {
    const strategy = this.strategies.get(strategyId);
    if (!strategy) throw new StrategyError(`Strategy not found: ${strategyId}`, strategyId);
    strategy.setStatus('ENABLED');
    logger.info(`Strategy enabled: ${strategyId}`);
  }

  disableStrategy(strategyId: string, reason = 'manual'): void {
    const strategy = this.strategies.get(strategyId);
    if (!strategy) return;
    strategy.setStatus('DISABLED');
    logger.info(`Strategy disabled: ${strategyId}`, { reason });
  }

  // ─── Event subscription ──────────────────────────────────────────────────

  /**
   * Start routing EventBus candle events to all loaded strategies.
   * Also wires up remote enable/disable commands.
   */
  startListening(): void {
    const unsubCandle = eventBus.subscribe(
      EVENT_TYPES.CANDLE_CLOSED,
      (event) => this.handleCandleClosed(event.payload as PayloadOf<typeof EVENT_TYPES.CANDLE_CLOSED>),
      'StrategyEngine',
    );

    const unsubEnable = eventBus.subscribe(
      EVENT_TYPES.STRATEGY_ENABLED,
      (event) => {
        const p = event.payload as PayloadOf<typeof EVENT_TYPES.STRATEGY_ENABLED>;
        this.enableStrategy(p.strategyId);
      },
      'StrategyEngine',
    );

    const unsubDisable = eventBus.subscribe(
      EVENT_TYPES.STRATEGY_DISABLED,
      (event) => {
        const p = event.payload as PayloadOf<typeof EVENT_TYPES.STRATEGY_DISABLED>;
        this.disableStrategy(p.strategyId, p.reason);
      },
      'StrategyEngine',
    );

    this.unsubscribers.push(unsubCandle, unsubEnable, unsubDisable);
    logger.info('StrategyEngine listening for candle events');
  }

  stop(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    logger.info('StrategyEngine stopped');
  }

  // ─── State queries ──────────────────────────────────────────────────────

  getAllStates(): StrategyState[] {
    return Array.from(this.strategies.values()).map(s => s.state);
  }

  getState(strategyId: string): StrategyState | undefined {
    return this.strategies.get(strategyId)?.state;
  }

  getLoadedIds(): string[] {
    return [...this.strategies.keys()];
  }

  /** Returns all registered strategy type names (built-in + custom). */
  getRegisteredTypes(): string[] {
    return [...STRATEGY_REGISTRY.keys()];
  }

  // ─── Core dispatch ──────────────────────────────────────────────────────

  private handleCandleClosed(candle: Candle): void {
    if (this.strategies.size === 0) return;

    const context = this.buildContext(candle);
    if (!context) return;

    for (const [id, strategy] of this.strategies) {
      if (!strategy.isEnabled) continue;

      // Only call strategies that watch this symbol + interval
      if (!strategy.state.config.symbols.includes(candle.symbol))   continue;
      if (!strategy.state.config.intervals.includes(candle.interval)) continue;

      try {
        strategy.generateSignal(context);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error(`Strategy ${id} threw on candle:`, { err: msg });
        strategy.setError(msg);
      }
    }
  }

  // ─── Context assembly ───────────────────────────────────────────────────

  /**
   * Build a `StrategyContext` from aggregator data + optional market snapshot.
   * Returns null only if there are no candles at all (should never happen after
   * the first initialisation).
   */
  private buildContext(candle: Candle): StrategyContext | null {
    const { symbol, interval } = candle;

    const ohlcv = this.candleAggregator.getOHLCV(symbol, interval as Interval, 500);
    if (ohlcv.closes.length === 0) return null;

    const context: StrategyContext = {
      symbol,
      interval: interval as Interval,
      candle,
      closes:      ohlcv.closes,
      highs:       ohlcv.highs,
      lows:        ohlcv.lows,
      opens:       ohlcv.opens,
      volumes:     ohlcv.volumes,
      times:       ohlcv.times,
      candleCount: this.candleAggregator.getCandleCount(symbol, interval as Interval),
    };

    // Enrich with live market data if the service is available
    if (this.marketDataService) {
      const snapshot = this.marketDataService.getSnapshot(symbol);
      if (snapshot) {
        context.markPrice     = snapshot.markPrice
          ? parseFloat(snapshot.markPrice) : undefined;
        context.fundingRate   = snapshot.fundingRate
          ? parseFloat(snapshot.fundingRate) : undefined;
        context.bookImbalance = snapshot.bookImbalance;
        context.spreadPct     = snapshot.spreadPercent;
      }
    }

    return context;
  }

  // ─── Factory ────────────────────────────────────────────────────────────

  private createStrategy(config: StrategyConfig): BaseStrategy {
    const Ctor = STRATEGY_REGISTRY.get(config.name);
    if (!Ctor) {
      throw new StrategyError(
        `Unknown strategy type: "${config.name}". ` +
        `Available: ${[...STRATEGY_REGISTRY.keys()].join(', ')}`,
        config.id,
      );
    }
    return new Ctor(config);
  }
}
