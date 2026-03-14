import axios, { AxiosInstance, AxiosResponse, AxiosError } from 'axios';
import crypto from 'crypto';
import { RateLimiter } from './RateLimiter.js';
import { BinanceNormalizer, IncomeRecord } from './BinanceNormalizer.js';
import { BinanceApiError } from '../core/errors/index.js';
import { createLogger } from '../utils/logger.js';
import { Account, Candle, ExchangeInfo, FundingRate } from '../core/types/index.js';
import { Order, OrderRequest } from '../core/types/order.types.js';
import { PositionRisk } from '../core/types/position.types.js';
import { MarkPrice, OrderBook, Interval } from '../core/types/market.types.js';
import {
  FATAL_ERROR_CODES,
  RETRIABLE_ERROR_CODES,
  RETRIABLE_HTTP_STATUSES,
  MAX_RETRY_ATTEMPTS,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
} from './binance.constants.js';
import { sleep } from '../utils/time.js';

const logger = createLogger('BinanceRestClient');

// ─── Types ────────────────────────────────────────────────────────────────────

export interface OrderHistoryParams {
  startTime?: number;
  endTime?:   number;
  limit?:     number;   // max 1000
  orderId?:   number;   // fetch orders with orderId >= this
}

export interface IncomeParams {
  symbol?:     string;
  incomeType?: string;
  startTime?:  number;
  endTime?:    number;
  limit?:      number;  // max 1000
}

export interface LeverageBracket {
  bracket:          number;
  initialLeverage:  number;
  notionalCap:      number;
  notionalFloor:    number;
  maintMarginRatio: number;
  cum:              number;
}

export interface SymbolLeverageBrackets {
  symbol:   string;
  brackets: LeverageBracket[];
}

export interface CommissionRate {
  symbol:           string;
  makerCommission:  string;
  takerCommission:  string;
}

export interface SetLeverageResult {
  leverage:        number;
  maxNotionalValue: string;
  symbol:           string;
}

// ─── BinanceRestClient ────────────────────────────────────────────────────────

export class BinanceRestClient {
  private readonly http:        AxiosInstance;
  private readonly rateLimiter: RateLimiter;
  private readonly apiSecret:   string;

