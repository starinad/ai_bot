import { v4 as uuidv4 } from 'uuid';
import { BinanceApiClient } from '../exchange/BinanceApiClient.js';
import { eventBus } from '../events/EventBus.js';
import { EVENT_TYPES } from '../events/event.constants.js';
import { createLogger } from '../utils/logger.js';
import { dayStartMs } from '../utils/time.js';
import { Position } from '../core/types/position.types.js';
import {
  Account, TradeRecord, PerformanceMetrics, FundingPayment, PortfolioSnapshot,
} from '../core/types/account.types.js';
import { Fill, Order } from '../core/types/order.types.js';
import { MarkPrice } from '../core/types/market.types.js';
import { RiskManager } from '../risk/RiskManager.js';
import {
  OrderFilledEvent, MarkPriceUpdatedEvent, OrderSubmittedEvent,
  OrderExecutedEvent, OrderCancelledEvent, AccountUpdatedEvent,
} from '../events/event.types.js';

const logger = createLogger('PortfolioManager');

// Maximum entries kept in rolling history buffers
const MAX_TRADE_HISTORY    = 5_000;
const MAX_FUNDING_HISTORY  = 10_000;
const MAX_PENDING_ORDERS   = 1_000;
// Snapshot broadcast interval (ms)
const SNAPSHOT_INTERVAL_MS = 10_000;

export class PortfolioManager {
  // ─── Position state ───────────────────────────────────────────────────────
  /** positionId → Position (all positions ever opened, including closed). */
  private readonly positions      = new Map<string, Position>();
  /** "symbol:side" → Position (only OPEN positions). */
  private readonly symbolPositions = new Map<string, Position>();

  // ─── Account state ────────────────────────────────────────────────────────
  private account: Account | null = null;

  // ─── Trade / funding history ──────────────────────────────────────────────
  private readonly tradeHistory:   TradeRecord[]   = [];
  private readonly fundingHistory: FundingPayment[] = [];

  // ─── Running accumulators ─────────────────────────────────────────────────
  /** Cumulative realized PnL (from position closes + funding). */
  private totalRealizedPnl  = 0;
  /** Today's realized PnL — resets at UTC midnight. */
  private dailyRealizedPnl  = 0;
  /** Cumulative net funding paid (negative = cost, positive = received). */
  private totalFundingPaid  = 0;
  private currentDayStart:  number;

  // ─── Correlation helpers ──────────────────────────────────────────────────
  /**
   * Maps clientOrderId → { strategyId, signalId }.
   * Populated on ORDER_SUBMITTED; used when a fill arrives so we can tag
   * the position with the originating strategy and signal.
   */
  private readonly pendingOrders = new Map<string, { strategyId: string; signalId: string }>();

  /**
   * Tracks the last-seen nextFundingTime per symbol so we can detect when
   * a funding period elapses without a separate API call.
   */
  private readonly fundingPeriods = new Map<string, number>();

  // ─── Lifecycle ────────────────────────────────────────────────────────────
  private readonly unsubscribers:     Array<() => void> = [];
  private reconciliationTimer?:       ReturnType<typeof setInterval>;
  private snapshotTimer?:             ReturnType<typeof setInterval>;

  constructor(
    private readonly apiClient:    BinanceApiClient,
    private readonly riskManager:  RiskManager,
    private readonly isPaperMode:  boolean = false,
  ) {
    this.currentDayStart = dayStartMs(Date.now());
  }

  async initialize(): Promise<void> {
    logger.info('Initializing PortfolioManager', { paper: this.isPaperMode });
    if (!this.isPaperMode) {
      await this.reconcile();
    } else {
      logger.info('Paper mode: skipping live account reconciliation');
    }
    logger.info('PortfolioManager initialized', {
      positions: this.positions.size,
      equity:    this.account?.totalMarginBalance ?? 'unknown',
    });
  }

