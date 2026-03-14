import Decimal from 'decimal.js';
import { eventBus }                       from '../events/EventBus.js';
import { EVENT_TYPES }                    from '../events/event.constants.js';
import { createLogger }                   from '../utils/logger.js';
import { Signal }                         from '../core/types/index.js';
import { RiskParameters, RiskCheckResult, RiskState, RiskMetrics, RiskMarketData }
                                          from '../core/types/risk.types.js';
import { Account }                        from '../core/types/account.types.js';
import { Position }                       from '../core/types/position.types.js';
import { RiskCheck, RiskCheckContext }    from './checks/RiskCheck.base.js';

// ── Built-in checks ──────────────────────────────────────────────────────────
import { SymbolAllowlistCheck }           from './checks/SymbolAllowlistCheck.js';
import { MaxPositionsCheck }              from './checks/MaxPositionsCheck.js';
import { MaxTradesPerDayCheck }           from './checks/MaxTradesPerDayCheck.js';
import { DailyLossCheck }                 from './checks/DailyLossCheck.js';
import { MarginCheck }                    from './checks/MarginCheck.js';
import { LeverageCheck }                  from './checks/LeverageCheck.js';
import { ExposureCheck }                  from './checks/ExposureCheck.js';
import { DuplicateSignalCheck }           from './checks/DuplicateSignalCheck.js';
import { ConsecutiveLossCooldownCheck }   from './checks/ConsecutiveLossCooldownCheck.js';
import { LiquidationProtectionCheck }     from './checks/LiquidationProtectionCheck.js';
import { FundingRateCheck }               from './checks/FundingRateCheck.js';
import { VolatilityCheck }                from './checks/VolatilityCheck.js';
import { OrderBookLiquidityCheck }        from './checks/OrderBookLiquidityCheck.js';
import { PositionSizeCheck }              from './checks/PositionSizeCheck.js';

import { DrawdownMonitor }                from './monitors/DrawdownMonitor.js';
import { dayStartMs }                     from '../utils/time.js';

const logger = createLogger('RiskManager');

// ─── Defaults ─────────────────────────────────────────────────────────────────

const DEFAULT_PARAMETERS: RiskParameters = {
  // Position limits
  maxPositionSizeUsdt:      1_000,
  maxTotalExposureUsdt:     5_000,
  maxPositionsCount:        5,
  maxLeverage:              10,
  maxPositionSizePercent:   10,

  // 1% rule
  maxRiskPerTradePercent:   1.0,

  // Loss limits
  maxDailyLossUsdt:         200,
  maxDailyLossPercent:      5,
  maxDrawdownPercent:       15,

  // Drawdown graduated response
  drawdownWarningPercent:   5,
  drawdownReduceSizePercent: 8,
  drawdownBlockEntryPercent: 12,
  drawdownEmergencyPercent: 15,

  // Trade-count limit
  maxDailyTrades:           20,

  // Margin safety
  minAvailableMarginPercent: 20,

  // Liquidation protection
  minLiquidationBufferPercent: 5,     // Liq price must be ≥ 5% from entry

  // Funding rate filter
  fundingRateWarnThreshold:   0.001,  // 0.1% per 8h ≈ 109% APR
  fundingRateRejectThreshold: 0.003,  // 0.3% per 8h ≈ 328% APR

  // Volatility filter (ATR / price × 100)
  atrWarnPercent:            3.0,     // Warn when ATR ≥ 3% of price
  atrRejectPercent:          7.0,     // Reject when ATR ≥ 7% of price

  // Order-book liquidity
  minBookLiquidityUsdt:      10_000,  // $10k on the relevant side

  // Consecutive-loss cooldown (soft / auto-expiring)
  consecutiveLossCooldownCount: 3,
  consecutiveLossCooldownMs:    30 * 60 * 1_000,   // 30 minutes

  // Signal controls
  signalCooldownMs:          60_000,
  maxSlippagePercent:        0.5,

  // Symbol lists
  allowedSymbols:            [],
  blacklistedSymbols:        [],

  // Hard circuit breaker
  consecutiveLossLimit:      5,
  circuitBreakerResetMs:     4 * 60 * 60 * 1_000,  // 4 hours (informational)
};

// ─── RiskManager ──────────────────────────────────────────────────────────────

export class RiskManager {
  private parameters:       RiskParameters;
  private state:            RiskState;
  private account:          Account;
  private openPositions:    Position[] = [];
  private currentDayStart:  number;

  private readonly checks:           RiskCheck[];
  private readonly drawdownMonitor:  DrawdownMonitor;
  private readonly recentSignals:    Array<{ symbol: string; direction: string; timestamp: number }> = [];

