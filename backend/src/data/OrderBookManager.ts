import { OrderBook, OrderBookLevel } from '../core/types/index.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('OrderBookManager');

// ─── Constants ────────────────────────────────────────────────────────────────

const MAX_DEPTH         = 20;
const STALE_THRESHOLD_MS = 10_000;   // warn if no update for 10 s

// ─── Types ────────────────────────────────────────────────────────────────────

export interface BookDepthInfo {
  bidVolume: number;
  askVolume: number;
  /** Imbalance in range [-1, +1].  Positive = more bid pressure. */
  imbalance: number;
}

// ─── OrderBookManager ─────────────────────────────────────────────────────────

export class OrderBookManager {
  /** Most recent order book per symbol (always a clean snapshot). */
  private readonly books        = new Map<string, OrderBook>();
  /** Unix ms of last successful update per symbol. */
  private readonly lastUpdateAt = new Map<string, number>();
  /** Set of symbols that have received at least one snapshot. */
  private readonly ready        = new Set<string>();

  // ─── Initialisation ──────────────────────────────────────────────────────

  /**
   * Store a full order-book snapshot (from REST `/fapi/v1/depth` or a
   * `@depthN@<speed>` partial-depth WS message).
   */
  initSnapshot(book: OrderBook): void {
    this.books.set(book.symbol, {
      ...book,
      bids: this.sortAndTrim(book.bids, 'bids'),
      asks: this.sortAndTrim(book.asks, 'asks'),
    });
    this.lastUpdateAt.set(book.symbol, Date.now());
    this.ready.add(book.symbol);
  }

  /**
   * Apply an incremental diff-depth WS event.
   * Silently ignores events that are older than the current snapshot.
   *
   * @returns The updated book, or null if the update was stale / symbol unknown.
   */
  applyDiff(
    symbol:       string,
    lastUpdateId: number,
    bids:         OrderBookLevel[],
    asks:         OrderBookLevel[],
  ): OrderBook | null {
    const book = this.books.get(symbol);
    if (!book) {
      logger.debug(`No snapshot for ${symbol} — skipping diff`);
      return null;
    }

    // Drop stale updates (lastUpdateId from exchange <= what we already have)
    if (lastUpdateId <= book.lastUpdateId) return null;

    book.lastUpdateId = lastUpdateId;
    book.timestamp    = Date.now();
    book.bids         = this.applyLevels(book.bids, bids, 'bids');
    book.asks         = this.applyLevels(book.asks, asks, 'asks');

    this.lastUpdateAt.set(symbol, Date.now());
    return book;
  }

  // ─── Status ───────────────────────────────────────────────────────────────

  /** True if at least one snapshot has been received for this symbol. */
  isReady(symbol: string): boolean {
    return this.ready.has(symbol);
  }

  /** Milliseconds since the last successful update (Infinity if never). */
  getLastUpdateAge(symbol: string): number {
    const t = this.lastUpdateAt.get(symbol);
    return t === undefined ? Infinity : Date.now() - t;
  }

  /** True if the book has not been updated within STALE_THRESHOLD_MS. */
  isStale(symbol: string): boolean {
    return this.getLastUpdateAge(symbol) > STALE_THRESHOLD_MS;
  }

  // ─── Accessors ───────────────────────────────────────────────────────────

  getBook(symbol: string): OrderBook | undefined {
    return this.books.get(symbol);
  }

  getBestBid(symbol: string): string | undefined {
    return this.books.get(symbol)?.bids[0]?.price;
  }

  getBestAsk(symbol: string): string | undefined {
    return this.books.get(symbol)?.asks[0]?.price;
  }

  /** Arithmetic mid-price. */
  getMidPrice(symbol: string): string | undefined {
    const book = this.books.get(symbol);
    if (!book?.bids[0] || !book.asks[0]) return undefined;
    const mid = (parseFloat(book.bids[0].price) + parseFloat(book.asks[0].price)) / 2;
    return mid.toFixed(8);
  }

  /** Absolute spread (ask − bid). */
  getSpread(symbol: string): string | undefined {
    const book = this.books.get(symbol);
    if (!book?.bids[0] || !book.asks[0]) return undefined;
    const spread = parseFloat(book.asks[0].price) - parseFloat(book.bids[0].price);
    return spread.toFixed(8);
  }