  startListening(): void {
    // ── Strategy / signal correlation ──────────────────────────────────────
    const unsubSubmitted = eventBus.subscribe<OrderSubmittedEvent>(
      EVENT_TYPES.ORDER_SUBMITTED,
      (event) => this.handleOrderSubmitted(event.payload),
      'PortfolioManager',
    );

    // ── Fill processing ────────────────────────────────────────────────────
    const unsubFill = eventBus.subscribe<OrderFilledEvent>(
      EVENT_TYPES.ORDER_FILLED,
      (event) => this.handleFill(event.payload),
      'PortfolioManager',
    );

    // ── Real-time mark-price updates ───────────────────────────────────────
    const unsubMarkPrice = eventBus.subscribe<MarkPriceUpdatedEvent>(
      EVENT_TYPES.MARK_PRICE_UPDATED,
      (event) => this.handleMarkPrice(event.payload),
      'PortfolioManager',
    );

    // ── Real-time account updates ──────────────────────────────────────────
    // Accept updates from the live user-data stream (BinanceApiClient) and
    // from the paper trading engine (PaperBroker).  Ignore our own publishes.
    const unsubAccount = eventBus.subscribe<AccountUpdatedEvent>(
      EVENT_TYPES.ACCOUNT_UPDATED,
      (event) => {
        const accepted = event.source === 'BinanceApiClient' ||
                         event.source === 'PaperBroker';
        if (accepted) {
          this.account = event.payload;
          this.riskManager.updateAccount(event.payload);
        }
      },
      'PortfolioManager',
    );

    // ── Cleanup correlation map on terminal order events ───────────────────
    const unsubExecuted = eventBus.subscribe<OrderExecutedEvent>(
      EVENT_TYPES.ORDER_EXECUTED,
      (event) => { this.pendingOrders.delete(event.payload.clientOrderId); },
      'PortfolioManager',
    );

    const unsubCancelled = eventBus.subscribe<OrderCancelledEvent>(
      EVENT_TYPES.ORDER_CANCELLED,
      (event) => { this.pendingOrders.delete(event.payload.orderId); },
      'PortfolioManager',
    );

    this.unsubscribers.push(
      unsubSubmitted, unsubFill, unsubMarkPrice,
      unsubAccount, unsubExecuted, unsubCancelled,
    );

    // ── Periodic exchange reconciliation (60 s) ────────────────────────────
    // Skipped in paper mode — virtual positions never exist on the exchange.
    if (!this.isPaperMode) {
      this.reconciliationTimer = setInterval(async () => {
        try { await this.reconcile(); }
        catch (err) { logger.error('Reconciliation failed', { err }); }
      }, 60_000);
    }

    // ── Periodic portfolio snapshot broadcast (10 s) ───────────────────────
    this.snapshotTimer = setInterval(() => this.publishSnapshot(), SNAPSHOT_INTERVAL_MS);
  }

  stop(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    if (this.reconciliationTimer) clearInterval(this.reconciliationTimer);
    if (this.snapshotTimer)       clearInterval(this.snapshotTimer);
  }

  // ─── Order correlation ────────────────────────────────────────────────────

  private handleOrderSubmitted(order: Order): void {
    if (!order.signalId || !order.strategyId) return;
    this.pendingOrders.set(order.clientOrderId, {
      strategyId: order.strategyId,
      signalId:   order.signalId,
    });
    // Prevent unbounded growth if terminal events are missed
    if (this.pendingOrders.size > MAX_PENDING_ORDERS) {
      const firstKey = this.pendingOrders.keys().next().value;
      if (firstKey !== undefined) this.pendingOrders.delete(firstKey);
    }
  }

  // ─── Fill handling ────────────────────────────────────────────────────────

  private handleFill(fill: Fill): void {
    this.checkDayRollover();

    const posKey    = `${fill.symbol}:${fill.positionSide}`;
    const existing  = this.symbolPositions.get(posKey);
    const isLong    = fill.positionSide !== 'SHORT';
    const isOpening = isLong ? fill.side === 'BUY' : fill.side === 'SELL';
    const isClosing = isLong ? fill.side === 'SELL' : fill.side === 'BUY';

    if (isOpening) {
      if (!existing || existing.status !== 'OPEN') {
        this.openPosition(fill, posKey);
      } else {
        // Averaging into an existing position — update size and entry price
        this.addToPosition(existing, fill);
      }
    } else if (isClosing && existing) {
      this.closePosition(existing, fill);
    }

    this.riskManager.updatePositions(this.getOpenPositions());
  }