  constructor(parameters?: Partial<RiskParameters>) {
    this.parameters      = { ...DEFAULT_PARAMETERS, ...parameters };
    this.drawdownMonitor = new DrawdownMonitor();
    this.currentDayStart = dayStartMs(Date.now());

    this.state = {
      dailyRealizedPnl:   '0',
      dailyTradesCount:   0,
      peakEquity:         '0',
      currentEquity:      '0',
      drawdownPercent:    0,
      consecutiveLosses:  0,
      cooldownUntil:      0,
      openPositionsCount: 0,
      totalExposureUsdt:  '0',
      isHalted:           false,
      lastUpdated:        Date.now(),
    };

    this.account = this.emptyAccount();

    // ── Check pipeline (order matters) ────────────────────────────────────────
    //
    //  1. Fast-fail gates (no computation needed)
    //  2. Account state checks
    //  3. Market-data checks (may be skipped if data unavailable)
    //  4. Size calculators (last two — their results are min'd in evaluate())
    //
    this.checks = [
      new SymbolAllowlistCheck(),         // 1. Symbol policy
      new MaxPositionsCheck(),            // 2. Position count cap
      new MaxTradesPerDayCheck(),         // 3. Daily trade-count cap
      new DailyLossCheck(),               // 4. Daily loss limit
      new MarginCheck(),                  // 5. Available margin
      new LeverageCheck(),                // 6. Leverage cap (adjusts if too high)
      new ExposureCheck(),                // 7. Total portfolio exposure
      new DuplicateSignalCheck(),         // 8. Signal cooldown
      new ConsecutiveLossCooldownCheck(), // 9. Auto-expiring loss cooldown
      new LiquidationProtectionCheck(),   // 10. Liq-price buffer (hard protection)
      new FundingRateCheck(),             // 11. Funding rate (carry cost)
      new VolatilityCheck(),              // 12. ATR-based volatility gate
      new OrderBookLiquidityCheck(),      // 13. Order-book depth
      new PositionSizeCheck(),            // 14. Authoritative size (SL-risk + caps)
    ];

    this.registerEventListeners();
  }

  // ─── Main evaluation entry point ────────────────────────────────────────────

