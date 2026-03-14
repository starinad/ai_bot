import { v4 as uuidv4 } from 'uuid';
import { BinanceRestClient, OrderHistoryParams, IncomeParams } from './BinanceRestClient.js';
import { BinanceWsClient } from './BinanceWsClient.js';
import { BinanceNormalizer, IncomeRecord } from './BinanceNormalizer.js';
import { RateLimiter } from './RateLimiter.js';
import { eventBus } from '../events/EventBus.js';
import { EVENT_TYPES } from '../events/event.constants.js';
import { createLogger } from '../utils/logger.js';
import {
  LISTEN_KEY_RENEWAL_INTERVAL_MS,
  DEPTH_LEVELS,
  DEPTH_UPDATE_SPEED,
} from './binance.constants.js';
import { Candle, ExchangeInfo, FundingRate, MarkPrice } from '../core/types/index.js';
import { Balance } from '../core/types/account.types.js';
import {
  Order, OrderRequest, OrderType, PositionSide, OrderSide,
} from '../core/types/order.types.js';
import { PositionRisk } from '../core/types/position.types.js';
import { Interval } from '../core/types/market.types.js';

const logger = createLogger('BinanceApiClient');

// ─── Configuration ────────────────────────────────────────────────────────────

export interface BinanceClientConfig {
  apiKey:      string;
  apiSecret:   string;
  restBaseUrl: string;
  wsBaseUrl:   string;
  testnet:     boolean;
  /** Use hedge mode (separate LONG / SHORT positions). Default: true. */
  hedgeMode?:  boolean;
}

// ─── Helper types ─────────────────────────────────────────────────────────────

export interface OpenPositionParams {
  symbol:           string;
  qty:              string;
  leverage:         number;
  marginType?:      'ISOLATED' | 'CROSSED';
  type?:            Extract<OrderType, 'MARKET' | 'LIMIT'>;
  price?:           string;          // Required when type === 'LIMIT'
  stopLoss?:        string;          // Stop-loss price (STOP_MARKET)
  takeProfit?:      string;          // Take-profit price (TAKE_PROFIT_MARKET)
  workingType?:     'MARK_PRICE' | 'CONTRACT_PRICE';
  signalId?:        string;
  strategyId?:      string;
  correlationId?:   string;
}

export interface OpenPositionResult {
  entryOrder:        Partial<Order>;
  stopLossOrder?:    Partial<Order>;
  takeProfitOrder?:  Partial<Order>;
}

export interface MarginSummary {
  totalMarginBalance: string;
  totalInitialMargin: string;
  totalMaintMargin:   string;
  availableBalance:   string;
  marginRatio:        string;
}

// ─── BinanceApiClient ─────────────────────────────────────────────────────────

export class BinanceApiClient {
  readonly rest:  BinanceRestClient;
  readonly ws:    BinanceWsClient;

  private readonly rateLimiter: RateLimiter;
  private readonly config:      BinanceClientConfig;

  private listenKey?:                string;
  private listenKeyRenewalTimer?:    ReturnType<typeof setInterval>;

  /** Exchange info cache — populated by initialize(). */
  private exchangeInfoCache:         Map<string, ExchangeInfo> = new Map();

  /** Whether hedge mode is active (dual-side positions). */
  private hedgeMode = true;