  private openPosition(fill: Fill, posKey: string): void {
    const correlation = this.pendingOrders.get(fill.clientOrderId);

    const position: Position = {
      id:               uuidv4(),
      symbol:           fill.symbol,
      side:             fill.positionSide,
      status:           'OPEN',
      size:             fill.filledQty,
      entryPrice:       fill.avgPrice,
      markPrice:        fill.avgPrice,
      liquidationPrice: '0',  // updated by reconciliation
      leverage:         1,    // updated by reconciliation
      margin:           '0',  // updated by reconciliation
      unrealizedPnl:    '0',
      realizedPnl:      '0',
      roe:              '0',
      strategyId:       correlation?.strategyId ?? '',
      signalId:         correlation?.signalId   ?? '',
      openedAt:         fill.timestamp,
      updatedAt:        fill.timestamp,
    };

    this.positions.set(position.id, position);
    this.symbolPositions.set(posKey, position);

    logger.info(
      `Position opened: ${fill.symbol} ${fill.positionSide} ` +
      `${fill.filledQty}@${fill.avgPrice}`,
      { strategyId: position.strategyId, signalId: position.signalId },
    );

    eventBus.publish(EVENT_TYPES.POSITION_OPENED, position, 'PortfolioManager');
  }

  /**
   * Merge a new fill into an already-open position using weighted-average entry.
   */
  private addToPosition(position: Position, fill: Fill): void {
    const prevQty   = parseFloat(position.size);
    const prevEntry = parseFloat(position.entryPrice);
    const addQty    = parseFloat(fill.filledQty);
    const addPrice  = parseFloat(fill.avgPrice);
    const newQty    = prevQty + addQty;
    const newEntry  = (prevQty * prevEntry + addQty * addPrice) / newQty;

    position.size       = newQty.toFixed(8);
    position.entryPrice = newEntry.toFixed(8);
    position.updatedAt  = fill.timestamp;

    eventBus.publish(EVENT_TYPES.POSITION_UPDATED, position, 'PortfolioManager');
  }

  private closePosition(position: Position, fill: Fill): void {
    const qty    = parseFloat(fill.filledQty);
    const fees   = parseFloat(fill.fee);

    // Prefer the exchange-reported PnL (non-zero on closing fills).
    // Fall back to local calculation if the exchange value is absent.
    const exchangePnl = parseFloat(fill.realizedPnl);
    let pnl: number;
    if (exchangePnl !== 0) {
      pnl = exchangePnl;
    } else {
      const entryP = parseFloat(position.entryPrice);
      const exitP  = parseFloat(fill.avgPrice);
      pnl = position.side === 'LONG'
        ? (exitP - entryP) * qty
        : (entryP - exitP) * qty;
    }

    const netPnl = pnl - fees;

    // ── Build trade record ────────────────────────────────────────────────
    const trade: TradeRecord = {
      id:              uuidv4(),
      positionId:      position.id,
      orderId:         fill.orderId,
      symbol:          fill.symbol,
      strategyId:      position.strategyId,
      signalId:        position.signalId,
      side:            fill.side,
      qty:             fill.filledQty,
      entryPrice:      position.entryPrice,
      exitPrice:       fill.avgPrice,
      realizedPnl:     pnl.toFixed(8),
      fees:            fees.toFixed(8),
      netPnl:          netPnl.toFixed(8),
      holdDurationMs:  fill.timestamp - position.openedAt,
      openedAt:        position.openedAt,
      closedAt:        fill.timestamp,
    };

    this.tradeHistory.push(trade);
    if (this.tradeHistory.length > MAX_TRADE_HISTORY) this.tradeHistory.shift();

    // ── Update accumulators ────────────────────────────────────────────────
    this.totalRealizedPnl += netPnl;
    this.dailyRealizedPnl += netPnl;

    // ── Update position state ─────────────────────────────────────────────
    position.status       = 'CLOSED';
    position.realizedPnl  = netPnl.toFixed(8);
    position.unrealizedPnl = '0';
    position.closedAt     = fill.timestamp;
    position.updatedAt    = fill.timestamp;

    this.symbolPositions.delete(`${position.symbol}:${position.side}`);

    // Notify RiskManager so it can update consecutive-loss counter etc.
    this.riskManager.recordTradePnl(netPnl);

    logger.info(
      `Position closed: ${fill.symbol} ${position.side} ` +
      `PnL=$${netPnl.toFixed(2)} (hold ${(trade.holdDurationMs / 60_000).toFixed(1)} min)`,
      { strategyId: position.strategyId },
    );

    eventBus.publish(EVENT_TYPES.POSITION_CLOSED, {
      ...position,
      holdDurationMs: trade.holdDurationMs,
      exitPrice:      fill.avgPrice,
      fees:           fees.toFixed(8),
      netPnl:         netPnl.toFixed(8),
    }, 'PortfolioManager');

    eventBus.publish(EVENT_TYPES.TRADE_RECORDED, trade, 'PortfolioManager');
  }

  // ─── Mark price processing ────────────────────────────────────────────────