  /**
   * Relative spread as a fraction of the mid price.
   * Returns 0 if the book is empty.
   */
  getSpreadPercent(symbol: string): number {
    const book = this.books.get(symbol);
    if (!book?.bids[0] || !book.asks[0]) return 0;
    const bid  = parseFloat(book.bids[0].price);
    const ask  = parseFloat(book.asks[0].price);
    const mid  = (bid + ask) / 2;
    return mid === 0 ? 0 : (ask - bid) / mid;
  }

  /** Top `n` bid levels (highest price first). */
  getTopBids(symbol: string, levels = MAX_DEPTH): OrderBookLevel[] {
    return (this.books.get(symbol)?.bids ?? []).slice(0, levels);
  }

  /** Top `n` ask levels (lowest price first). */
  getTopAsks(symbol: string, levels = MAX_DEPTH): OrderBookLevel[] {
    return (this.books.get(symbol)?.asks ?? []).slice(0, levels);
  }

  /**
   * Order-book imbalance over the top `levels` levels.
   * Returns a value in [−1, +1]:
   *   +1  = all volume is on the bid (strong buy pressure)
   *   −1  = all volume is on the ask (strong sell pressure)
   *    0  = balanced
   */
  getImbalance(symbol: string, levels = 5): number {
    const book = this.books.get(symbol);
    if (!book) return 0;
    const bidVol = book.bids.slice(0, levels).reduce((s, l) => s + parseFloat(l.qty), 0);
    const askVol = book.asks.slice(0, levels).reduce((s, l) => s + parseFloat(l.qty), 0);
    const total  = bidVol + askVol;
    return total === 0 ? 0 : (bidVol - askVol) / total;
  }

  /** Total quoted bid/ask volume and imbalance for the top `levels` levels. */
  getDepthInfo(symbol: string, levels = 5): BookDepthInfo {
    const book = this.books.get(symbol);
    if (!book) return { bidVolume: 0, askVolume: 0, imbalance: 0 };
    const bidVolume = book.bids.slice(0, levels).reduce((s, l) => s + parseFloat(l.qty), 0);
    const askVolume = book.asks.slice(0, levels).reduce((s, l) => s + parseFloat(l.qty), 0);
    const total     = bidVolume + askVolume;
    return {
      bidVolume,
      askVolume,
      imbalance: total === 0 ? 0 : (bidVolume - askVolume) / total,
    };
  }

  /**
   * Volume-weighted average price over the top `levels` levels
   * (weighted by qty, then averaged between bid and ask sides).
   */
  getVWAP(symbol: string, levels = 5): number | undefined {
    const book = this.books.get(symbol);
    if (!book?.bids[0] || !book.asks[0]) return undefined;

    const vwap = (side: OrderBookLevel[]): number => {
      const top    = side.slice(0, levels);
      const totalQ = top.reduce((s, l) => s + parseFloat(l.qty), 0);
      if (totalQ === 0) return 0;
      return top.reduce((s, l) => s + parseFloat(l.price) * parseFloat(l.qty), 0) / totalQ;
    };

    return (vwap(book.bids) + vwap(book.asks)) / 2;
  }

  /** All symbols that have an initialised book. */
  getSymbols(): string[] {
    return [...this.books.keys()];
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  /** Apply incremental level updates to one side of the book. */
  private applyLevels(
    current: OrderBookLevel[],
    updates: OrderBookLevel[],
    side:    'bids' | 'asks',
  ): OrderBookLevel[] {
    const map = new Map(current.map(l => [l.price, l.qty]));

    for (const level of updates) {
      if (parseFloat(level.qty) === 0) {
        map.delete(level.price);
      } else {
        map.set(level.price, level.qty);
      }
    }

    return this.sortAndTrim([...map.entries()].map(([price, qty]) => ({ price, qty })), side);
  }

  private sortAndTrim(levels: OrderBookLevel[], side: 'bids' | 'asks'): OrderBookLevel[] {
    const sorted = [...levels];
    if (side === 'bids') {
      sorted.sort((a, b) => parseFloat(b.price) - parseFloat(a.price));
    } else {
      sorted.sort((a, b) => parseFloat(a.price) - parseFloat(b.price));
    }
    return sorted.slice(0, MAX_DEPTH);
  }
}