  constructor(config: BinanceClientConfig) {
    this.config      = config;
    this.rateLimiter = new RateLimiter();
    this.rest        = new BinanceRestClient(
      config.restBaseUrl, config.apiKey, config.apiSecret, this.rateLimiter,
    );
    this.ws = new BinanceWsClient(config.wsBaseUrl);

    logger.info('BinanceApiClient created', { testnet: config.testnet });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Lifecycle
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Must be called once before trading begins.
   * Fetches exchange info, syncs position mode, starts the user-data stream.
   */
  async initialize(): Promise<void> {
    logger.info('Initializing BinanceApiClient…');

    // 1 — Exchange info (symbol specs, precision, tick/step sizes)
    const symbols = await this.rest.getExchangeInfo();
    for (const s of symbols) {
      this.exchangeInfoCache.set(s.symbol, s);
    }
    logger.info(`Exchange info cached for ${this.exchangeInfoCache.size} symbols`);

    // 2 — Position mode (hedge vs one-way)
    const desired = this.config.hedgeMode ?? true;
    await this.rest.setPositionMode(desired);
    this.hedgeMode = desired;
    logger.info(`Position mode: ${this.hedgeMode ? 'HEDGE' : 'ONE-WAY'}`);

    // 3 — User data stream
    await this.startUserDataStream();

    logger.info('BinanceApiClient initialized');
  }

  async shutdown(): Promise<void> {
    logger.info('Shutting down BinanceApiClient');
    if (this.listenKeyRenewalTimer) clearInterval(this.listenKeyRenewalTimer);
    if (this.listenKey) {
      try { await this.rest.closeListenKey(this.listenKey); } catch { /* best effort */ }
    }
    this.ws.closeAll();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Position Operations
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Open a LONG position.
   * Sets leverage and margin type first, then submits entry + optional SL/TP.
   */
  async openLong(params: OpenPositionParams): Promise<OpenPositionResult> {
    return this.openPosition('BUY', 'LONG', params);
  }

  /** Open a SHORT position. */
  async openShort(params: OpenPositionParams): Promise<OpenPositionResult> {
    return this.openPosition('SELL', 'SHORT', params);
  }

  /**
   * Close an open position at market price.
   *
   * @param symbol       Trading pair.
   * @param positionSide 'LONG' | 'SHORT' in hedge mode, 'BOTH' in one-way.
   * @param qty          Quantity to close.  Omit (or pass `closePosition=true`) to close all.
   */
  async closePosition(
    symbol:       string,
    positionSide: PositionSide,
    qty?:         string,
  ): Promise<Partial<Order>> {
    const closeSide: OrderSide = this.closeSideFor(positionSide);
    const req = this.buildOrderRequest({
      symbol,
      side:         closeSide,
      positionSide: this.hedgeMode ? positionSide : 'BOTH',
      type:         'MARKET',
      qty:          qty ?? '0',
      reduceOnly:   !this.hedgeMode,
      closePosition: !qty,           // close entire position when no qty given
    });

    logger.info('Closing position', { symbol, positionSide, qty });
    return this.rest.submitOrder(req);
  }

  /**
   * Partially reduce a position.
   *
   * @param type  Defaults to MARKET.  Use LIMIT for a passive reduce.
   */
  async reducePosition(
    symbol:       string,
    positionSide: 'LONG' | 'SHORT',
    reduceQty:    string,
    type:         Extract<OrderType, 'MARKET' | 'LIMIT'> = 'MARKET',
    price?:       string,
  ): Promise<Partial<Order>> {
    const closeSide = this.closeSideFor(positionSide);
    const req = this.buildOrderRequest({
      symbol,
      side:         closeSide,
      positionSide: this.hedgeMode ? positionSide : 'BOTH',
      type,
      qty:          reduceQty,
      price,
      reduceOnly:   true,
    });

    logger.info('Reducing position', { symbol, positionSide, reduceQty, type });
    return this.rest.submitOrder(req);
  }

  /**
   * Attach a stop-loss to an existing position.
   * Uses STOP_MARKET so it triggers regardless of spread.
   */
  async setStopLoss(
    symbol:       string,
    positionSide: 'LONG' | 'SHORT',
    stopPrice:    string,
    qty?:         string,
    workingType:  'MARK_PRICE' | 'CONTRACT_PRICE' = 'MARK_PRICE',
  ): Promise<Partial<Order>> {
    const closeSide = this.closeSideFor(positionSide);
    const req = this.buildOrderRequest({
      symbol,
      side:         closeSide,
      positionSide: this.hedgeMode ? positionSide : 'BOTH',
      type:         'STOP_MARKET',
      qty:          qty ?? '0',
      stopPrice,
      closePosition: !qty,
      reduceOnly:   !this.hedgeMode,
      workingType,
    });
    return this.rest.submitOrder(req);
  }

  /**
   * Attach a take-profit to an existing position.
   */
  async setTakeProfit(
    symbol:       string,
    positionSide: 'LONG' | 'SHORT',
    stopPrice:    string,
    qty?:         string,
    workingType:  'MARK_PRICE' | 'CONTRACT_PRICE' = 'MARK_PRICE',
  ): Promise<Partial<Order>> {
    const closeSide = this.closeSideFor(positionSide);
    const req = this.buildOrderRequest({
      symbol,
      side:         closeSide,
      positionSide: this.hedgeMode ? positionSide : 'BOTH',
      type:         'TAKE_PROFIT_MARKET',
      qty:          qty ?? '0',
      stopPrice,
      closePosition: !qty,
      reduceOnly:   !this.hedgeMode,
      workingType,
    });
    return this.rest.submitOrder(req);
  }

  /**
   * Place a trailing-stop order.
   *
   * @param callbackRate  Trailing distance as a percentage (0.1 – 5.0).
   * @param activationPrice  Optional: only activate once this price is reached.
   */
  async setTrailingStop(
    symbol:          string,
    positionSide:    'LONG' | 'SHORT',
    qty:             string,
    callbackRate:    string,
    activationPrice?: string,
    workingType:     'MARK_PRICE' | 'CONTRACT_PRICE' = 'CONTRACT_PRICE',
  ): Promise<Partial<Order>> {
    const closeSide = this.closeSideFor(positionSide);
    const req = this.buildOrderRequest({
      symbol,
      side:           closeSide,
      positionSide:   this.hedgeMode ? positionSide : 'BOTH',
      type:           'TRAILING_STOP_MARKET',
      qty,
      callbackRate,
      activationPrice,
      reduceOnly:     !this.hedgeMode,
      workingType,
    });
    return this.rest.submitOrder(req);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Account Data
  // ═══════════════════════════════════════════════════════════════════════════

  /** USDT balance (wallet + available). */
  async getBalance(): Promise<Balance> {
    const account = await this.rest.getAccount();
    const usdt    = account.assets.find(a => a.asset === 'USDT');
    if (!usdt) {
      // No USDT asset found — return zeroed structure
      return {
        asset: 'USDT', walletBalance: '0', unrealizedProfit: '0',
        marginBalance: '0', maintMargin: '0', initialMargin: '0',
        positionInitialMargin: '0', openOrderInitialMargin: '0',
        crossWalletBalance: '0', crossUnPnl: '0',
        availableBalance: account.availableBalance,
        maxWithdrawAmount: account.maxWithdrawAmount,
      };
    }
    return usdt;
  }

  /** All open positions (non-zero positionAmt). */
  async getOpenPositions(symbol?: string): Promise<PositionRisk[]> {
    const all = await this.rest.getPositionRisk(symbol);
    return all.filter(p => Number(p.positionAmt) !== 0);
  }

  /** Map of symbol → liquidation price for all open positions. */
  async getLiquidationPrices(symbol?: string): Promise<Map<string, string>> {
    const open = await this.getOpenPositions(symbol);
    const map  = new Map<string, string>();
    for (const p of open) {
      const key = `${p.symbol}:${p.positionSide}`;
      map.set(key, p.liquidationPrice);
    }
    return map;
  }

  /** Overall account margin summary. */
  async getMarginUsage(): Promise<MarginSummary> {
    const account = await this.rest.getAccount();
    return {
      totalMarginBalance: account.totalMarginBalance,
      totalInitialMargin: account.totalInitialMargin,
      totalMaintMargin:   account.totalMaintMargin,
      availableBalance:   account.availableBalance,
      marginRatio:        account.marginRatio,
    };
  }

  /** Current funding rate for a symbol. */
  async getFundingRate(symbol: string): Promise<FundingRate> {
    return this.rest.getFundingRate(symbol);
  }

  /** Paginated order history for a symbol. */
  async getOrderHistory(symbol: string, params: OrderHistoryParams = {}): Promise<Partial<Order>[]> {
    return this.rest.getAllOrders(symbol, params);
  }

  /** Realised PnL income records (from Binance income history). */
  async getIncomeHistory(params: IncomeParams = {}): Promise<IncomeRecord[]> {
    return this.rest.getIncome(params);
  }

  /** Mark price and funding rate snapshot from REST. */
  async getMarkPrice(symbol: string): Promise<MarkPrice> {
    const result = await this.rest.getMarkPrice(symbol);
    return Array.isArray(result) ? result[0]! : result;
  }

  /** Exchange info for a symbol (precision, tick size, step size, etc.). */
  getExchangeInfo(symbol: string): ExchangeInfo | undefined {
    return this.exchangeInfoCache.get(symbol);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Historical Market Data
  // ═══════════════════════════════════════════════════════════════════════════

  async getHistoricalCandles(
    symbol:     string,
    interval:   Interval,
    limit  = 500,
    startTime?: number,
    endTime?:   number,
  ): Promise<Candle[]> {
    return this.rest.getKlines(symbol, interval, limit, startTime, endTime);
  }

  async getFundingRateHistory(
    symbol:     string,
    startTime?: number,
    endTime?:   number,
    limit  = 100,
  ): Promise<FundingRate[]> {
    return this.rest.getFundingRateHistory(symbol, startTime, endTime, limit);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Market Data WebSocket Subscriptions
  // ═══════════════════════════════════════════════════════════════════════════

  /** Aggregate trade stream → MARKET_DATA_TICK events. */
  subscribeAggTrades(symbol: string): () => void {
    const stream = `${symbol.toLowerCase()}@aggTrade`;
    return this.ws.subscribe(stream, (data) => {
      const tick = BinanceNormalizer.toTick(data);
      eventBus.publish(EVENT_TYPES.MARKET_DATA_TICK, tick, 'BinanceApiClient');
    });
  }

  /** Kline/candle stream → CANDLE_CLOSED / CANDLE_UPDATED events. */
  subscribeKlines(symbol: string, interval: Interval): () => void {
    const stream = `${symbol.toLowerCase()}@kline_${interval}`;
    return this.ws.subscribe(stream, (data) => {
      const candle = BinanceNormalizer.toCandleFromWsKline(data);
      eventBus.publish(
        candle.isClosed ? EVENT_TYPES.CANDLE_CLOSED : EVENT_TYPES.CANDLE_UPDATED,
        candle,
        'BinanceApiClient',
      );
    });
  }

  /**
   * Mark price stream (1 s) → MARK_PRICE_UPDATED + MARKET_DATA_UPDATE events.
   * The combined event includes funding rate, useful for risk monitoring.
   */
  subscribeMarkPrice(symbol: string): () => void {
    const stream = `${symbol.toLowerCase()}@markPrice@1s`;
    return this.ws.subscribe(stream, (data) => {
      const mp = BinanceNormalizer.toMarkPrice(data);
      eventBus.publish(EVENT_TYPES.MARK_PRICE_UPDATED, mp, 'BinanceApiClient');

      // Also emit the consolidated MARKET_DATA_UPDATE snapshot
      eventBus.publish(EVENT_TYPES.MARKET_DATA_UPDATE, {
        symbol:          mp.symbol,
        markPrice:       mp.markPrice,
        indexPrice:      mp.indexPrice,
        bestBid:         '0',   // Not available in mark-price stream
        bestAsk:         '0',
        spread:          '0',
        volume24h:       '0',
        fundingRate:     mp.lastFundingRate,
        nextFundingTime: mp.nextFundingTime,
        timestamp:       mp.timestamp,
      }, 'BinanceApiClient');
    });
  }

  /** All-symbols mark price stream (3 s). Emits one MARK_PRICE_UPDATED per symbol. */
  subscribeAllMarkPrices(): () => void {
    return this.ws.subscribe('!markPrice@arr@3s', (data) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const arr = data as any[];
      for (const raw of arr) {
        const mp = BinanceNormalizer.toMarkPrice(raw);
        eventBus.publish(EVENT_TYPES.MARK_PRICE_UPDATED, mp, 'BinanceApiClient');
      }
    });
  }

  /**
   * Partial order-book depth stream → ORDER_BOOK_UPDATED events.
   * Uses the `@depth<levels>@<speed>` format (snapshot, no merging required).
   */
  subscribeDepth(symbol: string): () => void {
    const stream = `${symbol.toLowerCase()}@depth${DEPTH_LEVELS}@${DEPTH_UPDATE_SPEED}`;
    return this.ws.subscribe(stream, (data) => {
      const book = BinanceNormalizer.toOrderBookFromWs(data);
      // Inject symbol (not present in partial-depth stream)
      (book as { symbol: string }).symbol = symbol.toUpperCase();
      eventBus.publish(EVENT_TYPES.ORDER_BOOK_UPDATED, book, 'BinanceApiClient');
    });
  }

  /**
   * Subscribe to multiple symbols using a single combined connection.
   * Reduces the number of open WebSocket connections.
   */
  subscribeMultipleKlines(subscriptions: Array<{ symbol: string; interval: Interval }>): () => void {
    const streams = subscriptions.map(
      ({ symbol, interval }) => `${symbol.toLowerCase()}@kline_${interval}`,
    );
    return this.ws.subscribeMultiple(streams, (data) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = data as any;
      if (d.e === 'kline') {
        const candle = BinanceNormalizer.toCandleFromWsKline(d);
        eventBus.publish(
          candle.isClosed ? EVENT_TYPES.CANDLE_CLOSED : EVENT_TYPES.CANDLE_UPDATED,
          candle,
          'BinanceApiClient',
        );
      }
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // User Data Stream
  // ═══════════════════════════════════════════════════════════════════════════

  async startUserDataStream(): Promise<void> {
    this.listenKey = await this.rest.createListenKey();
    logger.info('User data stream started');

    this.ws.subscribe(this.listenKey, (data) => this.handleUserDataEvent(data));

    // Renew listen key every 30 minutes (Binance expires after 60)
    this.listenKeyRenewalTimer = setInterval(async () => {
      try {
        if (this.listenKey) {
          await this.rest.renewListenKey(this.listenKey);
          logger.debug('Listen key renewed');
        }
      } catch (err) {
        logger.error('Failed to renew listen key — attempting recreation', { err });
        try {
          // Close the old stream and reopen with the new key
          if (this.listenKey) this.ws.unsubscribe(this.listenKey);
          this.listenKey = await this.rest.createListenKey();
          this.ws.subscribe(this.listenKey, (data) => this.handleUserDataEvent(data));
          logger.info('Listen key recreated');
        } catch (innerErr) {
          logger.error('Failed to recreate listen key', { err: innerErr });
          eventBus.publish(EVENT_TYPES.ERROR_EVENT, {
            severity:  'HIGH',
            code:      'LISTEN_KEY_FAILED',
            message:   'User data stream listen key could not be renewed or recreated',
            component: 'BinanceApiClient',
          }, 'BinanceApiClient');
        }
      }
    }, LISTEN_KEY_RENEWAL_INTERVAL_MS);
  }

  // ─── User Data Event Dispatcher ───────────────────────────────────────────

  private handleUserDataEvent(data: unknown): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const event = data as any;

    switch (event.e as string) {
      case 'ORDER_TRADE_UPDATE':
        this.handleOrderTradeUpdate(event.o);
        break;

      case 'ACCOUNT_UPDATE':
        this.handleAccountUpdate(event);
        break;

      case 'MARGIN_CALL':
        this.handleMarginCall(event);
        break;

      case 'ACCOUNT_CONFIG_UPDATE':
        // Leverage or margin-type change confirmed by exchange
        logger.info('Account config updated', { event });
        break;

      default:
        logger.debug(`Unhandled user data event: ${event.e as string}`);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handleOrderTradeUpdate(o: any): void {
    const status = o.X as string;

    switch (status) {
      case 'NEW':
        eventBus.publish(
          EVENT_TYPES.ORDER_SUBMITTED,
          BinanceNormalizer.toOrderFromWsUpdate(o) as Order,
          'BinanceApiClient',
        );
        break;

      case 'PARTIALLY_FILLED':
        eventBus.publish(EVENT_TYPES.ORDER_PARTIALLY_FILLED, {
          orderId:      String(o.c),
          filledQty:    String(o.l),
          remainingQty: String(Number(o.q) - Number(o.z)),
          avgPrice:     String(o.L),
        }, 'BinanceApiClient');
        break;

      case 'FILLED': {
        const fill = BinanceNormalizer.toFillFromWsOrder(o);
        eventBus.publish(EVENT_TYPES.ORDER_FILLED, fill as import('../core/types/order.types.js').Fill, 'BinanceApiClient');
        break;
      }

      case 'CANCELED':
        eventBus.publish(EVENT_TYPES.ORDER_CANCELLED, {
          orderId: String(o.c),
          reason:  String(o.R ?? 'EXCHANGE_CANCELLED'),
        }, 'BinanceApiClient');
        break;

      case 'REJECTED':
        eventBus.publish(EVENT_TYPES.ORDER_REJECTED, {
          orderId:     String(o.c),
          reason:      String(o.r ?? 'REJECTED'),
          binanceCode: o.r ? undefined : undefined,
        }, 'BinanceApiClient');
        logger.warn('Order rejected by exchange', {
          clientOrderId: o.c,
          reason:        o.r,
          symbol:        o.s,
        });
        break;

      case 'EXPIRED':
        eventBus.publish(EVENT_TYPES.ORDER_CANCELLED, {
          orderId: String(o.c),
          reason:  'EXPIRED',
        }, 'BinanceApiClient');
        break;

      default:
        logger.debug(`Unhandled order status: ${status}`, { clientOrderId: o.c });
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handleAccountUpdate(event: any): void {
    // Binance sends balance + position snapshots; we request a full REST sync for accuracy
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const balanceUpdates: any[]  = event.a?.B ?? [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const positionUpdates: any[] = event.a?.P ?? [];

    logger.debug('Account update received', {
      balances:  balanceUpdates.length,
      positions: positionUpdates.length,
      reason:    event.a?.m,
    });

    // Trigger a fresh account snapshot from REST for accuracy
    void this.rest.getAccount().then((account) => {
      eventBus.publish(EVENT_TYPES.ACCOUNT_UPDATED, account, 'BinanceApiClient');
    }).catch((err: Error) => {
      logger.error('Failed to refresh account after ACCOUNT_UPDATE', { error: err.message });
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handleMarginCall(event: any): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const positions: any[] = event.p ?? [];

    logger.warn('MARGIN CALL from Binance', {
      positionCount: positions.length,
      positions: positions.map((p) => ({
        symbol:            p.s,
        positionSide:      p.ps,
        positionAmt:       p.pa,
        marginType:        p.mt,
        isolatedWallet:    p.iw,
        markPrice:         p.mp,
        unrealizedProfit:  p.up,
        maintenanceMargin: p.mm,
      })),
    });

    eventBus.publish(EVENT_TYPES.RISK_WARNING, {
      metric:           'MARGIN_CALL',
      currentValue:     positions.length,
      warningThreshold: 0,
    }, 'BinanceApiClient');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Internal Helpers
  // ═══════════════════════════════════════════════════════════════════════════

  /** Core position-open logic shared by openLong / openShort. */
  private async openPosition(
    side:         OrderSide,
    positionSide: 'LONG' | 'SHORT',
    params:       OpenPositionParams,
  ): Promise<OpenPositionResult> {
    const {
      symbol, qty, leverage,
      marginType = 'CROSSED',
      type       = 'MARKET',
      price,
      stopLoss,
      takeProfit,
      workingType = 'MARK_PRICE',
      signalId    = uuidv4(),
      strategyId  = 'manual',
    } = params;

    logger.info(`Opening ${positionSide} position`, { symbol, qty, leverage, type });

    // 1 — Apply leverage and margin type before placing any order
    await Promise.all([
      this.rest.setLeverage(symbol, leverage),
      this.rest.setMarginType(symbol, marginType),
    ]);

    // 2 — Entry order
    const entryReq = this.buildOrderRequest({
      symbol,
      side,
      positionSide: this.hedgeMode ? positionSide : 'BOTH',
      type,
      qty,
      price:        type === 'LIMIT' ? price : undefined,
      timeInForce:  type === 'LIMIT' ? 'GTC' : undefined,
      reduceOnly:   false,
      signalId,
      strategyId,
    });
    const entryOrder = await this.rest.submitOrder(entryReq);

    const result: OpenPositionResult = { entryOrder };

    // 3 — Stop loss (parallel with take-profit if both requested)
    const slTpPromises: Promise<void>[] = [];

    if (stopLoss) {
      slTpPromises.push(
        this.setStopLoss(symbol, positionSide, stopLoss, undefined, workingType)
          .then((o) => { result.stopLossOrder = o; })
          .catch((err: Error) => {
            logger.error('Failed to set stop-loss', { symbol, stopLoss, error: err.message });
          }),
      );
    }

    if (takeProfit) {
      slTpPromises.push(
        this.setTakeProfit(symbol, positionSide, takeProfit, undefined, workingType)
          .then((o) => { result.takeProfitOrder = o; })
          .catch((err: Error) => {
            logger.error('Failed to set take-profit', { symbol, takeProfit, error: err.message });
          }),
      );
    }

    if (slTpPromises.length > 0) await Promise.allSettled(slTpPromises);

    return result;
  }

  /** Determine the closing side based on position side. */
  private closeSideFor(positionSide: PositionSide): OrderSide {
    if (positionSide === 'LONG') return 'SELL';
    if (positionSide === 'SHORT') return 'BUY';
    // One-way mode: caller determines the closing side upstream
    return 'SELL';
  }

  /**
   * Build a fully-formed OrderRequest from a partial spec.
   * Fills in required defaults (id, timestamp, reduceOnly, etc.).
   */
  private buildOrderRequest(spec: {
    symbol:          string;
    side:            OrderSide;
    positionSide:    PositionSide;
    type:            OrderType;
    qty:             string;
    price?:          string;
    stopPrice?:      string;
    activationPrice?: string;
    callbackRate?:   string;
    timeInForce?:    import('../core/types/order.types.js').TimeInForce;
    reduceOnly:      boolean;
    closePosition?:  boolean;
    postOnly?:       boolean;
    priceProtect?:   boolean;
    workingType?:    'MARK_PRICE' | 'CONTRACT_PRICE';
    signalId?:       string;
    strategyId?:     string;
    correlationId?:  string;
  }): OrderRequest {
    return {
      id:             uuidv4(),
      signalId:       spec.signalId  ?? 'manual',
      strategyId:     spec.strategyId ?? 'manual',
      symbol:         spec.symbol,
      side:           spec.side,
      positionSide:   spec.positionSide,
      type:           spec.type,
      qty:            spec.qty,
      price:          spec.price,
      stopPrice:      spec.stopPrice,
      activationPrice: spec.activationPrice,
      callbackRate:   spec.callbackRate,
      timeInForce:    spec.timeInForce,
      reduceOnly:     spec.reduceOnly,
      closePosition:  spec.closePosition,
      postOnly:       spec.postOnly ?? false,
      priceProtect:   spec.priceProtect,
      workingType:    spec.workingType,
      timestamp:      Date.now(),
    };
  }
}

// Re-export for convenience
export type { IncomeRecord } from './BinanceNormalizer.js';