  private handleMarkPrice(mp: MarkPrice): void {
    this.checkDayRollover();
    this.detectFundingPayment(mp);
    this.updatePositionMarkPrice(mp.symbol, mp.markPrice);
  }

  private updatePositionMarkPrice(symbol: string, markPrice: string): void {
    for (const position of this.symbolPositions.values()) {
      if (position.symbol !== symbol) continue;

      const mark  = parseFloat(markPrice);
      const entry = parseFloat(position.entryPrice);
      const qty   = parseFloat(position.size);
      const margin = parseFloat(position.margin);

      const unrealizedPnl = position.side === 'LONG'
        ? (mark - entry) * qty
        : (entry - mark) * qty;

      const roe = margin > 0
        ? ((unrealizedPnl / margin) * 100).toFixed(4)
        : '0';

      position.markPrice     = markPrice;
      position.unrealizedPnl = unrealizedPnl.toFixed(8);
      position.roe           = roe;
      position.updatedAt     = Date.now();

      const equity = this.account?.totalMarginBalance ?? '0';
      const riskMetrics = this.riskManager.getMetrics();

      eventBus.publish(EVENT_TYPES.POSITION_UPDATED, position, 'PortfolioManager');
      eventBus.publish(EVENT_TYPES.PNL_UPDATED, {
        symbol,
        positionId:       position.id,
        strategyId:       position.strategyId,
        unrealizedPnl:    position.unrealizedPnl,
        realizedPnl:      position.realizedPnl,
        dailyRealizedPnl: this.dailyRealizedPnl.toFixed(8),
        totalEquity:      equity,
        drawdownPercent:  riskMetrics.current.drawdownPercent,
        roe,
        timestamp:        Date.now(),
      }, 'PortfolioManager');
    }
  }

  // ─── Funding payment detection ────────────────────────────────────────────

  /**
   * Detects when a funding period elapses by watching `nextFundingTime` on the
   * mark-price stream. When the period rolls over, computes the payment for any
   * open position on that symbol and records it without an extra REST call.
   *
   * Sign convention (from the position-holder's perspective):
   *   LONG + positive rate → we pay shorts  → amount negative
   *   LONG + negative rate → we receive     → amount positive
   *   SHORT + positive rate → we receive    → amount positive
   *   SHORT + negative rate → we pay longs  → amount negative
   */
  private detectFundingPayment(mp: MarkPrice): void {
    const { symbol, lastFundingRate, nextFundingTime, markPrice } = mp;
    const prevNextFunding = this.fundingPeriods.get(symbol);

    if (
      prevNextFunding !== undefined &&
      prevNextFunding !== nextFundingTime &&
      prevNextFunding > 0
    ) {
      // A funding period has just elapsed — compute payment for open positions
      this.applyFundingPayment(symbol, lastFundingRate, markPrice);
    }

    this.fundingPeriods.set(symbol, nextFundingTime);
  }

  private applyFundingPayment(
    symbol:      string,
    fundingRate: string,
    markPrice:   string,
  ): void {
    const rate  = parseFloat(fundingRate);
    const mark  = parseFloat(markPrice);

    for (const position of this.symbolPositions.values()) {
      if (position.symbol !== symbol || position.status !== 'OPEN') continue;

      const size         = parseFloat(position.size);
      const notionalUsdt = size * mark;
      // LONG pays when rate > 0; SHORT receives when rate > 0
      const amount = notionalUsdt * rate * (position.side === 'LONG' ? -1 : 1);

      const payment: FundingPayment = {
        id:           uuidv4(),
        symbol,
        amount:       amount.toFixed(8),
        fundingRate,
        notionalUsdt: notionalUsdt.toFixed(2),
        positionSide: position.side as 'LONG' | 'SHORT',
        timestamp:    Date.now(),
      };

      this.fundingHistory.push(payment);
      if (this.fundingHistory.length > MAX_FUNDING_HISTORY) this.fundingHistory.shift();

      this.totalFundingPaid  += amount;
      this.totalRealizedPnl  += amount;
      this.dailyRealizedPnl  += amount;

      logger.debug(
        `Funding: ${symbol} ${position.side} $${amount.toFixed(4)} ` +
        `(rate=${fundingRate}, notional=$${notionalUsdt.toFixed(0)})`,
      );

      eventBus.publish(EVENT_TYPES.FUNDING_RATE_APPLIED, {
        symbol,
        fundingRate,
        positionSide:  position.side as 'LONG' | 'SHORT',
        markPrice,
        notionalUsdt:  notionalUsdt.toFixed(2),
        paymentAmount: amount.toFixed(8),
        timestamp:     Date.now(),
      }, 'PortfolioManager');
    }
  }

