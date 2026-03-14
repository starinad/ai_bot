import { BinanceApiClient } from '../exchange/BinanceApiClient.js';
import { CandleAggregator } from './CandleAggregator.js';
import { OrderBookManager } from './OrderBookManager.js';
import { FundingRateTracker } from './FundingRateTracker.js';
import { eventBus } from '../events/EventBus.js';
import { EVENT_TYPES } from '../events/event.constants.js';
import { createLogger } from '../utils/logger.js';
import { Candle, Interval, MarkPrice, OrderBook } from '../core/types/index.js';
import { RiskMarketData } from '../core/types/risk.types.js';
import {
  CandleClosedEvent,
  CandleUpdatedEvent,
  MarkPriceUpdatedEvent,
  OrderBookUpdatedEvent,
} from '../events/event.types.js';

const logger = createLogger('MarketDataService');

// ─── Types ────────────────────────────────────────────────────────────────────

/** Timeframes supported out-of-the-box. */
export const SUPPORTED_INTERVALS: readonly Interval[] = [
  '1m', '5m', '15m', '1h', '4h', '1d',
] as const;

export interface MarketDataConfig {
  /** Symbols to subscribe to, e.g. ['BTCUSDT', 'ETHUSDT']. */
  symbols:               string[];
  /** Kline intervals to stream and cache. */
  intervals:             Interval[];
  /** Number of historical candles to pre-load on init. */
  historicalBars?:       number;
  /** Whether to subscribe to order-book depth streams. */
  enableOrderBook?:      boolean;
  /** Whether to subscribe to aggregate-trade streams. */
  enableAggTrades?:      boolean;
  /** How often (ms) to log stream-health diagnostics. 0 = disabled. */
  healthCheckIntervalMs?: number;
}

/** Consolidated real-time view of a single symbol. */
export interface MarketSnapshot {
  symbol:          string;
  timestamp:       number;
  markPrice:       string;
  indexPrice:      string;
  bestBid:         string;
  bestAsk:         string;
  spread:          string;
  spreadPercent:   number;
  fundingRate:     string;
  nextFundingTime: number;
  secondsUntilFunding: number;
  volume24h:       string;
  bookImbalance:   number;
  /** Latest closed candles, one per tracked interval. */
  latestCandles:   Partial<Record<Interval, Candle | undefined>>;
}

// ─── Defaults ────────────────────────────────────────────────────────────────

const DEFAULT_CONFIG: Required<MarketDataConfig> = {
  symbols:                [],
  intervals:              [...SUPPORTED_INTERVALS],
  historicalBars:         300,
  enableOrderBook:        true,
  enableAggTrades:        false,         // high-frequency; opt-in only
  healthCheckIntervalMs:  60_000,
};

// ─── MarketDataService ────────────────────────────────────────────────────────

export class MarketDataService {
  readonly candles:       CandleAggregator;
  readonly orderBook:     OrderBookManager;
  readonly fundingRates:  FundingRateTracker;