  /**
   * Evaluate a signal through the full risk-check pipeline.
   *
   * @param signal     The trading signal to evaluate.
   * @param marketData Optional live market data (ATR, funding, book depth, …).
   *                   Pass this from `MarketDataService.getSnapshot()` enriched
   *                   with CandleAggregator ATR data.
   */
  evaluate(signal: Signal, marketData?: RiskMarketData): RiskCheckResult {
    // ── Hard gate: system halted ─────────────────────────────────────────────
    if (this.state.isHalted) {
      const result: RiskCheckResult = {
        passed:   false,
        reasons:  [`System is halted: ${this.state.haltReason ?? 'unknown'}`],
        warnings: [],
      };
      eventBus.publish(EVENT_TYPES.RISK_CHECK_FAILED, { signalId: signal.id, result }, 'RiskManager');
      return result;
    }

    // ── Drawdown monitor ─────────────────────────────────────────────────────
    const drawdownAction = this.drawdownMonitor.evaluate(this.state, this.parameters);

    if (drawdownAction === 'EMERGENCY_HALT') {
      this.halt(`Drawdown emergency: ${this.state.drawdownPercent.toFixed(2)}%`);
      const result: RiskCheckResult = {
        passed:   false,
        reasons:  ['Emergency halt triggered by drawdown monitor'],
        warnings: [],
      };
      eventBus.publish(EVENT_TYPES.RISK_CHECK_FAILED, { signalId: signal.id, result }, 'RiskManager');
      return result;
    }

    if (drawdownAction === 'BLOCK_ENTRY') {
      const result: RiskCheckResult = {
        passed:   false,
        reasons:  [`New entries blocked at drawdown ${this.state.drawdownPercent.toFixed(2)}%`],
        warnings: [],
      };
      eventBus.publish(EVENT_TYPES.RISK_CHECK_FAILED, { signalId: signal.id, result }, 'RiskManager');
      return result;
    }

    // ── Build context ────────────────────────────────────────────────────────
    const ctx: RiskCheckContext = {
      signal,
      parameters:   this.parameters,
      state:        this.state,
      account:      this.account,
      openPositions: this.openPositions,
      marketData,
    };

    // ── Run all checks ───────────────────────────────────────────────────────
    const reasons:  string[] = [];
    const warnings: string[] = [];
    let approvedSize:     string | undefined;
    let adjustedLeverage: number | undefined;

    for (const check of this.checks) {
      const outcome = check.evaluate(ctx);

      if (outcome.warning) {
        warnings.push(`[${check.name}] ${outcome.warning}`);
      }

      if (!outcome.passed) {
        reasons.push(`[${check.name}] ${outcome.reason ?? 'check failed'}`);
        continue; // keep running to surface all failures at once
      }

      // PositionSizeCheck is the sole size-producing check.
      // Any other check that sets adjustedSize is treated as an override cap.
      if (outcome.adjustedSize !== undefined) {
        const sz = parseFloat(outcome.adjustedSize);
        if (sz > 0) {
          approvedSize = approvedSize === undefined
            ? outcome.adjustedSize
            : Math.min(parseFloat(approvedSize), sz).toFixed(8);
        }
      }

      if (outcome.adjustedLeverage !== undefined) {
        adjustedLeverage = outcome.adjustedLeverage;
      }
    }

    // ── Drawdown size reduction ───────────────────────────────────────────────
    if (drawdownAction === 'REDUCE_SIZE' && approvedSize) {
      const reduction    = 1 - this.state.drawdownPercent / this.parameters.drawdownBlockEntryPercent;
      const scaleFactor  = Math.max(0.2, reduction);
      const reducedSize  = (parseFloat(approvedSize) * scaleFactor).toFixed(8);
      const reducedPct   = ((1 - scaleFactor) * 100).toFixed(0);
      warnings.push(
        `[DrawdownMonitor] Size reduced by ${reducedPct}% due to drawdown ` +
        `${this.state.drawdownPercent.toFixed(2)}%`,
      );
      approvedSize = reducedSize;
    }

    // ── Minimum notional re-check after all reductions ────────────────────────
    if (approvedSize) {
      const notional = parseFloat(approvedSize) * parseFloat(signal.entryPrice);
      if (notional < 10) {
        reasons.push(
          `[RiskManager] Final approved notional $${notional.toFixed(2)} is below minimum $10 after all adjustments`,
        );
        approvedSize = undefined;
      }
    }

    const passed = reasons.length === 0 && !!approvedSize;

    // ── Informational notional ────────────────────────────────────────────────
    const approvedNotional = approvedSize
      ? (parseFloat(approvedSize) * parseFloat(signal.entryPrice)).toFixed(2)
      : undefined;

    const result: RiskCheckResult = {
      passed,
      reasons,
      approvedSize,
      approvedNotional,
      adjustedLeverage,
      warnings,
    };

    if (passed) {
      // Increment daily trade counter
      this.state.dailyTradesCount++;

      // Track for duplicate-signal detection
      this.recentSignals.push({
        symbol:    signal.symbol,
        direction: signal.direction,
        timestamp: Date.now(),
      });
      if (this.recentSignals.length > 200) this.recentSignals.shift();

      eventBus.publish(
        EVENT_TYPES.RISK_CHECK_PASSED,
        { signalId: signal.id, result },
        'RiskManager',
      );
      logger.info(`Risk PASSED: ${signal.symbol} ${signal.direction}`, {
        approvedSize,
        approvedNotional,
        adjustedLeverage,
        warnings: warnings.length,
      });
    } else {
      eventBus.publish(
        EVENT_TYPES.RISK_CHECK_FAILED,
        { signalId: signal.id, result },
        'RiskManager',
      );
      logger.warn(`Risk FAILED: ${signal.symbol} ${signal.direction}`, {
        reasons,
      });
    }

    return result;
  }

  // ─── State mutation ──────────────────────────────────────────────────────────

  updateAccount(account: Account): void {
    this.account = account;
    const equity = parseFloat(account.totalMarginBalance);

    this.state.currentEquity = account.totalMarginBalance;
    if (equity > parseFloat(this.state.peakEquity)) {
      this.state.peakEquity = account.totalMarginBalance;
    }

    this.state.drawdownPercent = this.drawdownMonitor.computeDrawdown(
      this.state.currentEquity,
      this.state.peakEquity,
    );
    this.state.lastUpdated = Date.now();

    // Day-rollover resets daily accumulators
    const todayStart = dayStartMs(Date.now());
    if (todayStart > this.currentDayStart) {
      this.currentDayStart        = todayStart;
      this.state.dailyRealizedPnl = '0';
      this.state.dailyTradesCount = 0;
      logger.info('New trading day — daily counters reset');
    }

    eventBus.publish(EVENT_TYPES.ACCOUNT_UPDATED, account, 'RiskManager');
  }

  updatePositions(positions: Position[]): void {
    this.openPositions          = positions.filter(p => p.status === 'OPEN');
    this.state.openPositionsCount = this.openPositions.length;
    this.state.totalExposureUsdt  = this.openPositions
      .reduce(
        (sum, p) => sum.plus(new Decimal(p.size).mul(new Decimal(p.markPrice))),
        new Decimal(0),
      )
      .toFixed(2);
  }