  // ─── Exchange reconciliation ──────────────────────────────────────────────

  async reconcile(): Promise<void> {
    try {
      const [account, positionRisks] = await Promise.all([
        this.apiClient.rest.getAccount(),
        this.apiClient.rest.getPositionRisk(),
      ]);

      this.account = account;
      this.riskManager.updateAccount(account);

      // Reconcile known open positions with exchange state
      const seen = new Set<string>();

      for (const pr of positionRisks) {
        if (parseFloat(pr.positionAmt) === 0) continue;
        const posKey  = `${pr.symbol}:${pr.positionSide}`;
        seen.add(posKey);
        const existing = this.symbolPositions.get(posKey);

        if (existing) {
          existing.liquidationPrice = pr.liquidationPrice;
          existing.leverage         = pr.leverage;
          existing.margin           = pr.isolatedMargin !== '0'
            ? pr.isolatedMargin
            : pr.initialMargin;
          existing.unrealizedPnl    = pr.unRealizedProfit;
          existing.markPrice        = pr.markPrice;
          existing.updatedAt        = Date.now();

          // Recompute ROE with refreshed margin and unrealized PnL
          const margin = parseFloat(existing.margin);
          if (margin > 0) {
            const upnl = parseFloat(existing.unrealizedPnl);
            existing.roe = ((upnl / margin) * 100).toFixed(4);
          }
        } else {
          // Position exists on exchange but not tracked internally
          // (e.g. opened before this process started, or manual trade)
          logger.warn(
            `Untracked position found on exchange: ${pr.symbol} ${pr.positionSide} ` +
            `qty=${pr.positionAmt}`,
          );
        }
      }

      // Detect positions we track as OPEN that the exchange no longer shows
      for (const [posKey, position] of this.symbolPositions.entries()) {
        if (!seen.has(posKey)) {
          logger.warn(
            `Tracked position not found on exchange — marking closed: ` +
            `${position.symbol} ${position.side}`,
          );
          position.status    = 'CLOSED';
          position.closedAt  = Date.now();
          position.updatedAt = Date.now();
          this.symbolPositions.delete(posKey);
          eventBus.publish(EVENT_TYPES.POSITION_CLOSED, {
            ...position,
            holdDurationMs: Date.now() - position.openedAt,
          }, 'PortfolioManager');
        }
      }

      this.riskManager.updatePositions(this.getOpenPositions());

      eventBus.publish(EVENT_TYPES.ACCOUNT_UPDATED, account, 'PortfolioManager');
      eventBus.publish(EVENT_TYPES.RECONCILIATION_COMPLETE, {
        discrepanciesFound: false,
        resolved: true,
      }, 'PortfolioManager');

      logger.debug('Reconciliation complete', {
        equity:    account.totalMarginBalance,
        available: account.availableBalance,
        usedMargin: account.totalInitialMargin,
        positions: this.symbolPositions.size,
      });
    } catch (err) {
      logger.error('Reconciliation error', { err });
      eventBus.publish(EVENT_TYPES.RECONCILIATION_ERROR, {
        description:   err instanceof Error ? err.message : String(err),
        discrepancies: [],
      }, 'PortfolioManager');
    }
  }

  // ─── Snapshot broadcast ───────────────────────────────────────────────────

  private publishSnapshot(): void {
    const snapshot = this.buildSnapshot();
    eventBus.publish(EVENT_TYPES.PORTFOLIO_SNAPSHOT, snapshot, 'PortfolioManager');
  }

  private buildSnapshot(): PortfolioSnapshot {
    const openPositions = this.getOpenPositions();

    const totalUnrealizedPnl = openPositions
      .reduce((sum, p) => sum + parseFloat(p.unrealizedPnl), 0)
      .toFixed(8);

    const totalExposureUsdt = openPositions
      .reduce((sum, p) => sum + parseFloat(p.size) * parseFloat(p.markPrice), 0)
      .toFixed(2);

    const metrics = this.getPerformanceMetrics();

    return {
      timestamp:           Date.now(),
      walletBalance:       this.account?.totalWalletBalance    ?? '0',
      availableMargin:     this.account?.availableBalance      ?? '0',
      usedMargin:          this.account?.totalInitialMargin    ?? '0',
      marginRatio:         this.account?.marginRatio           ?? '0',
      totalUnrealizedPnl,
      totalRealizedPnl:    this.totalRealizedPnl.toFixed(8),
      dailyRealizedPnl:    this.dailyRealizedPnl.toFixed(8),
      totalFundingPaid:    this.totalFundingPaid.toFixed(8),
      openPositions,
      openPositionsCount:  openPositions.length,
      totalExposureUsdt,
      totalTrades:         metrics.totalTrades,
      winRate:             metrics.winRate,
      profitFactor:        metrics.profitFactor,
    };
  }

