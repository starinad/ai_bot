import { Candle, Interval } from '../core/types/index.js';
import { candleOpenTime, candleCloseTime } from '../utils/time.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface OHLCVArrays {
  opens:   number[];
  highs:   number[];
  lows:    number[];
  closes:  number[];
  volumes: number[];
  /** Unix ms openTime for each candle. */
  times:   number[];
}

// ─── Constants ────────────────────────────────────────────────────────────────

const RING_BUFFER_SIZE = 500;

// ─── CandleAggregator ─────────────────────────────────────────────────────────

export class CandleAggregator {
  /** symbol → interval → closed candle ring buffer (oldest index 0). */
  private readonly history = new Map<string, Map<Interval, Candle[]>>();
  /** symbol → interval → live in-progress candle. */
  private readonly current = new Map<string, Map<Interval, Candle>>();
  /** symbol → interval → last update timestamp (ms). */
  private readonly updatedAt = new Map<string, Map<Interval, number>>();

  // ─── Event handlers ───────────────────────────────────────────────────────

  onCandleUpdate(candle: Candle): void {
    this.setCurrent(candle.symbol, candle.interval, candle);
    this.touch(candle.symbol, candle.interval);
  }

  onCandleClosed(candle: Candle): void {
    this.setCurrent(candle.symbol, candle.interval, candle);
    this.pushToHistory(candle.symbol, candle.interval, candle);
    this.touch(candle.symbol, candle.interval);
  }

  // ─── Seeding ──────────────────────────────────────────────────────────────

  /** Load REST historical candles into the ring buffer. */
  initFromHistorical(symbol: string, interval: Interval, candles: Candle[]): void {
    if (!this.history.has(symbol)) this.history.set(symbol, new Map());

    const sorted = [...candles].sort((a, b) => a.openTime - b.openTime);
    const sliced = sorted.slice(-RING_BUFFER_SIZE);

    this.history.get(symbol)!.set(interval, sliced);
    this.touch(symbol, interval);

    // Set the last candle as the "current" until a live update arrives
    const last = sliced.at(-1);
    if (last) this.setCurrent(symbol, interval, last);
  }

  // ─── History queries ──────────────────────────────────────────────────────

  /** Returns the last `limit` closed candles (newest last). */
  getHistory(symbol: string, interval: Interval, limit = 100): Candle[] {
    const arr = this.history.get(symbol)?.get(interval) ?? [];
    return arr.slice(-limit);
  }

  /** Live in-progress candle for the current period. */
  getCurrentCandle(symbol: string, interval: Interval): Candle | undefined {
    return this.current.get(symbol)?.get(interval);
  }

  /** Alias for `getCurrentCandle`. */
  getLatestCandle(symbol: string, interval: Interval): Candle | undefined {
    return this.getCurrentCandle(symbol, interval);
  }

  /** Latest close price as a number, or undefined if no candles yet. */
  getLatestClose(symbol: string, interval: Interval): number | undefined {
    const c = this.getCurrentCandle(symbol, interval);
    return c ? parseFloat(c.close) : undefined;
  }

  /** Number of closed candles in the ring buffer. */
  getCandleCount(symbol: string, interval: Interval): number {
    return this.history.get(symbol)?.get(interval)?.length ?? 0;
  }

  /** Whether the buffer has at least `min` closed candles. */
  hasMinimumCandles(symbol: string, interval: Interval, min: number): boolean {
    return this.getCandleCount(symbol, interval) >= min;
  }

  /** Age of the last update in milliseconds (0 if no update recorded). */
  getUpdateAge(symbol: string, interval: Interval): number {
    const t = this.updatedAt.get(symbol)?.get(interval);
    return t ? Date.now() - t : 0;
  }

  // ─── Array helpers (for indicator libraries) ──────────────────────────────

  getCloseArray(symbol: string, interval: Interval, limit = 200): number[] {
    return this.getHistory(symbol, interval, limit).map(c => parseFloat(c.close));
  }

  getHighArray(symbol: string, interval: Interval, limit = 200): number[] {
    return this.getHistory(symbol, interval, limit).map(c => parseFloat(c.high));
  }

  getLowArray(symbol: string, interval: Interval, limit = 200): number[] {
    return this.getHistory(symbol, interval, limit).map(c => parseFloat(c.low));
  }

  getOpenArray(symbol: string, interval: Interval, limit = 200): number[] {
    return this.getHistory(symbol, interval, limit).map(c => parseFloat(c.open));
  }

  getVolumeArray(symbol: string, interval: Interval, limit = 200): number[] {
    return this.getHistory(symbol, interval, limit).map(c => parseFloat(c.volume));
  }

  /**
   * Returns all OHLCV arrays in a single object — avoids iterating the
   * history array multiple times when multiple arrays are needed.
   */
  getOHLCV(symbol: string, interval: Interval, limit = 200): OHLCVArrays {
    const candles = this.getHistory(symbol, interval, limit);
    const opens:   number[] = new Array(candles.length);
    const highs:   number[] = new Array(candles.length);
    const lows:    number[] = new Array(candles.length);
    const closes:  number[] = new Array(candles.length);
    const volumes: number[] = new Array(candles.length);
    const times:   number[] = new Array(candles.length);

    for (let i = 0; i < candles.length; i++) {
      const c   = candles[i]!;
      opens[i]   = parseFloat(c.open);
      highs[i]   = parseFloat(c.high);
      lows[i]    = parseFloat(c.low);
      closes[i]  = parseFloat(c.close);
      volumes[i] = parseFloat(c.volume);
      times[i]   = c.openTime;
    }

    return { opens, highs, lows, closes, volumes, times };
  }

  /** All symbols that have at least one interval initialized. */
  getSymbols(): string[] {
    return [...this.history.keys()];
  }

  /** All intervals available for a symbol. */
  getIntervals(symbol: string): Interval[] {
    return [...(this.history.get(symbol)?.keys() ?? [])] as Interval[];
  }

  // ─── Synthetic candle ─────────────────────────────────────────────────────

  /** Build a zero-valued placeholder for a period not yet received. */
  buildSyntheticCandle(symbol: string, interval: Interval): Candle {
    const nowMs = Date.now();
    return {
      symbol, interval,
      openTime:    candleOpenTime(nowMs, interval),
      closeTime:   candleCloseTime(nowMs, interval),
      open:        '0',
      high:        '0',
      low:         '0',
      close:       '0',
      volume:      '0',
      quoteVolume: '0',
      trades:      0,
      isClosed:    false,
    };
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private setCurrent(symbol: string, interval: Interval, candle: Candle): void {
    if (!this.current.has(symbol)) this.current.set(symbol, new Map());
    this.current.get(symbol)!.set(interval, candle);
  }

  private pushToHistory(symbol: string, interval: Interval, candle: Candle): void {
    if (!this.history.has(symbol)) this.history.set(symbol, new Map());
    const map = this.history.get(symbol)!;
    if (!map.has(interval)) map.set(interval, []);
    const arr = map.get(interval)!;
    arr.push(candle);
    if (arr.length > RING_BUFFER_SIZE) arr.shift();
  }

  private touch(symbol: string, interval: Interval): void {
    if (!this.updatedAt.has(symbol)) this.updatedAt.set(symbol, new Map());
    this.updatedAt.get(symbol)!.set(interval, Date.now());
  }
}