  /**
   * Record a closed trade's PnL.
   *
   * Updates daily PnL, consecutive-loss counter, and the cooldown deadline.
   * If `consecutiveLossLimit` is reached the system is halted permanently
   * (requires `resume()`).
   */
  recordTradePnl(realizedPnl: number): void {
    const current           = parseFloat(this.state.dailyRealizedPnl);
    this.state.dailyRealizedPnl = (current + realizedPnl).toFixed(8);

    if (realizedPnl < 0) {
      this.state.consecutiveLosses++;

      // ── Soft cooldown ──────────────────────────────────────────────────────
      const cooldownTrigger = this.parameters.consecutiveLossCooldownCount;
      if (
        cooldownTrigger > 0 &&
        this.state.consecutiveLosses >= cooldownTrigger &&
        this.state.cooldownUntil <= Date.now()   // don't extend a running cooldown
      ) {
        this.state.cooldownUntil = Date.now() + this.parameters.consecutiveLossCooldownMs;
        const mins = (this.parameters.consecutiveLossCooldownMs / 60_000).toFixed(0);
        logger.warn(
          `Cooldown activated: ${this.state.consecutiveLosses} consecutive losses. ` +
          `Pausing for ${mins} min.`,
        );
        eventBus.publish(
          EVENT_TYPES.RISK_WARNING,
          {
            metric:           'consecutive_loss_cooldown',
            currentValue:     this.state.consecutiveLosses,
            warningThreshold: cooldownTrigger,
          },
          'RiskManager',
        );
      }

      // ── Hard circuit-breaker halt ──────────────────────────────────────────
      if (this.state.consecutiveLosses >= this.parameters.consecutiveLossLimit) {
        this.halt(
          `Circuit breaker: ${this.state.consecutiveLosses} consecutive losses ` +
          `(limit: ${this.parameters.consecutiveLossLimit})`,
        );
      }
    } else {
      // Win resets consecutive loss counter and any pending cooldown
      this.state.consecutiveLosses = 0;
      this.state.cooldownUntil     = 0;
    }
  }

  halt(reason: string): void {
    if (this.state.isHalted) return; // idempotent
    this.state.isHalted   = true;
    this.state.haltReason = reason;
    this.state.haltedAt   = Date.now();
    logger.error(`SYSTEM HALTED: ${reason}`);
    eventBus.publish(EVENT_TYPES.SYSTEM_HALTED, { reason }, 'RiskManager');
  }

  resume(authorizedBy: string): void {
    this.state.isHalted          = false;
    this.state.haltReason        = undefined;
    this.state.consecutiveLosses = 0;
    this.state.cooldownUntil     = 0;
    logger.info(`System resumed by: ${authorizedBy}`);
    eventBus.publish(EVENT_TYPES.SYSTEM_RESUMED, { authorizedBy }, 'RiskManager');
  }

  updateParameters(updates: Partial<RiskParameters>): void {
    this.parameters = { ...this.parameters, ...updates };
    logger.info('Risk parameters updated', { updates });
    eventBus.publish(EVENT_TYPES.RISK_PARAMETERS_UPDATED, updates, 'RiskManager');
  }

  // ─── Queries ─────────────────────────────────────────────────────────────────

  getMetrics(): RiskMetrics {
    return {
      current:       { ...this.state },
      parameters:    { ...this.parameters },
      recentSignals: this.recentSignals.slice(-20) as RiskMetrics['recentSignals'],
    };
  }

  getParameters(): Readonly<RiskParameters> {
    return this.parameters;
  }

  isHalted(): boolean {
    return this.state.isHalted;
  }

  isInCooldown(): boolean {
    return this.state.cooldownUntil > Date.now();
  }

  /** Seconds remaining in the current cooldown period, or 0. */
  getCooldownRemainingSeconds(): number {
    const remaining = this.state.cooldownUntil - Date.now();
    return remaining > 0 ? Math.ceil(remaining / 1_000) : 0;
  }

  // ─── Private ─────────────────────────────────────────────────────────────────

  private registerEventListeners(): void {
    eventBus.subscribe(
      EVENT_TYPES.EMERGENCY_HALT,
      (event) => {
        const p = event.payload as { reason: string };
        this.halt(p.reason);
      },
      'RiskManager',
    );
  }

  private emptyAccount(): Account {
    return {
      totalWalletBalance:           '0',
      totalUnrealizedProfit:        '0',
      totalMarginBalance:           '0',
      totalInitialMargin:           '0',
      totalMaintMargin:             '0',
      totalPositionInitialMargin:   '0',
      totalOpenOrderInitialMargin:  '0',
      totalCrossWalletBalance:      '0',
      totalCrossUnPnl:              '0',
      availableBalance:             '0',
      maxWithdrawAmount:            '0',
      marginRatio:                  '0',
      assets:                       [],
      canTrade:                     true,
      canDeposit:                   true,
      canWithdraw:                  true,
      updateTime:                   Date.now(),
    };
  }
}