  // ─── Day-rollover helper ──────────────────────────────────────────────────

  private checkDayRollover(): void {
    const todayStart = dayStartMs(Date.now());
    if (todayStart > this.currentDayStart) {
      this.currentDayStart  = todayStart;
      this.dailyRealizedPnl = 0;
      logger.info('New trading day — daily PnL counter reset');
    }
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  getAccount(): Account | null { return this.account; }

  getOpenPositions(): Position[] {
    return Array.from(this.symbolPositions.values()).filter(p => p.status === 'OPEN');
  }

  getPosition(positionId: string): Position | undefined {
    return this.positions.get(positionId);
  }

  getTradeHistory(limit = 100): TradeRecord[] {
    return this.tradeHistory.slice(-limit);
  }

  getFundingHistory(limit = 100): FundingPayment[] {
    return this.fundingHistory.slice(-limit);
  }

  /** Cumulative funding paid/received since process start (USDT). */
  getTotalFundingPaid(): number { return this.totalFundingPaid; }

  /** Cumulative realized PnL since process start (includes funding). */
  getTotalRealizedPnl(): number { return this.totalRealizedPnl; }

  /** Today's realized PnL (resets at UTC midnight). */
  getDailyRealizedPnl(): number { return this.dailyRealizedPnl; }

  /** Total unrealized PnL across all open positions. */
  getTotalUnrealizedPnl(): number {
    return this.getOpenPositions()
      .reduce((sum, p) => sum + parseFloat(p.unrealizedPnl), 0);
  }

  /** Current wallet balance (USDT). */
  getWalletBalance(): string {
    return this.account?.totalWalletBalance ?? '0';
  }

  /** Available margin (USDT). */
  getAvailableMargin(): string {
    return this.account?.availableBalance ?? '0';
  }

  /** Margin currently in use (initial margin for open positions + open orders). */
  getUsedMargin(): string {
    return this.account?.totalInitialMargin ?? '0';
  }

  getPerformanceMetrics(): PerformanceMetrics {
    const trades    = this.tradeHistory;
    const wins      = trades.filter(t => parseFloat(t.netPnl) > 0);
    const losses    = trades.filter(t => parseFloat(t.netPnl) <= 0);
    const totalPnl  = trades.reduce((sum, t) => sum + parseFloat(t.netPnl), 0);
    const totalFees = trades.reduce((sum, t) => sum + parseFloat(t.fees),   0);
    const avgWin    = wins.length
      ? wins.reduce((s, t) => s + parseFloat(t.netPnl), 0) / wins.length : 0;
    const avgLoss   = losses.length
      ? Math.abs(losses.reduce((s, t) => s + parseFloat(t.netPnl), 0) / losses.length) : 0;

    return {
      totalTrades:           trades.length,
      winningTrades:         wins.length,
      losingTrades:          losses.length,
      winRate:               trades.length ? wins.length / trades.length : 0,
      totalRealizedPnl:      totalPnl.toFixed(8),
      totalFees:             totalFees.toFixed(8),
      netPnl:                totalPnl.toFixed(8),
      profitFactor:          avgLoss > 0 ? avgWin / avgLoss : 0,
      averageWin:            avgWin.toFixed(8),
      averageLoss:           (-avgLoss).toFixed(8),
      largestWin:            wins.length
        ? Math.max(...wins.map(t => parseFloat(t.netPnl))).toFixed(8)  : '0',
      largestLoss:           losses.length
        ? Math.min(...losses.map(t => parseFloat(t.netPnl))).toFixed(8) : '0',
      averageHoldDurationMs: trades.length
        ? trades.reduce((s, t) => s + t.holdDurationMs, 0) / trades.length : 0,
      from: trades[0]?.openedAt            ?? Date.now(),
      to:   trades[trades.length - 1]?.closedAt ?? Date.now(),
    };
  }

  /** Full current snapshot (same payload as PORTFOLIO_SNAPSHOT event). */
  getSnapshot(): PortfolioSnapshot {
    return this.buildSnapshot();
  }
}