  private readonly config: Required<MarketDataConfig>;
  private readonly unsubscribers: Array<() => void> = [];
  private healthTimer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    private readonly apiClient: BinanceApiClient,
    config: MarketDataConfig,
  ) {
    this.config     = { ...DEFAULT_CONFIG, ...config };
    this.candles    = new CandleAggregator();
    this.orderBook  = new OrderBookManager();
    this.fundingRates = new FundingRateTracker();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Lifecycle
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Load historical candles and fetch initial order-book snapshots.
   * Call before `startStreaming()`.
   */
  async initialize(): Promise<void> {
    logger.info('Initializing MarketDataService', {
      symbols:   this.config.symbols,
      intervals: this.config.intervals,
      bars:      this.config.historicalBars,
    });

    await this.loadAllHistoricalCandles();

    if (this.config.enableOrderBook) {
      await this.fetchAllOrderBookSnapshots();
    }

    logger.info('MarketDataService initialized', {
      symbols: this.config.symbols.length,
    });
  }

  /**
   * Start all WebSocket streams and EventBus subscriptions.
   * Call after `initialize()`.
   */
  startStreaming(): void {
    if (this.running) {
      logger.warn('MarketDataService already streaming');
      return;
    }
    this.running = true;

    logger.info('Starting market data streams');

    this.subscribeToCandles();
    this.subscribeToMarkPrices();
    this.subscribeToOrderBookEvents();

    this.startKlineStreams();
    this.startMarkPriceStreams();
    if (this.config.enableOrderBook)  this.startDepthStreams();
    if (this.config.enableAggTrades)  this.startAggTradeStreams();

    if (this.config.healthCheckIntervalMs > 0) {
      this.healthTimer = setInterval(
        () => this.runHealthCheck(),
        this.config.healthCheckIntervalMs,
      );
    }
  }

  /** Stop all streams and EventBus subscriptions. */
  stop(): void {
    this.running = false;

    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;

    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = undefined;
    }

    logger.info('MarketDataService stopped');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Queries
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Consolidated market snapshot for a symbol.
   * Returns undefined if no mark-price data has been received yet.
   */
  getSnapshot(symbol: string): MarketSnapshot | undefined {
    const fundingState = this.fundingRates.getState(symbol);
    if (!fundingState) return undefined;

    const bestBid      = this.orderBook.getBestBid(symbol)         ?? '0';
    const bestAsk      = this.orderBook.getBestAsk(symbol)         ?? '0';
    const spread       = this.orderBook.getSpread(symbol)          ?? '0';
    const spreadPct    = this.orderBook.getSpreadPercent(symbol);
    const imbalance    = this.orderBook.getImbalance(symbol);

    // Volume: use last closed 1d candle's quoteVolume if available
    const daily        = this.candles.getCurrentCandle(symbol, '1d');
    const volume24h    = daily?.quoteVolume ?? '0';

    const latestCandles: Partial<Record<Interval, Candle | undefined>> = {};
    for (const iv of this.config.intervals) {
      latestCandles[iv] = this.candles.getCurrentCandle(symbol, iv);
    }

    return {
      symbol,
      timestamp:           fundingState.lastUpdatedAt,
      markPrice:           fundingState.markPrice,
      indexPrice:          fundingState.markPrice,   // Updated below on next MARK_PRICE event
      bestBid,
      bestAsk,
      spread,
      spreadPercent:       spreadPct,
      fundingRate:         fundingState.currentRate,
      nextFundingTime:     fundingState.nextFundingTime,
      secondsUntilFunding: this.fundingRates.getSecondsUntilFunding(symbol),
      volume24h,
      bookImbalance:       imbalance,
      latestCandles,
    };
  }

  /**
   * Build a `RiskMarketData` snapshot for the given symbol.
   *
   * Provides funding rate and mark price to `FundingRateCheck` and
   * `LiquidationProtectionCheck`.  ATR (`atr`/`atrPercent`) is derived from the
   * most recent 1h candles using the standard 14-period True-Range formula so
   * that `VolatilityCheck` has real numbers to evaluate against.
   *
   * Returns an empty object (all fields undefined) if no mark-price data has
   * been received yet for the symbol — each risk check is responsible for
   * gracefully skipping when its required fields are absent.
   */
  getRiskMarketData(symbol: string): RiskMarketData {
    const snapshot = this.getSnapshot(symbol);
    if (!snapshot) return {};

    const markPrice   = parseFloat(snapshot.markPrice);
    const fundingRate = parseFloat(snapshot.fundingRate);

    const result: RiskMarketData = {
      markPrice:   markPrice > 0        ? markPrice   : undefined,
      fundingRate: isFinite(fundingRate) ? fundingRate : undefined,
    };

    // ── ATR (14-period) from 1h candles ─────────────────────────────────────
    const ohlcv = this.candles.getOHLCV(symbol, '1h', 50);
    if (ohlcv && ohlcv.highs.length >= 15) {
      const highs  = ohlcv.highs;
      const lows   = ohlcv.lows;
      const closes = ohlcv.closes;
      const period = 14;
      const n      = closes.length;

      // Wilder's smoothed ATR
      let atr = 0;
      for (let i = 1; i <= period; i++) {
        const tr = Math.max(
          highs[n - period - 1 + i]  - lows[n - period - 1 + i],
          Math.abs(highs[n - period - 1 + i]  - closes[n - period - 2 + i]),
          Math.abs(lows[n - period - 1 + i]   - closes[n - period - 2 + i]),
        );
        atr += tr;
      }
      atr /= period;

      for (let i = n - period; i < n; i++) {
        const tr = Math.max(
          highs[i]  - lows[i],
          Math.abs(highs[i]  - closes[i - 1]),
          Math.abs(lows[i]   - closes[i - 1]),
        );
        atr = (atr * (period - 1) + tr) / period;
      }

      if (atr > 0 && markPrice > 0) {
        result.atr        = atr;
        result.atrPercent = (atr / markPrice) * 100;
      }
    }

    return result;
  }

  /**
   * True when all of the following are ready for a symbol:
   *   - All requested intervals have ≥ 50 historical candles
   *   - At least one mark-price update has been received
   */
  isSymbolReady(symbol: string, minCandles = 50): boolean {
    if (!this.fundingRates.getState(symbol)) return false;
    for (const iv of this.config.intervals) {
      if (!this.candles.hasMinimumCandles(symbol, iv, minCandles)) return false;
    }
    return true;
  }

  /** Symbols being tracked. */
  getSymbols(): string[] { return [...this.config.symbols]; }

  /** Intervals being tracked. */
  getIntervals(): Interval[] { return [...this.config.intervals]; }

  // ═══════════════════════════════════════════════════════════════════════════
  // EventBus subscriptions (listen for events emitted by BinanceApiClient)
  // ═══════════════════════════════════════════════════════════════════════════

  private subscribeToCandles(): void {
    this.unsubscribers.push(
      eventBus.subscribe<CandleClosedEvent>(
        EVENT_TYPES.CANDLE_CLOSED,
        (event) => {
          const candle = event.payload as Candle;
          this.candles.onCandleClosed(candle);
        },
        'MarketDataService:CandleClosed',
      ),

      eventBus.subscribe<CandleUpdatedEvent>(
        EVENT_TYPES.CANDLE_UPDATED,
        (event) => {
          const candle = event.payload as Candle;
          this.candles.onCandleUpdate(candle);
        },
        'MarketDataService:CandleUpdated',
      ),
    );
  }

  private subscribeToMarkPrices(): void {
    this.unsubscribers.push(
      eventBus.subscribe<MarkPriceUpdatedEvent>(
        EVENT_TYPES.MARK_PRICE_UPDATED,
        (event) => {
          const mp = event.payload as MarkPrice;

          // Update funding rate tracker
          this.fundingRates.update(
            mp.symbol,
            mp.lastFundingRate,
            mp.nextFundingTime,
            mp.markPrice,
          );

          // Emit enriched MARKET_DATA_UPDATE
          this.emitMarketDataUpdate(mp);
        },
        'MarketDataService:MarkPrice',
      ),
    );
  }

  private subscribeToOrderBookEvents(): void {
    if (!this.config.enableOrderBook) return;

    this.unsubscribers.push(
      eventBus.subscribe<OrderBookUpdatedEvent>(
        EVENT_TYPES.ORDER_BOOK_UPDATED,
        (event) => {
          // Partial-depth snapshots are directly applied as full snapshots
          this.orderBook.initSnapshot(event.payload as OrderBook);
        },
        'MarketDataService:OrderBook',
      ),
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Binance WS stream management
  // ═══════════════════════════════════════════════════════════════════════════

  private startKlineStreams(): void {
    const subscriptions = this.config.symbols.flatMap(symbol =>
      this.config.intervals.map(interval => ({ symbol, interval })),
    );

    // Use a single combined WS connection for all klines.
    // Binance allows up to 1024 streams per connection; 5 symbols × 6 intervals = 30.
    const unsub = this.apiClient.subscribeMultipleKlines(subscriptions);
    this.unsubscribers.push(unsub);

    logger.debug(`Kline streams started (${subscriptions.length} streams, combined)`);
  }

  private startMarkPriceStreams(): void {
    // Combine all symbol mark-price streams into one WS connection.
    const streams = this.config.symbols.map(
      s => `${s.toLowerCase()}@markPrice@1s`,
    );

    if (streams.length === 0) return;

    // Use subscribeMultiple to avoid one connection per symbol
    const unsub = this.apiClient.ws.subscribeMultiple(streams, (data) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = data as any;
      if (d.e === 'markPriceUpdate') {
        const mp = {
          symbol:               d.s,
          markPrice:            d.p,
          indexPrice:           d.i,
          estimatedSettlePrice: d.P,
          lastFundingRate:      d.r,
          nextFundingTime:      Number(d.T),
          interestRate:         d.R ?? '0',
          timestamp:            Number(d.E),
        };
        eventBus.publish(EVENT_TYPES.MARK_PRICE_UPDATED, mp, 'MarketDataService');
      }
    });

    this.unsubscribers.push(unsub);
    logger.debug(`Mark-price streams started for ${this.config.symbols.length} symbols`);
  }

  private startDepthStreams(): void {
    const streams = this.config.symbols.map(
      s => `${s.toLowerCase()}@depth20@100ms`,
    );

    if (streams.length === 0) return;

    const unsub = this.apiClient.ws.subscribeMultiple(streams, (data) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = data as any;
      if (!d || (!d.bids && !d.b)) return;

      // Partial-depth stream payload: { s?, lastUpdateId, bids/b, asks/a }
      const symbol    = (d.s as string | undefined)?.toUpperCase();
      if (!symbol) return;

      const book: OrderBook = {
        symbol,
        lastUpdateId: Number(d.lastUpdateId ?? d.u ?? 0),
        bids: ((d.bids ?? d.b ?? []) as string[][]).map(
          ([price, qty]) => ({ price, qty }),
        ),
        asks: ((d.asks ?? d.a ?? []) as string[][]).map(
          ([price, qty]) => ({ price, qty }),
        ),
        timestamp: Number(d.T ?? d.E ?? Date.now()),
      };

      eventBus.publish(EVENT_TYPES.ORDER_BOOK_UPDATED, book, 'MarketDataService');
    });

    this.unsubscribers.push(unsub);
    logger.debug(`Depth streams started for ${this.config.symbols.length} symbols`);
  }

  private startAggTradeStreams(): void {
    for (const symbol of this.config.symbols) {
      const unsub = this.apiClient.subscribeAggTrades(symbol);
      this.unsubscribers.push(unsub);
    }
    logger.debug(`Agg-trade streams started for ${this.config.symbols.length} symbols`);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Historical loading
  // ═══════════════════════════════════════════════════════════════════════════

  private async loadAllHistoricalCandles(): Promise<void> {
    const tasks: Array<() => Promise<void>> = [];

    for (const symbol of this.config.symbols) {
      for (const interval of this.config.intervals) {
        tasks.push(() => this.loadHistoricalCandles(symbol, interval));
      }
    }

    // Load up to 5 symbol/interval pairs concurrently to stay within rate limits
    await this.runConcurrent(tasks, 5);

    logger.info('Historical candles loaded', {
      symbols:   this.config.symbols.length,
      intervals: this.config.intervals.length,
    });
  }

  private async loadHistoricalCandles(symbol: string, interval: Interval): Promise<void> {
    try {
      const candles = await this.apiClient.rest.getKlines(
        symbol,
        interval,
        this.config.historicalBars,
      );
      this.candles.initFromHistorical(symbol, interval, candles);
      logger.debug(`Loaded ${candles.length} × ${interval} candles for ${symbol}`);
    } catch (err) {
      logger.error(`Failed to load ${interval} candles for ${symbol}`, {
        error: (err as Error).message,
      });
    }
  }

  private async fetchAllOrderBookSnapshots(): Promise<void> {
    const tasks = this.config.symbols.map(
      symbol => () => this.fetchOrderBookSnapshot(symbol),
    );
    await this.runConcurrent(tasks, 5);

    logger.info('Order book snapshots fetched', { symbols: this.config.symbols.length });
  }

  private async fetchOrderBookSnapshot(symbol: string): Promise<void> {
    try {
      const book = await this.apiClient.rest.getDepthSnapshot(symbol, 20);
      this.orderBook.initSnapshot(book);
      logger.debug(`Order book snapshot for ${symbol}`, {
        lastUpdateId: book.lastUpdateId,
        bids: book.bids.length,
        asks: book.asks.length,
      });
    } catch (err) {
      logger.error(`Failed to fetch order book snapshot for ${symbol}`, {
        error: (err as Error).message,
      });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Event emission
  // ═══════════════════════════════════════════════════════════════════════════

  private emitMarketDataUpdate(mp: MarkPrice): void {
    const bestBid = this.orderBook.getBestBid(mp.symbol) ?? '0';
    const bestAsk = this.orderBook.getBestAsk(mp.symbol) ?? '0';
    const spread  = this.orderBook.getSpread(mp.symbol)  ?? '0';

    // 24 h volume from the daily candle if available
    const daily   = this.candles.getCurrentCandle(mp.symbol, '1d');

    eventBus.publish(EVENT_TYPES.MARKET_DATA_UPDATE, {
      symbol:          mp.symbol,
      markPrice:       mp.markPrice,
      indexPrice:      mp.indexPrice,
      bestBid,
      bestAsk,
      spread,
      volume24h:       daily?.quoteVolume ?? '0',
      fundingRate:     mp.lastFundingRate,
      nextFundingTime: mp.nextFundingTime,
      timestamp:       mp.timestamp,
    }, 'MarketDataService');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Health check
  // ═══════════════════════════════════════════════════════════════════════════

  private runHealthCheck(): void {
    const STALE_CANDLE_MS   = 5 * 60_000;   // 5 min — warn if 1m candle is stale
    const STALE_MARK_MS     = 10_000;        // 10 s — mark price should tick every 1 s

    let issues = 0;

    for (const symbol of this.config.symbols) {
      // Check mark-price freshness via funding rate tracker
      const fr = this.fundingRates.getState(symbol);
      if (!fr) {
        logger.warn(`[Health] No mark-price data yet for ${symbol}`);
        issues++;
      } else if (Date.now() - fr.lastUpdatedAt > STALE_MARK_MS) {
        logger.warn(`[Health] Mark-price stale for ${symbol}`, {
          ageMs: Date.now() - fr.lastUpdatedAt,
        });
        issues++;
      }

      // Check 1m candle freshness
      const age1m = this.candles.getUpdateAge(symbol, '1m');
      if (age1m > STALE_CANDLE_MS) {
        logger.warn(`[Health] 1m candle stale for ${symbol}`, { ageMs: age1m });
        issues++;
      }

      // Check order book freshness
      if (this.config.enableOrderBook && this.orderBook.isStale(symbol)) {
        logger.warn(`[Health] Order book stale for ${symbol}`, {
          ageMs: this.orderBook.getLastUpdateAge(symbol),
        });
        issues++;
      }
    }

    if (issues === 0) {
      logger.debug('[Health] All streams healthy');
    } else {
      logger.warn(`[Health] ${issues} stream issue(s) detected`);
      eventBus.publish(EVENT_TYPES.ERROR_EVENT, {
        severity:  'LOW',
        code:      'STREAM_HEALTH_DEGRADED',
        message:   `${issues} market data stream(s) appear stale`,
        component: 'MarketDataService',
        context:   { issueCount: issues },
      }, 'MarketDataService');
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Concurrency helper
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Run an array of async tasks with a maximum concurrency limit.
   * All tasks are attempted; individual failures are swallowed (callers log them).
   */
  private async runConcurrent(
    tasks: Array<() => Promise<void>>,
    limit: number,
  ): Promise<void> {
    const queue   = [...tasks];
    let active    = 0;
    let resolved  = 0;
    const total   = tasks.length;

    await new Promise<void>((resolve) => {
      if (total === 0) { resolve(); return; }

      const next = (): void => {
        while (active < limit && queue.length > 0) {
          const task = queue.shift()!;
          active++;
          task().finally(() => {
            active--;
            resolved++;
            if (resolved === total) { resolve(); return; }
            next();
          });
        }
      };

      next();
    });
  }
}
