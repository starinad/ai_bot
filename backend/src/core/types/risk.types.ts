import { SignalDirection } from './signal.types.js';

// ─── Parameters ───────────────────────────────────────────────────────────────

export interface RiskParameters {
  // ── Position limits ────────────────────────────────────────────────────────
  /** Maximum single position notional value (USDT). */
  maxPositionSizeUsdt:      number;
  /** Maximum total portfolio notional exposure (USDT). */
  maxTotalExposureUsdt:     number;
  /** Maximum number of simultaneously open positions. */
  maxPositionsCount:        number;
  /** Maximum leverage allowed on any single trade. */
  maxLeverage:              number;
  /** Maximum position as a percentage of account equity. */
  maxPositionSizePercent:   number;

  // ── Risk per trade ─────────────────────────────────────────────────────────
  /**
   * Maximum equity risked on a single trade, expressed as a percentage.
   * Position size is calculated so that the stop-loss distance does not
   * exceed this fraction of equity.
   * Default: 1.0 (= 1 % of equity).
   */
  maxRiskPerTradePercent:   number;

  // ── Loss limits ────────────────────────────────────────────────────────────
  /** Maximum realised loss in a calendar day (USDT). */
  maxDailyLossUsdt:         number;
  /** Maximum realised loss in a calendar day (%). */
  maxDailyLossPercent:      number;
  /** Hard-halt drawdown threshold (%). */
  maxDrawdownPercent:       number;

  // ── Drawdown graduated response ────────────────────────────────────────────
  drawdownWarningPercent:   number;
  drawdownReduceSizePercent: number;
  drawdownBlockEntryPercent: number;
  drawdownEmergencyPercent: number;

  // ── Trade-count limit ──────────────────────────────────────────────────────
  /** Maximum new trade entries per calendar day. 0 = unlimited. */
  maxDailyTrades:           number;

  // ── Margin safety ──────────────────────────────────────────────────────────
  /** Block new orders if available margin / margin balance < X %. */
  minAvailableMarginPercent: number;

  // ── Liquidation protection ─────────────────────────────────────────────────
  /**
   * Minimum required distance between entry price and estimated liquidation
   * price, expressed as a percentage of entry price.
   * Default: 5 (= liquidation must be at least 5 % away from entry).
   */
  minLiquidationBufferPercent: number;

  // ── Funding rate filter ────────────────────────────────────────────────────
  /**
   * Absolute funding rate (decimal, e.g. 0.001 = 0.1 %) above which a
   * WARNING is raised.
   */
  fundingRateWarnThreshold:  number;
  /**
   * Absolute funding rate above which a trade is REJECTED when the funding
   * payment is owed by the position being opened (unfavourable direction).
   */
  fundingRateRejectThreshold: number;

  // ── Volatility filter (ATR) ────────────────────────────────────────────────
  /**
   * ATR expressed as a percentage of the current price.
   * atrPercent = ATR / price × 100.
   * Trades are warned above `atrWarnPercent` and rejected above `atrRejectPercent`.
   */
  atrWarnPercent:           number;
  atrRejectPercent:         number;

  // ── Order book liquidity ───────────────────────────────────────────────────
  /**
   * Minimum order-book depth on the relevant side (USDT) required for the
   * trade to be approved.  Set to 0 to disable.
   */
  minBookLiquidityUsdt:     number;

  // ── Consecutive-loss cooldown ──────────────────────────────────────────────
  /**
   * Number of consecutive losses that triggers a timed cooldown period.
   * Unlike the circuit-breaker halt, the cooldown expires automatically.
   * Set to 0 to disable.
   */
  consecutiveLossCooldownCount: number;
  /** Duration of the cooldown period in milliseconds. */
  consecutiveLossCooldownMs:    number;

  // ── Signal controls ────────────────────────────────────────────────────────
  /** Minimum milliseconds between signals on the same symbol+direction. */
  signalCooldownMs:         number;
  /** Reject if estimated slippage exceeds X %. */
  maxSlippagePercent:       number;

  // ── Symbol lists ──────────────────────────────────────────────────────────
  /** Empty array = all symbols allowed. */
  allowedSymbols:           string[];
  blacklistedSymbols:       string[];

  // ── Hard circuit breaker ──────────────────────────────────────────────────
  /** Halt after this many consecutive losses (permanent until `resume()`). */
  consecutiveLossLimit:     number;
  /** Not used for auto-reset; kept for display / future use. */
  circuitBreakerResetMs:    number;
}

// ─── Check result ─────────────────────────────────────────────────────────────

export interface RiskCheckResult {
  passed:           boolean;
  reasons:          string[];
  approvedSize?:    string;        // Quantity in base asset
  approvedNotional?: string;       // Notional in USDT (informational)
  adjustedLeverage?: number;
  warnings:         string[];
}

// ─── State ────────────────────────────────────────────────────────────────────

export interface RiskState {
  dailyRealizedPnl:   string;
  dailyTradesCount:   number;
  peakEquity:         string;
  currentEquity:      string;
  drawdownPercent:    number;
  consecutiveLosses:  number;
  /** Unix-ms deadline until which new trades are blocked by the cooldown. */
  cooldownUntil:      number;
  openPositionsCount: number;
  totalExposureUsdt:  string;
  isHalted:           boolean;
  haltReason?:        string;
  haltedAt?:          number;
  lastUpdated:        number;
}

// ─── Metrics ──────────────────────────────────────────────────────────────────

export interface RiskMetrics {
  current:       RiskState;
  parameters:    RiskParameters;
  recentSignals: Array<{
    symbol:      string;
    direction:   SignalDirection;
    timestamp:   number;
  }>;
}

// ─── Market data snapshot passed into checks ─────────────────────────────────

export interface RiskMarketData {
  /** Current mark price (for liq-price estimation and slippage). */
  markPrice?:       number;
  /**
   * Absolute funding rate as a decimal (e.g. 0.0001 = 0.01 %).
   * Positive = longs pay shorts.
   */
  fundingRate?:     number;
  /** ATR value (in price units) for the signal's primary interval. */
  atr?:             number;
  /** ATR expressed as percentage of current price. */
  atrPercent?:      number;
  /** Total USDT depth on the BID side (top N levels). */
  bidDepthUsdt?:    number;
  /** Total USDT depth on the ASK side (top N levels). */
  askDepthUsdt?:    number;
}