  constructor(
    baseUrl:     string,
    apiKey:      string,
    apiSecret:   string,
    rateLimiter: RateLimiter,
  ) {
    this.apiSecret   = apiSecret;
    this.rateLimiter = rateLimiter;

    this.http = axios.create({
      baseURL: baseUrl,
      timeout: 15_000,
      headers: {
        'X-MBX-APIKEY':  apiKey,
        'Content-Type':  'application/json',
      },
    });

    // Sync server-reported weight back into our local rate-limiter
    this.http.interceptors.response.use(
      (res: AxiosResponse) => {
        this.rateLimiter.updateFromHeaders(res.headers as Record<string, string>);
        return res;
      },
      (err: AxiosError) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const data = (err.response?.data as any);
        if (data?.code) {
          const isFatal = FATAL_ERROR_CODES.has(data.code as number);
          throw new BinanceApiError(
            (data.msg as string) ?? 'Binance API error',
            data.code as number,
            err.response?.status ?? 0,
            { isFatal, url: err.config?.url },
          );
        }
        throw err;
      },
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Account
  // ═══════════════════════════════════════════════════════════════════════════

  async getAccount(): Promise<Account> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(5);
      const res = await this.signedGet('/fapi/v2/account', {});
      return BinanceNormalizer.toAccount(res.data);
    }, 'getAccount');
  }

  async getPositionRisk(symbol?: string): Promise<PositionRisk[]> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(5);
      const params: Params = {};
      if (symbol) params['symbol'] = symbol;
      const res = await this.signedGet('/fapi/v2/positionRisk', params);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (res.data as any[]).map(BinanceNormalizer.toPositionRisk);
    }, 'getPositionRisk');
  }

  async getIncome(params: IncomeParams = {}): Promise<IncomeRecord[]> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(30);
      const p: Params = {};
      if (params.symbol)     p['symbol']     = params.symbol;
      if (params.incomeType) p['incomeType']  = params.incomeType;
      if (params.startTime)  p['startTime']   = params.startTime;
      if (params.endTime)    p['endTime']      = params.endTime;
      if (params.limit)      p['limit']        = Math.min(params.limit, 1000);
      const res = await this.signedGet('/fapi/v1/income', p);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (res.data as any[]).map(BinanceNormalizer.toIncomeRecord);
    }, 'getIncome');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Orders
  // ═══════════════════════════════════════════════════════════════════════════

  async submitOrder(req: OrderRequest): Promise<Partial<Order>> {
    await this.rateLimiter.consumeWeight(1);
    await this.rateLimiter.consumeOrderSlot();

    const params: Params = {
      symbol:           req.symbol,
      side:             req.side,
      positionSide:     req.positionSide,
      type:             req.type,
      newClientOrderId: req.newClientOrderId ?? req.id,
    };

    // Quantity — only required when NOT using closePosition
    if (req.closePosition) {
      params['closePosition'] = 'true';
    } else {
      params['quantity'] = req.qty;
      // reduceOnly only valid in one-way (BOTH) mode
      if (req.positionSide === 'BOTH' && req.reduceOnly) {
        params['reduceOnly'] = 'true';
      }
    }

    // Price fields by order type
    switch (req.type) {
      case 'LIMIT':
        params['price']       = req.price!;
        params['timeInForce'] = req.postOnly ? 'GTX' : (req.timeInForce ?? 'GTC');
        break;

      case 'STOP':
      case 'TAKE_PROFIT':
        params['price']       = req.price!;
        params['stopPrice']   = req.stopPrice!;
        params['timeInForce'] = req.timeInForce ?? 'GTC';
        break;

      case 'STOP_MARKET':
      case 'TAKE_PROFIT_MARKET':
        params['stopPrice'] = req.stopPrice!;
        break;

      case 'TRAILING_STOP_MARKET':
        params['callbackRate'] = req.callbackRate!;
        if (req.activationPrice) params['activationPrice'] = req.activationPrice;
        break;

      // MARKET — no price fields needed
    }

    if (req.workingType)  params['workingType']  = req.workingType;
    if (req.priceProtect) params['priceProtect'] = 'TRUE';

    // Note: no retry for order submission — non-idempotent
    const res = await this.signedPost('/fapi/v1/order', params);
    return BinanceNormalizer.toOrder(res.data);
  }

  async cancelOrder(symbol: string, binanceOrderId: number): Promise<void> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      await this.signedDelete('/fapi/v1/order', { symbol, orderId: binanceOrderId });
    }, 'cancelOrder');
  }

  async cancelOrderByClientId(symbol: string, clientOrderId: string): Promise<void> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      await this.signedDelete('/fapi/v1/order', { symbol, origClientOrderId: clientOrderId });
    }, 'cancelOrderByClientId');
  }

  async cancelAllOrders(symbol: string): Promise<void> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      await this.signedDelete('/fapi/v1/allOpenOrders', { symbol });
    }, 'cancelAllOrders');
  }

  async getOpenOrders(symbol?: string): Promise<Partial<Order>[]> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(40);
      const params: Params = {};
      if (symbol) params['symbol'] = symbol;
      const res = await this.signedGet('/fapi/v1/openOrders', params);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (res.data as any[]).map(BinanceNormalizer.toOrder);
    }, 'getOpenOrders');
  }

  async getAllOrders(symbol: string, params: OrderHistoryParams = {}): Promise<Partial<Order>[]> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(20);
      const p: Params = { symbol };
      if (params.startTime) p['startTime'] = params.startTime;
      if (params.endTime)   p['endTime']   = params.endTime;
      if (params.limit)     p['limit']     = Math.min(params.limit, 1000);
      if (params.orderId)   p['orderId']   = params.orderId;
      const res = await this.signedGet('/fapi/v1/allOrders', p);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (res.data as any[]).map(BinanceNormalizer.toOrder);
    }, 'getAllOrders');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Leverage & Margin
  // ═══════════════════════════════════════════════════════════════════════════

  async setLeverage(symbol: string, leverage: number): Promise<SetLeverageResult> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      const res = await this.signedPost('/fapi/v1/leverage', { symbol, leverage });
      return {
        leverage:         Number(res.data.leverage),
        maxNotionalValue: String(res.data.maxNotionalValue),
        symbol:           String(res.data.symbol),
      };
    }, 'setLeverage');
  }

  async setMarginType(symbol: string, marginType: 'ISOLATED' | 'CROSSED'): Promise<void> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      try {
        await this.signedPost('/fapi/v1/marginType', { symbol, marginType });
      } catch (err) {
        // -4046: margin type already set — not a real error
        if (err instanceof BinanceApiError && err.binanceCode === -4046) return;
        throw err;
      }
    }, 'setMarginType');
  }

  async addPositionMargin(
    symbol:       string,
    amount:       string,
    type:         1 | 2,             // 1 = add margin, 2 = reduce margin
    positionSide: 'LONG' | 'SHORT' | 'BOTH' = 'BOTH',
  ): Promise<void> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      await this.signedPost('/fapi/v1/positionMargin', {
        symbol, amount, type, positionSide,
      });
    }, 'addPositionMargin');
  }

  async setPositionMode(dualSidePosition: boolean): Promise<void> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      try {
        await this.signedPost('/fapi/v1/positionSide/dual', { dualSidePosition });
      } catch (err) {
        // -4059: already in this mode
        if (err instanceof BinanceApiError && err.binanceCode === -4059) return;
        throw err;
      }
    }, 'setPositionMode');
  }

  async getPositionMode(): Promise<boolean> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(30);
      const res = await this.signedGet('/fapi/v1/positionSide/dual', {});
      return Boolean(res.data.dualSidePosition);
    }, 'getPositionMode');
  }

  async getLeverageBrackets(symbol?: string): Promise<SymbolLeverageBrackets[]> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      const params: Params = {};
      if (symbol) params['symbol'] = symbol;
      const res = await this.signedGet('/fapi/v1/leverageBracket', params);
      // API returns array or single object depending on whether symbol was supplied
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const arr: any[] = Array.isArray(res.data) ? res.data : [res.data];
      return arr.map((s) => ({
        symbol:   s.symbol,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        brackets: (s.brackets as any[]).map((b): LeverageBracket => ({
          bracket:          b.bracket,
          initialLeverage:  b.initialLeverage,
          notionalCap:      b.notionalCap,
          notionalFloor:    b.notionalFloor,
          maintMarginRatio: b.maintMarginRatio,
          cum:              b.cum,
        })),
      }));
    }, 'getLeverageBrackets');
  }

  async getCommissionRate(symbol: string): Promise<CommissionRate> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(20);
      const res = await this.signedGet('/fapi/v1/commissionRate', { symbol });
      return {
        symbol:          res.data.symbol,
        makerCommission: res.data.makerCommissionRate,
        takerCommission: res.data.takerCommissionRate,
      };
    }, 'getCommissionRate');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Market Data
  // ═══════════════════════════════════════════════════════════════════════════

  async getKlines(
    symbol:     string,
    interval:   Interval,
    limit  = 500,
    startTime?: number,
    endTime?:   number,
  ): Promise<Candle[]> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(5);
      const params: Params = { symbol, interval, limit: Math.min(limit, 1500) };
      if (startTime) params['startTime'] = startTime;
      if (endTime)   params['endTime']   = endTime;
      const res = await this.http.get('/fapi/v1/klines', { params });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (res.data as any[]).map((raw) =>
        BinanceNormalizer.toCandle(raw, symbol, interval, true),
      );
    }, 'getKlines');
  }

  async getMarkPrice(symbol?: string): Promise<MarkPrice | MarkPrice[]> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      const params: Params = {};
      if (symbol) params['symbol'] = symbol;
      const res = await this.http.get('/fapi/v1/premiumIndex', { params });
      if (Array.isArray(res.data)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (res.data as any[]).map(BinanceNormalizer.toMarkPrice);
      }
      return BinanceNormalizer.toMarkPrice(res.data);
    }, 'getMarkPrice');
  }

  async getFundingRate(symbol: string): Promise<FundingRate> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      const res = await this.http.get('/fapi/v1/premiumIndex', { params: { symbol } });
      return {
        symbol:          res.data.symbol,
        rate:            res.data.lastFundingRate,
        nextFundingTime: Number(res.data.nextFundingTime),
        timestamp:       Number(res.data.time ?? Date.now()),
      };
    }, 'getFundingRate');
  }

  async getFundingRateHistory(
    symbol:     string,
    startTime?: number,
    endTime?:   number,
    limit  = 100,
  ): Promise<FundingRate[]> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(1);
      const params: Params = { symbol, limit: Math.min(limit, 1000) };
      if (startTime) params['startTime'] = startTime;
      if (endTime)   params['endTime']   = endTime;
      const res = await this.http.get('/fapi/v1/fundingRate', { params });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (res.data as any[]).map(BinanceNormalizer.toFundingRate);
    }, 'getFundingRateHistory');
  }

  async getDepthSnapshot(symbol: string, limit: 5 | 10 | 20 | 50 | 100 | 500 | 1000 = 20): Promise<OrderBook> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(10);
      const res = await this.http.get('/fapi/v1/depth', { params: { symbol, limit } });
      return BinanceNormalizer.toOrderBook(res.data, symbol);
    }, 'getDepthSnapshot');
  }

  async getExchangeInfo(): Promise<ExchangeInfo[]> {
    return this.withRetry(async () => {
      await this.rateLimiter.consumeWeight(40);
      const res = await this.http.get('/fapi/v1/exchangeInfo');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (res.data.symbols as any[]).map((s): ExchangeInfo => {
        const priceFilter  = s.filters.find((f: { filterType: string }) => f.filterType === 'PRICE_FILTER');
        const lotFilter    = s.filters.find((f: { filterType: string }) => f.filterType === 'LOT_SIZE');
        const minNotional  = s.filters.find((f: { filterType: string }) => f.filterType === 'MIN_NOTIONAL');
        return {
          symbol:            s.symbol,
          pricePrecision:    s.pricePrecision,
          quantityPrecision: s.quantityPrecision,
          baseAsset:         s.baseAsset,
          quoteAsset:        s.quoteAsset,
          contractType:      s.contractType,
          tickSize:          priceFilter?.tickSize ?? '0.01',
          stepSize:          lotFilter?.stepSize   ?? '0.001',
          minNotional:       minNotional?.notional ?? '5',
          maxLeverage:       s.leverageBrackets?.[0]?.initialLeverage ?? 125,
        };
      });
    }, 'getExchangeInfo');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // User Data Stream
  // ═══════════════════════════════════════════════════════════════════════════

  async createListenKey(): Promise<string> {
    await this.rateLimiter.consumeWeight(1);
    const res = await this.http.post('/fapi/v1/listenKey');
    return res.data.listenKey as string;
  }

  async renewListenKey(listenKey: string): Promise<void> {
    await this.rateLimiter.consumeWeight(1);
    await this.http.put('/fapi/v1/listenKey', null, { params: { listenKey } });
  }

  async closeListenKey(listenKey: string): Promise<void> {
    await this.rateLimiter.consumeWeight(1);
    await this.http.delete('/fapi/v1/listenKey', { params: { listenKey } });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Retry helper
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Wraps an async function with exponential-backoff retry.
   * Does NOT retry if:
   *   - The error is a fatal Binance error code (bad request, invalid param, etc.)
   *   - Max attempts have been exhausted.
   */
  private async withRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
    let lastError: Error = new Error('Unknown');

    for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));

        if (!this.isRetriable(err)) {
          throw err;
        }

        if (attempt === MAX_RETRY_ATTEMPTS) break;

        const jitter  = 1 + Math.random() * 0.2;    // ±10 % jitter
        const rawDelay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1) * jitter;
        const delay   = Math.min(rawDelay, RETRY_MAX_DELAY_MS);

        // Respect Retry-After header when Binance returns 429
        const retryAfterMs = this.extractRetryAfter(err);
        const waitMs = Math.max(delay, retryAfterMs);

        logger.warn(`Retry ${attempt}/${MAX_RETRY_ATTEMPTS} for ${label} in ${Math.round(waitMs)}ms`, {
          error: lastError.message,
        });
        await sleep(waitMs);
      }
    }

    throw lastError;
  }

  private isRetriable(err: unknown): boolean {
    if (err instanceof BinanceApiError) {
      if (FATAL_ERROR_CODES.has(err.binanceCode))      return false;
      if (RETRIABLE_ERROR_CODES.has(err.binanceCode))  return true;
      if (RETRIABLE_HTTP_STATUSES.has(err.statusCode)) return true;
      return false;
    }
    // Network-level errors (ECONNRESET, ETIMEDOUT, etc.) are retriable
    if (err instanceof Error) {
      const code = (err as NodeJS.ErrnoException).code;
      return ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE'].includes(code ?? '');
    }
    return false;
  }

  private extractRetryAfter(err: unknown): number {
    if (err instanceof BinanceApiError && err.statusCode === 429) {
      // Binance typically uses 1-minute cooling period for weight violations
      return 60_000;
    }
    return 0;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Signed request helpers
  // ═══════════════════════════════════════════════════════════════════════════

  private sign(params: Record<string, string | number | boolean>): string {
    const pairs = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]): [string, string] => [k, String(v)]);
    const query = new URLSearchParams(pairs).toString();
    return crypto.createHmac('sha256', this.apiSecret).update(query).digest('hex');
  }

  private async signedGet(path: string, params: Params) {
    const timestamped = { ...params, timestamp: Date.now() };
    const signature   = this.sign(timestamped);
    return this.http.get(path, { params: { ...timestamped, signature } });
  }

  private async signedPost(path: string, params: Params) {
    const timestamped = { ...params, timestamp: Date.now() };
    const signature   = this.sign(timestamped);
    return this.http.post(path, null, { params: { ...timestamped, signature } });
  }

  private async signedDelete(path: string, params: Params) {
    const timestamped = { ...params, timestamp: Date.now() };
    const signature   = this.sign(timestamped);
    return this.http.delete(path, { params: { ...timestamped, signature } });
  }
}

// Local alias for parameter maps
type Params = Record<string, string | number | boolean | undefined>;
