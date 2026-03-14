import { createLogger } from '../utils/logger.js';

const logger = createLogger('FundingRateTracker');

// ─── Types ────────────────────────────────────────────────────────────────────

export interface FundingRateEntry {
  /** Funding rate for the period (e.g. '0.0001' = 0.01%). */
  rate:            string;
  /** Unix ms timestamp of this funding payment. */
  fundingTime:     number;
  /** Mark price at time of recording. */
  markPrice:       string;
}

export interface FundingRateState {
  symbol:          string;
  currentRate:     string;
  nextFundingTime: number;
  markPrice:       string;
  lastUpdatedAt:   number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const HISTORY_SIZE       = 100;   // funding periods to retain per symbol
const FUNDING_INTERVAL_H = 8;     // Binance pays every 8 hours
const HOURS_PER_YEAR     = 8_760;

// ─── FundingRateTracker ───────────────────────────────────────────────────────

export class FundingRateTracker {
  /** Latest known state per symbol. */
  private readonly states  = new Map<string, FundingRateState>();
  /** Historical funding payments, sorted oldest→newest. */
  private readonly history = new Map<string, FundingRateEntry[]>();

  // ─── Update ───────────────────────────────────────────────────────────────

  /**
   * Call this on every mark-price WebSocket update (1 s cadence).
   * Pushes a history entry once per funding period.
   */
  update(
    symbol:          string,
    rate:            string,
    nextFundingTime: number,
    markPrice:       string,
  ): void {
    const prev = this.states.get(symbol);

    // When the next-funding-time ticks forward a new period has started.
    // Archive the previous rate as a completed payment.
    if (prev && prev.nextFundingTime !== nextFundingTime && prev.nextFundingTime > 0) {
      const fundingTime = prev.nextFundingTime;
      logger.debug(`Funding payment recorded for ${symbol}`, {
        rate: prev.currentRate,
        fundingTime,
      });
      this.pushHistory(symbol, {
        rate:        prev.currentRate,
        fundingTime,
        markPrice:   prev.markPrice,
      });
    }

    this.states.set(symbol, {
      symbol,
      currentRate:     rate,
      nextFundingTime,
      markPrice,
      lastUpdatedAt:   Date.now(),
    });
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  /** Current funding rate string for a symbol (e.g. '0.0001'). */
  getRate(symbol: string): string {
    return this.states.get(symbol)?.currentRate ?? '0';
  }

  /** Unix ms timestamp when the next funding payment occurs. */
  getNextFundingTime(symbol: string): number {
    return this.states.get(symbol)?.nextFundingTime ?? 0;
  }

  /** Seconds remaining until next funding payment (0 if unknown). */
  getSecondsUntilFunding(symbol: string): number {
    const next = this.getNextFundingTime(symbol);
    if (!next) return 0;
    return Math.max(0, Math.floor((next - Date.now()) / 1_000));
  }

  /** Whether the current rate is positive (longs pay shorts). */
  isPositive(symbol: string): boolean {
    return parseFloat(this.getRate(symbol)) >= 0;
  }

  /** Full current state for a symbol, or undefined if never seen. */
  getState(symbol: string): FundingRateState | undefined {
    return this.states.get(symbol);
  }

  /** Last `limit` completed funding payments (oldest first). */
  getHistory(symbol: string, limit = 10): FundingRateEntry[] {
    return (this.history.get(symbol) ?? []).slice(-limit);
  }

  /** All tracked symbols. */
  getSymbols(): string[] {
    return [...this.states.keys()];
  }

  /**
   * Rolling average funding rate over the last `periods` payments.
   * Returns a decimal (0.0001 = 0.01%).
   */
  getAverageRate(symbol: string, periods = 21): number {
    const hist = this.getHistory(symbol, periods);
    if (!hist.length) return parseFloat(this.getRate(symbol));
    return hist.reduce((sum, e) => sum + parseFloat(e.rate), 0) / hist.length;
  }

  /**
   * Estimated funding cost (USDT) for the next period.
   * Positive = long position pays, negative = long position receives.
   *
   * @param notionalUsdt  Position notional value in USDT.
   */
  getProjectedCost(symbol: string, notionalUsdt: number): number {
    return parseFloat(this.getRate(symbol)) * notionalUsdt;
  }

  /**
   * Annualised funding rate (APR equivalent).
   * Uses current rate × 3 payments/day × 365 days.
   */
  getAnnualisedRate(symbol: string): number {
    const rate = parseFloat(this.getRate(symbol));
    const paymentsPerYear = HOURS_PER_YEAR / FUNDING_INTERVAL_H;
    return rate * paymentsPerYear;
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  private pushHistory(symbol: string, entry: FundingRateEntry): void {
    if (!this.history.has(symbol)) this.history.set(symbol, []);
    const arr = this.history.get(symbol)!;
    arr.push(entry);
    if (arr.length > HISTORY_SIZE) arr.shift();
  }
}
