import Decimal from 'decimal.js';
import { v4 as uuidv4 } from 'uuid';
import { BinanceApiClient }        from '../exchange/BinanceApiClient.js';
import { eventBus }                from '../events/EventBus.js';
import { EVENT_TYPES }             from '../events/event.constants.js';
import { createLogger }            from '../utils/logger.js';
import { Signal }                  from '../core/types/signal.types.js';
import { Fill, OrderRequest, PositionSide } from '../core/types/order.types.js';
import { RiskCheckResult }         from '../core/types/risk.types.js';
import { BinanceApiError, ExecutionError } from '../core/errors/index.js';
import { FATAL_ERROR_CODES }       from '../exchange/binance.constants.js';
import { PaperBroker }             from '../paper/PaperBroker.js';

const logger = createLogger('ExecutionEngine');

// ─── Constants ────────────────────────────────────────────────────────────────

/** Max ms to wait for an entry order to fill before timing out. */
const ENTRY_TIMEOUT_MS  = 30_000;
/** Max retry attempts for SL/TP order placement. */
const MAX_SL_RETRIES    = 4;
const MAX_TP_RETRIES    = 3;
/** Base delay for exponential retry backoff. */
const RETRY_BASE_MS     = 500;
const RETRY_MAX_MS      = 8_000;
/**
 * Fraction of target qty that counts as "fully filled".
 * Avoids hanging on tiny dust remainders (e.g. 99.9% filled → considered done).
 */
const FILL_THRESHOLD    = 0.99;

// ─── Managed position ─────────────────────────────────────────────────────────

export type PositionStatus =
  | 'ENTERING'      // Entry order live — awaiting fill
  | 'PLACING_STOPS' // Entry fill complete — SL/TP being placed
  | 'OPEN'          // Fully established with SL (and optionally TP) in place
  | 'CLOSING'       // Close order submitted
  | 'CLOSED'        // All orders complete — terminal state
  | 'FAILED'        // Unrecoverable error — requires manual intervention
  ;

interface ManagedPosition {
  // ── Identity ──────────────────────────────────────────────────────────────
  id:                    string;
  signalId:              string;
  strategyId:            string;
  symbol:                string;
  direction:             'LONG' | 'SHORT';
  positionSide:          PositionSide;

  // ── Order IDs (our internal UUIDs = clientOrderId) ────────────────────────
  entryOrderId:          string;
  entryBinanceOrderId?:  number;   // filled in after REST response
  slOrderId?:            string;
  slBinanceOrderId?:     number;
  tpOrderId?:            string;
  tpBinanceOrderId?:     number;
  closeOrderId?:         string;

  // ── Status ────────────────────────────────────────────────────────────────
  status:                PositionStatus;

  // ── Quantities ────────────────────────────────────────────────────────────
  /** Risk-approved target quantity. */
  targetQty:             Decimal;
  /** Running cumulative fill quantity. */
  filledQty:             Decimal;

  // ── Prices (from signal) ─────────────────────────────────────────────────
  entryPrice:            string;   // intended limit price
  stopLoss:              string;   // SL trigger price
  takeProfit:            string;   // TP trigger price
  leverage:              number;

  // ── Actuals (updated as fills arrive) ────────────────────────────────────
  /** Running weighted-average fill price. */
  avgFillPrice:          string;
  totalFees:             Decimal;
  realizedPnl:           Decimal;

  // ── Timestamps ────────────────────────────────────────────────────────────
  submittedAt:           number;
  openedAt?:             number;
  closedAt?:             number;
  lastUpdateAt:          number;
}

// ─── ExecutionEngine ──────────────────────────────────────────────────────────

export class ExecutionEngine {
  /** clientOrderId → ManagedPosition  (covers entry, SL, TP, close orders). */
  private readonly byOrderId    = new Map<string, ManagedPosition>();
  /** positionId → ManagedPosition. */
  private readonly positions    = new Map<string, ManagedPosition>();
  /**
   * Prevents duplicate entry: 'symbol:LONG' / 'symbol:SHORT' → positionId.
   * Cleared on CLOSED or FAILED.
   */
  private readonly positionKeys = new Map<string, string>();
  /** Active timeout handles, keyed by clientOrderId. */
  private readonly timers       = new Map<string, ReturnType<typeof setTimeout>>();
  /** EventBus unsubscribers. */
  private readonly unsubs: Array<() => void> = [];

  constructor(
    private readonly apiClient:   BinanceApiClient,
    private readonly paperBroker: PaperBroker | undefined = undefined,
  ) {}

  private get isPaper(): boolean { return this.paperBroker !== undefined; }

  // ─── Public API ─────────────────────────────────────────────────────────────

  /**
   * Execute a strategy signal that has already been approved by the RiskManager.
   *
   * Flow:
   *   1. Guard: duplicate position / expiry / halt checks
   *   2. Register a ManagedPosition record
   *   3. Submit the limit entry order (or simulate in paper mode)
   *   4. Return — fills are handled asynchronously via EventBus
   */
  async executeSignal(signal: Signal, riskResult: RiskCheckResult): Promise<void> {
    if (!riskResult.passed || !riskResult.approvedSize) {
      throw new ExecutionError('Cannot execute: risk check not passed', { signalId: signal.id });
    }

    const dir = signal.direction;
    if (dir !== 'LONG' && dir !== 'SHORT') {
      // Close/reduce signals are handled separately
      logger.warn(`ExecutionEngine.executeSignal: ignoring close-direction signal ${dir}`);
      return;
    }

    // ── Duplicate guard ──────────────────────────────────────────────────────
    const posKey = `${signal.symbol}:${dir}`;
    const existingId = this.positionKeys.get(posKey);
    if (existingId) {
      const existing = this.positions.get(existingId);
      if (existing && existing.status !== 'CLOSED' && existing.status !== 'FAILED') {
        logger.warn(`Duplicate entry blocked: ${posKey} already has active position ${existingId}`);
        eventBus.publish(EVENT_TYPES.SIGNAL_REJECTED, {
          signal,
          reason: `Position already open: ${dir} on ${signal.symbol}`,
        }, 'ExecutionEngine');
        return;
      }
    }

    // ── Build position record ────────────────────────────────────────────────
    const entryOrderId = uuidv4();
    const pos: ManagedPosition = {
      id:           uuidv4(),
      signalId:     signal.id,
      strategyId:   signal.strategyId,
      symbol:       signal.symbol,
      direction:    dir,
      positionSide: dir === 'LONG' ? 'LONG' : 'SHORT',
      entryOrderId,
      status:       'ENTERING',
      targetQty:    new Decimal(riskResult.approvedSize),
      filledQty:    new Decimal(0),
      entryPrice:   signal.entryPrice,
      stopLoss:     signal.stopLoss,
      takeProfit:   signal.takeProfit,
      leverage:     riskResult.adjustedLeverage ?? signal.leverage,
      avgFillPrice: '0',
      totalFees:    new Decimal(0),
      realizedPnl:  new Decimal(0),
      submittedAt:  Date.now(),
      lastUpdateAt: Date.now(),
    };

    this.positions.set(pos.id, pos);
    this.positionKeys.set(posKey, pos.id);
    this.byOrderId.set(entryOrderId, pos);

    try {
      await this.submitEntryOrder(pos, signal, riskResult);
    } catch (err) {
      this.markFailed(pos, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  /**
   * Manually close an open position at market price.
   * Cancels any pending SL/TP orders first.
   */
  async closePosition(positionId: string, reason = 'MANUAL'): Promise<void> {
    const pos = this.positions.get(positionId);
    if (!pos) {
      logger.warn(`closePosition: unknown position ${positionId}`);
      return;
    }
    if (pos.status === 'CLOSED' || pos.status === 'FAILED') return;

    logger.info(`Closing position ${positionId} (${pos.symbol} ${pos.direction}): ${reason}`);
    pos.status       = 'CLOSING';
    pos.lastUpdateAt = Date.now();

    await this.cancelStopOrders(pos);

    if (pos.filledQty.lte(0)) {
      // Nothing filled yet — just cancel the entry and clean up
      await this.cancelSingleOrder(pos.symbol, pos.entryOrderId, reason);
      this.finalisePosition(pos, pos.entryPrice, '0');
      return;
    }

    if (this.isPaper) {
      this.simulateClose(pos, pos.avgFillPrice || pos.entryPrice, reason);
      return;
    }

    const closeOrderId = uuidv4();
    pos.closeOrderId  = closeOrderId;
    this.byOrderId.set(closeOrderId, pos);

    try {
      await this.withRetry(
        () => this.apiClient.closePosition(pos.symbol, pos.positionSide, pos.filledQty.toFixed(8)),
        `close(${pos.symbol})`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`closePosition failed for ${positionId}: ${msg}`);
      this.emitError('HIGH', `Failed to close ${pos.symbol} ${pos.direction} — manual action required`, pos.id);
      pos.status = 'FAILED';
    }
  }

  /** Cancel all orders, optionally filtered to a single symbol. */
  async cancelAllOrders(symbol?: string): Promise<void> {
    const affected = [...this.positions.values()].filter(
      p => (!symbol || p.symbol === symbol) &&
           p.status !== 'CLOSED' &&
           p.status !== 'FAILED',
    );

    for (const pos of affected) {
      await this.cancelStopOrders(pos);
      if (pos.status === 'ENTERING') {
        await this.cancelSingleOrder(pos.symbol, pos.entryOrderId, 'CANCEL_ALL');
        this.markFailed(pos, 'Cancelled via cancelAllOrders');
      }
    }

    if (!this.isPaper && symbol) {
      try {
        await this.apiClient.rest.cancelAllOrders(symbol);
      } catch (err) {
        logger.warn(`Exchange cancelAllOrders(${symbol}) error: ${(err as Error).message}`);
      }
    }
  }

  /** Wire up EventBus listeners. Must be called before any signals are processed. */
  startListening(): void {
    this.unsubs.push(
      // Full fills from Binance user-data stream
      eventBus.subscribe(
        EVENT_TYPES.ORDER_FILLED,
        (event) => void this.onFill(event.payload as Fill, false),
        'ExecutionEngine',
      ),
      // Partial fills
      eventBus.subscribe(
        EVENT_TYPES.ORDER_PARTIALLY_FILLED,
        (event) => void this.onFill(event.payload as Fill, true),
        'ExecutionEngine',
      ),
      // Emergency halt → cancel everything
      eventBus.subscribe(
        EVENT_TYPES.EMERGENCY_HALT,
        async () => {
          logger.warn('Emergency halt received — cancelling all orders');
          const symbols = new Set([...this.positions.values()].map(p => p.symbol));
          for (const sym of symbols) {
            await this.cancelAllOrders(sym);
          }
        },
        'ExecutionEngine',
      ),
    );

    // Paper mode: watch mark prices to auto-trigger SL/TP
    if (this.isPaper) {
      this.unsubs.push(
        eventBus.subscribe(
          EVENT_TYPES.MARK_PRICE_UPDATED,
          (event) => this.checkPaperStops(event.payload as { symbol: string; markPrice: string }),
          'ExecutionEngine:Paper',
        ),
      );
    }

    logger.info(`ExecutionEngine listening (mode: ${this.isPaper ? 'PAPER' : 'LIVE'})`);
  }

  stop(): void {
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
    for (const [id] of this.timers) this.clearTimer(id);
    logger.info('ExecutionEngine stopped');
  }

  // ─── Queries ─────────────────────────────────────────────────────────────────

  getPosition(positionId: string): Readonly<ManagedPosition> | undefined {
    return this.positions.get(positionId);
  }

  getOpenPositions(): ReadonlyArray<ManagedPosition> {
    return [...this.positions.values()].filter(
      p => p.status === 'ENTERING' || p.status === 'PLACING_STOPS' || p.status === 'OPEN',
    );
  }

  getPendingOrderCount(): number {
    return this.timers.size;
  }

  // ─── Entry order ─────────────────────────────────────────────────────────────

  private async submitEntryOrder(
    pos:        ManagedPosition,
    signal:     Signal,
    riskResult: RiskCheckResult,
  ): Promise<void> {
    const qty      = riskResult.approvedSize!;
    const leverage = riskResult.adjustedLeverage ?? signal.leverage;

    const req: OrderRequest = {
      id:               pos.entryOrderId,
      signalId:         signal.id,
      strategyId:       signal.strategyId,
      symbol:           signal.symbol,
      side:             pos.direction === 'LONG' ? 'BUY' : 'SELL',
      positionSide:     pos.positionSide,
      type:             'LIMIT',
      qty,
      price:            signal.entryPrice,
      timeInForce:      'GTC',
      reduceOnly:       false,
      postOnly:         false,
      workingType:      'MARK_PRICE',
      newClientOrderId: pos.entryOrderId,
      timestamp:        Date.now(),
    };

    eventBus.publish(EVENT_TYPES.ORDER_REQUESTED, {
      requestId:    req.id,
      signalId:     req.signalId,
      strategyId:   req.strategyId,
      symbol:       req.symbol,
      side:         req.side,
      positionSide: req.positionSide,
      type:         req.type as 'LIMIT' | 'MARKET' | 'STOP_MARKET' | 'TAKE_PROFIT_MARKET',
      qty:          req.qty,
      price:        req.price,
      stopPrice:    req.stopPrice,
      reduceOnly:   req.reduceOnly,
      postOnly:     req.postOnly,
      leverage,
      timestamp:    req.timestamp,
    }, 'ExecutionEngine');

    if (this.isPaper) {
      this.simulatePaperEntry(pos, req, signal);
      return;
    }

    // Set leverage (best-effort — may be already correct)
    try {
      await this.apiClient.rest.setLeverage(signal.symbol, leverage);
    } catch (err) {
      logger.warn(`Could not set leverage ${leverage}x on ${signal.symbol}: ${(err as Error).message}`);
    }

    let binanceOrderId: number | undefined;
    try {
      const submitted = await this.withRetry(
        () => this.apiClient.rest.submitOrder(req),
        `entry(${signal.symbol} ${pos.direction})`,
      );
      binanceOrderId           = submitted.binanceOrderId;
      pos.entryBinanceOrderId  = binanceOrderId;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      eventBus.publish(EVENT_TYPES.ORDER_REJECTED, {
        orderId: pos.entryOrderId,
        reason:  msg,
      }, 'ExecutionEngine');
      throw new ExecutionError(`Entry order rejected: ${msg}`, { signalId: signal.id });
    }

    logger.info(
      `Entry submitted: ${signal.symbol} ${pos.direction} ${qty}@${signal.entryPrice} ` +
      `(binanceId=${binanceOrderId})`,
      { positionId: pos.id },
    );

    // Timeout watchdog — fires if no fill arrives within ENTRY_TIMEOUT_MS
    this.setTimer(pos.entryOrderId, ENTRY_TIMEOUT_MS, () => {
      void this.handleEntryTimeout(pos);
    });
  }

  // ─── Fill handling ───────────────────────────────────────────────────────────

  private async onFill(fill: Fill, isPartial: boolean): Promise<void> {
    // Match fill → position via clientOrderId
    const pos = this.byOrderId.get(fill.clientOrderId);
    if (!pos) return; // not our order

    if (fill.clientOrderId === pos.entryOrderId) {
      await this.onEntryFill(pos, fill, isPartial);
    } else if (pos.slOrderId && fill.clientOrderId === pos.slOrderId) {
      await this.onStopFill(pos, fill, /* isTP */ false);
    } else if (pos.tpOrderId && fill.clientOrderId === pos.tpOrderId) {
      await this.onStopFill(pos, fill, /* isTP */ true);
    } else if (pos.closeOrderId && fill.clientOrderId === pos.closeOrderId) {
      await this.onStopFill(pos, fill, false);
    }
  }

  private async onEntryFill(pos: ManagedPosition, fill: Fill, isPartial: boolean): Promise<void> {
    // Accumulate a running weighted-average fill price
    const addedQty    = new Decimal(fill.filledQty);
    const addedPrice  = new Decimal(fill.avgPrice);
    const prevNotional = pos.filledQty.mul(new Decimal(pos.avgFillPrice || '0'));
    const newNotional  = addedQty.mul(addedPrice);
    pos.filledQty     = pos.filledQty.plus(addedQty);
    pos.avgFillPrice  = pos.filledQty.gt(0)
      ? prevNotional.plus(newNotional).div(pos.filledQty).toFixed(8)
      : addedPrice.toFixed(8);
    pos.totalFees     = pos.totalFees.plus(new Decimal(fill.fee));
    pos.lastUpdateAt  = Date.now();

    const pctFilled = pos.targetQty.gt(0)
      ? pos.filledQty.div(pos.targetQty).mul(100).toNumber()
      : 0;

    logger.info(
      `Entry fill (+${fill.filledQty}@${fill.avgPrice}) ` +
      `[${pctFilled.toFixed(1)}% of target] ${pos.symbol} ${pos.direction}`,
      { positionId: pos.id },
    );

    // Consider entry complete at >= FILL_THRESHOLD or on a terminal fill event
    const filledEnough = pos.filledQty.gte(pos.targetQty.mul(FILL_THRESHOLD));
    if (filledEnough || !isPartial) {
      this.clearTimer(pos.entryOrderId);
      pos.status   = 'PLACING_STOPS';
      pos.openedAt = Date.now();
      await this.placeProtectiveOrders(pos);
    }
  }

  private async onStopFill(pos: ManagedPosition, fill: Fill, isTP: boolean): Promise<void> {
    const label = isTP ? 'TP' : 'SL';
    logger.info(
      `${label} hit: ${pos.symbol} ${pos.direction} ` +
      `filled ${fill.filledQty}@${fill.avgPrice} pnl=${fill.realizedPnl}`,
      { positionId: pos.id },
    );

    pos.realizedPnl  = pos.realizedPnl.plus(new Decimal(fill.realizedPnl));
    pos.totalFees    = pos.totalFees.plus(new Decimal(fill.fee));
    pos.lastUpdateAt = Date.now();

    // Cancel the opposite protective order
    const oppositeId = isTP ? pos.slOrderId : pos.tpOrderId;
    if (oppositeId) {
      const oppBinanceId = isTP ? pos.slBinanceOrderId : pos.tpBinanceOrderId;
      if (!this.isPaper && oppBinanceId !== undefined) {
        try {
          await this.apiClient.rest.cancelOrder(pos.symbol, oppBinanceId);
        } catch (err) {
          logger.debug(`Cancel opposite ${label === 'TP' ? 'SL' : 'TP'} order: ${(err as Error).message}`);
        }
      }
    }

    this.finalisePosition(pos, fill.avgPrice, fill.realizedPnl);
  }

  // ─── Protective orders (SL + TP) ────────────────────────────────────────────

  /**
   * Place stop-loss and take-profit orders concurrently.
   *
   * SL is critical — if it fails we close at market to prevent an unprotected
   * position.  TP failure is tolerated (position stays open with SL only).
   */
  private async placeProtectiveOrders(pos: ManagedPosition): Promise<void> {
    const [slOutcome, tpOutcome] = await Promise.allSettled([
      this.placeStopLoss(pos),
      this.placeTakeProfit(pos),
    ]);

    if (slOutcome.status === 'rejected') {
      logger.error(
        `SL placement failed for ${pos.id} after ${MAX_SL_RETRIES} retries — emergency close`,
        { reason: slOutcome.reason },
      );
      this.emitError(
        'HIGH',
        `SL placement failed for ${pos.symbol} ${pos.direction} — triggering emergency close`,
        pos.id,
      );
      await this.emergencyClose(pos, 'SL_PLACEMENT_FAILED');
      return;
    }

    if (tpOutcome.status === 'rejected') {
      // Position is protected by SL — TP is optional
      logger.warn(
        `TP placement failed for ${pos.id} — position open with SL only`,
        { reason: tpOutcome.reason },
      );
    }

    pos.status       = 'OPEN';
    pos.lastUpdateAt = Date.now();

    logger.info(
      `Position OPEN: ${pos.symbol} ${pos.direction} ` +
      `qty=${pos.filledQty.toFixed(8)} avg=${pos.avgFillPrice} ` +
      `SL=${pos.stopLoss} TP=${pos.takeProfit}`,
      { positionId: pos.id },
    );

    eventBus.publish(EVENT_TYPES.POSITION_OPENED, this.buildPositionPayload(pos), 'ExecutionEngine');
  }

  private async placeStopLoss(pos: ManagedPosition): Promise<void> {
    const orderId  = uuidv4();
    pos.slOrderId  = orderId;
    this.byOrderId.set(orderId, pos);

    if (this.isPaper) return; // Paper: tracked but not submitted to exchange

    const req: OrderRequest = {
      id:               orderId,
      signalId:         pos.signalId,
      strategyId:       pos.strategyId,
      symbol:           pos.symbol,
      side:             pos.direction === 'LONG' ? 'SELL' : 'BUY',
      positionSide:     pos.positionSide,
      type:             'STOP_MARKET',
      qty:              pos.filledQty.toFixed(8),
      stopPrice:        pos.stopLoss,
      reduceOnly:       true,
      postOnly:         false,
      workingType:      'MARK_PRICE',
      priceProtect:     true,
      newClientOrderId: orderId,
      timestamp:        Date.now(),
    };

    const result = await this.withRetry(
      () => this.apiClient.rest.submitOrder(req),
      `SL(${pos.symbol} ${pos.direction})`,
      MAX_SL_RETRIES,
    );
    pos.slBinanceOrderId = result.binanceOrderId;

    logger.info(`SL placed: ${pos.symbol} @ ${pos.stopLoss} (binanceId=${pos.slBinanceOrderId})`, {
      positionId: pos.id,
    });
  }

  private async placeTakeProfit(pos: ManagedPosition): Promise<void> {
    const orderId  = uuidv4();
    pos.tpOrderId  = orderId;
    this.byOrderId.set(orderId, pos);

    if (this.isPaper) return;

    const req: OrderRequest = {
      id:               orderId,
      signalId:         pos.signalId,
      strategyId:       pos.strategyId,
      symbol:           pos.symbol,
      side:             pos.direction === 'LONG' ? 'SELL' : 'BUY',
      positionSide:     pos.positionSide,
      type:             'TAKE_PROFIT_MARKET',
      qty:              pos.filledQty.toFixed(8),
      stopPrice:        pos.takeProfit,
      reduceOnly:       true,
      postOnly:         false,
      workingType:      'MARK_PRICE',
      priceProtect:     true,
      newClientOrderId: orderId,
      timestamp:        Date.now(),
    };

    const result = await this.withRetry(
      () => this.apiClient.rest.submitOrder(req),
      `TP(${pos.symbol} ${pos.direction})`,
      MAX_TP_RETRIES,
    );
    pos.tpBinanceOrderId = result.binanceOrderId;

    logger.info(`TP placed: ${pos.symbol} @ ${pos.takeProfit} (binanceId=${pos.tpBinanceOrderId})`, {
      positionId: pos.id,
    });
  }

  // ─── Timeout handling ────────────────────────────────────────────────────────

  private async handleEntryTimeout(pos: ManagedPosition): Promise<void> {
    if (pos.status !== 'ENTERING') return; // already resolved

    const pctFilled = pos.targetQty.gt(0)
      ? pos.filledQty.div(pos.targetQty).mul(100).toFixed(1)
      : '0';

    logger.warn(
      `Entry order timeout: ${pos.symbol} ${pos.direction} ` +
      `(${pctFilled}% filled, ${ENTRY_TIMEOUT_MS / 1000}s elapsed)`,
      { positionId: pos.id },
    );

    eventBus.publish(EVENT_TYPES.ORDER_TIMEOUT, {
      orderId:   pos.entryOrderId,
      elapsedMs: ENTRY_TIMEOUT_MS,
    }, 'ExecutionEngine');

    // Attempt to cancel whatever's still open on the exchange
    if (!this.isPaper) {
      try {
        await this.apiClient.rest.cancelOrderByClientId(pos.symbol, pos.entryOrderId);
      } catch (err) {
        // May already be fully filled or already cancelled — not an error
        logger.debug(`Cancel-on-timeout for ${pos.entryOrderId}: ${(err as Error).message}`);
      }
    }

    if (pos.filledQty.gt(0)) {
      // Partial fill received — treat it as the full position and protect it
      logger.info(
        `Partial fill ${pos.filledQty.toFixed(8)} of ${pos.targetQty.toFixed(8)} ` +
        `kept after timeout — placing stops`,
        { positionId: pos.id },
      );
      pos.status   = 'PLACING_STOPS';
      pos.openedAt = Date.now();
      await this.placeProtectiveOrders(pos);
    } else {
      // Zero fill — nothing to protect, abandon cleanly
      this.markFailed(pos, `Entry order timed out with no fill`);
    }
  }

  // ─── Emergency close ─────────────────────────────────────────────────────────

  private async emergencyClose(pos: ManagedPosition, reason: string): Promise<void> {
    logger.error(
      `Emergency close: ${pos.symbol} ${pos.direction} (${reason})`,
      { positionId: pos.id },
    );

    pos.status       = 'CLOSING';
    pos.lastUpdateAt = Date.now();

    if (!this.isPaper && pos.filledQty.gt(0)) {
      try {
        await this.apiClient.closePosition(
          pos.symbol,
          pos.positionSide,
          pos.filledQty.toFixed(8),
        );
        // Actual fill will arrive via ORDER_FILLED event
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error(`Emergency close FAILED for ${pos.id}: ${msg}`);
        this.emitError('CRITICAL', `UNPROTECTED position: ${pos.symbol} ${pos.direction} — MANUAL ACTION REQUIRED`, pos.id);
        pos.status = 'FAILED';
        return;
      }
    }

    // Paper mode: simulate the close
    this.finalisePosition(pos, pos.avgFillPrice || pos.entryPrice, '0');
  }

  // ─── Paper mode simulation ───────────────────────────────────────────────────

  private simulatePaperEntry(pos: ManagedPosition, req: OrderRequest, signal: Signal): void {
    const result = this.paperBroker!.tryEntry({
      positionId:   pos.id,
      symbol:       req.symbol,
      side:         pos.direction,
      positionSide: req.positionSide,
      qty:          req.qty,
      entryPrice:   req.price ?? signal.entryPrice,
      leverage:     pos.leverage,
      orderId:      req.id,
      signalId:     req.signalId,
      strategyId:   req.strategyId,
    });

    if (!result) {
      // PaperBroker already published ORDER_REJECTED
      this.markFailed(pos, 'Insufficient paper margin');
      return;
    }

    const fill: Fill = {
      orderId:        req.id,
      binanceOrderId: Math.floor(Math.random() * 1e12),
      clientOrderId:  req.id,
      symbol:         req.symbol,
      side:           req.side,
      positionSide:   req.positionSide,
      filledQty:      result.filledQty,
      avgPrice:       result.fillPrice.toFixed(8),
      fee:            result.fee.toFixed(8),
      feeCurrency:    result.feeCurrency,
      realizedPnl:    '0',
      isMaker:        false,
      timestamp:      Date.now(),
    };

    logger.info(
      `[PAPER] Entry fill: ${req.symbol} ${req.side} ${req.qty}@${result.fillPrice.toFixed(4)} ` +
      `fee=${result.fee.toFixed(4)} margin=${result.margin.toFixed(4)} ` +
      `liq=${result.liquidationPrice.toFixed(4)}`,
      { positionId: pos.id },
    );

    // Publish fill — our own listener will process it through onFill → placeProtectiveOrders
    eventBus.publish(EVENT_TYPES.ORDER_FILLED, fill, 'ExecutionEngine:Paper');
  }

  /**
   * Paper-mode: check whether mark price has crossed any SL/TP or liquidation
   * levels for open positions on this symbol.
   * Called on every MARK_PRICE_UPDATED event.
   */
  private checkPaperStops(payload: { symbol: string; markPrice: string }): void {
    const { symbol, markPrice } = payload;
    const mark = parseFloat(markPrice);
    if (!mark || mark <= 0) return;

    // ── Liquidation check (highest priority) ────────────────────────────────
    if (this.paperBroker) {
      for (const { positionId, liqPrice } of this.paperBroker.getLiquidations(symbol, mark)) {
        const pos = this.positions.get(positionId);
        if (pos && pos.status === 'OPEN') {
          this.simulateClose(pos, liqPrice.toFixed(8), 'LIQUIDATION');
        }
      }
    }

    // ── SL / TP check ────────────────────────────────────────────────────────
    for (const pos of this.positions.values()) {
      if (pos.symbol !== symbol || pos.status !== 'OPEN') continue;

      const sl = parseFloat(pos.stopLoss);
      const tp = parseFloat(pos.takeProfit);

      if (pos.direction === 'LONG') {
        if (sl > 0 && mark <= sl) {
          logger.info(`[PAPER] SL triggered: ${symbol} mark=${mark} sl=${sl}`, { positionId: pos.id });
          this.simulateClose(pos, pos.stopLoss, 'SL');
          continue;
        }
        if (tp > 0 && mark >= tp) {
          logger.info(`[PAPER] TP triggered: ${symbol} mark=${mark} tp=${tp}`, { positionId: pos.id });
          this.simulateClose(pos, pos.takeProfit, 'TP');
        }
      }
      if (pos.direction === 'SHORT') {
        if (sl > 0 && mark >= sl) {
          logger.info(`[PAPER] SL triggered: ${symbol} mark=${mark} sl=${sl}`, { positionId: pos.id });
          this.simulateClose(pos, pos.stopLoss, 'SL');
          continue;
        }
        if (tp > 0 && mark <= tp) {
          logger.info(`[PAPER] TP triggered: ${symbol} mark=${mark} tp=${tp}`, { positionId: pos.id });
          this.simulateClose(pos, pos.takeProfit, 'TP');
        }
      }
    }
  }

  private simulateClose(pos: ManagedPosition, exitPriceStr: string, label: string): void {
    if (pos.status === 'CLOSED' || pos.status === 'FAILED') return;

    // Delegate financial accounting to PaperBroker (slippage, fee, wallet update)
    let pnlStr: string;
    let feeStr: string;
    let actualExitPrice: string;

    if (this.paperBroker) {
      const closeResult = this.paperBroker.onClose(
        pos.id,
        exitPriceStr,
        pos.direction,
        pos.filledQty,
      );
      pnlStr         = closeResult.grossPnl.toFixed(8);
      feeStr         = closeResult.fee.toFixed(8);
      actualExitPrice = closeResult.fillPrice.toFixed(8);

      logger.info(
        `[PAPER] ${label}: ${pos.symbol} ${pos.direction} ` +
        `exit=${closeResult.fillPrice.toFixed(4)} grossPnl=${closeResult.grossPnl.toFixed(4)} ` +
        `fee=${closeResult.fee.toFixed(4)} net=${closeResult.netPnl.toFixed(4)}`,
        { positionId: pos.id },
      );
    } else {
      // Fallback (shouldn't be reached but keeps the method safe)
      const exitPrice = parseFloat(exitPriceStr);
      const entry     = parseFloat(pos.avgFillPrice || pos.entryPrice);
      const qty       = pos.filledQty;
      const priceDiff = pos.direction === 'LONG' ? exitPrice - entry : entry - exitPrice;
      const pnl       = new Decimal(priceDiff).mul(qty);
      const fee       = qty.mul(new Decimal(exitPrice)).mul('0.0004');
      pnlStr          = pnl.toFixed(8);
      feeStr          = fee.toFixed(8);
      actualExitPrice = exitPriceStr;
    }

    this.finalisePosition(pos, actualExitPrice, pnlStr);

    // Emit a synthetic fill so PortfolioManager processes the close
    const fill: Fill = {
      orderId:        pos.closeOrderId ?? pos.id,
      binanceOrderId: Math.floor(Math.random() * 1e12),
      clientOrderId:  pos.closeOrderId ?? pos.id,
      symbol:         pos.symbol,
      side:           pos.direction === 'LONG' ? 'SELL' : 'BUY',
      positionSide:   pos.positionSide,
      filledQty:      pos.filledQty.toFixed(8),
      avgPrice:       actualExitPrice,
      fee:            feeStr,
      feeCurrency:    'USDT',
      realizedPnl:    pnlStr,
      isMaker:        false,
      timestamp:      Date.now(),
    };
    eventBus.publish(EVENT_TYPES.ORDER_FILLED, fill, 'ExecutionEngine:Paper');
  }

  // ─── Internal helpers ────────────────────────────────────────────────────────

  /**
   * Transition a position to CLOSED, emit POSITION_CLOSED and PNL_UPDATED.
   */
  private finalisePosition(pos: ManagedPosition, exitPrice: string, realizedPnlStr: string): void {
    if (pos.status === 'CLOSED' || pos.status === 'FAILED') return;

    pos.status       = 'CLOSED';
    pos.closedAt     = Date.now();
    pos.lastUpdateAt = Date.now();
    pos.realizedPnl  = new Decimal(realizedPnlStr);

    // Release the position-key slot so a new trade can enter the same side
    this.positionKeys.delete(`${pos.symbol}:${pos.direction}`);

    const holdMs = pos.closedAt - (pos.openedAt ?? pos.submittedAt);
    const netPnl = pos.realizedPnl.minus(pos.totalFees);

    logger.info(
      `Position CLOSED: ${pos.symbol} ${pos.direction} ` +
      `exit=${exitPrice} pnl=${realizedPnlStr} fees=${pos.totalFees.toFixed(4)} ` +
      `net=${netPnl.toFixed(4)} hold=${(holdMs / 1000).toFixed(0)}s`,
      { positionId: pos.id },
    );

    eventBus.publish(EVENT_TYPES.POSITION_CLOSED, {
      ...this.buildPositionPayload(pos),
      holdDurationMs: holdMs,
      exitPrice,
      realizedPnl:   realizedPnlStr,
      fees:          pos.totalFees.toFixed(8),
      netPnl:        netPnl.toFixed(8),
    }, 'ExecutionEngine');

    // PnL notification for RiskManager and portfolio components
    eventBus.publish(EVENT_TYPES.PNL_UPDATED, {
      positionId:      pos.id,
      symbol:          pos.symbol,
      strategyId:      pos.strategyId,
      realizedPnl:     realizedPnlStr,
      unrealizedPnl:   '0',
      dailyRealizedPnl: '0', // RiskManager updates this from its own state
      totalEquity:     '0',  // RiskManager fills from account snapshot
      drawdownPercent: 0,
      roe:             '0',
      timestamp:       Date.now(),
    }, 'ExecutionEngine');
  }

  private markFailed(pos: ManagedPosition, reason: string): void {
    pos.status       = 'FAILED';
    pos.lastUpdateAt = Date.now();
    this.positionKeys.delete(`${pos.symbol}:${pos.direction}`);
    logger.error(`Position FAILED: ${pos.id} (${pos.symbol} ${pos.direction}) — ${reason}`);
    this.emitError('HIGH', `Position failed: ${pos.symbol} ${pos.direction} — ${reason}`, pos.id);
  }

  private async cancelStopOrders(pos: ManagedPosition): Promise<void> {
    const pairs: Array<[string | undefined, number | undefined]> = [
      [pos.slOrderId, pos.slBinanceOrderId],
      [pos.tpOrderId, pos.tpBinanceOrderId],
    ];

    for (const [clientId, binanceId] of pairs) {
      if (!clientId) continue;
      if (!this.isPaper && binanceId !== undefined) {
        try {
          await this.apiClient.rest.cancelOrder(pos.symbol, binanceId);
        } catch (err) {
          logger.debug(`Cancel stop order ${clientId}: ${(err as Error).message}`);
        }
      }
      this.byOrderId.delete(clientId);
    }

    pos.slOrderId          = undefined;
    pos.slBinanceOrderId   = undefined;
    pos.tpOrderId          = undefined;
    pos.tpBinanceOrderId   = undefined;
  }

  private async cancelSingleOrder(
    symbol:   string,
    orderId:  string,
    reason:   string,
  ): Promise<void> {
    this.clearTimer(orderId);
    if (!this.isPaper) {
      try {
        await this.apiClient.rest.cancelOrderByClientId(symbol, orderId);
      } catch (err) {
        logger.debug(`cancelSingleOrder ${orderId}: ${(err as Error).message}`);
      }
    }
    eventBus.publish(EVENT_TYPES.ORDER_CANCELLED, { orderId, reason }, 'ExecutionEngine');
  }

  private buildPositionPayload(pos: ManagedPosition): import('../core/types/position.types.js').Position {
    const execStatus = pos.status;
    const posStatus: import('../core/types/position.types.js').PositionStatus =
      execStatus === 'CLOSED' ? 'CLOSED' : 'OPEN';

    // In paper mode, financial fields come from PaperBroker
    const fin = this.paperBroker?.getFinancials(pos.id);

    return {
      id:               pos.id,
      symbol:           pos.symbol,
      side:             pos.positionSide,
      status:           posStatus,
      size:             pos.filledQty.toFixed(8),
      entryPrice:       pos.avgFillPrice || pos.entryPrice,
      markPrice:        fin?.markPrice ?? (pos.avgFillPrice || pos.entryPrice),
      liquidationPrice: fin?.liquidationPrice ?? '0',
      leverage:         fin?.leverage ?? pos.leverage,
      margin:           fin?.margin ?? '0',
      unrealizedPnl:    fin?.unrealizedPnl ?? '0',
      realizedPnl:      pos.realizedPnl.toFixed(8),
      roe:              fin?.roe ?? '0',
      strategyId:       pos.strategyId,
      signalId:         pos.signalId,
      openedAt:         pos.openedAt ?? pos.submittedAt,
      closedAt:         pos.closedAt,
      updatedAt:        pos.lastUpdateAt,
    };
  }

  private emitError(severity: 'HIGH' | 'CRITICAL', message: string, positionId: string): void {
    eventBus.publish(EVENT_TYPES.ERROR_EVENT, {
      severity,
      code:      'EXECUTION_ERROR',
      message,
      component: 'ExecutionEngine',
      context:   { positionId },
    }, 'ExecutionEngine');
  }

  private setTimer(key: string, ms: number, cb: () => void): void {
    this.clearTimer(key);
    this.timers.set(key, setTimeout(cb, ms));
  }

  private clearTimer(key: string): void {
    const t = this.timers.get(key);
    if (t !== undefined) {
      clearTimeout(t);
      this.timers.delete(key);
    }
  }

  // ─── Retry wrapper ────────────────────────────────────────────────────────────

  /**
   * Retry an async operation with exponential back-off and ±10% jitter.
   *
   * Fatal Binance error codes are NOT retried — they indicate a permanent
   * rejection (e.g. invalid symbol, quantity below minimum, reduce-only
   * violation) and retrying would just waste time.
   */
  private async withRetry<T>(
    fn:          () => Promise<T>,
    label:       string,
    maxAttempts: number = 3,
  ): Promise<T> {
    let lastErr: Error = new Error('unknown');

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));

        if (err instanceof BinanceApiError && FATAL_ERROR_CODES.has(err.binanceCode)) {
          logger.error(
            `Fatal Binance error in ${label} (code ${err.binanceCode}) — not retrying`,
          );
          throw err;
        }

        if (attempt === maxAttempts) break;

        const base   = Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), RETRY_MAX_MS);
        const jitter = base * 0.1 * (Math.random() * 2 - 1);
        const wait   = Math.max(100, Math.floor(base + jitter));

        logger.warn(
          `${label} attempt ${attempt}/${maxAttempts} failed: ${lastErr.message} — ` +
          `retrying in ${wait}ms`,
        );
        await new Promise<void>(resolve => setTimeout(resolve, wait));
      }
    }

    throw new ExecutionError(
      `${label} failed after ${maxAttempts} attempt(s): ${lastErr.message}`,
      { label, attempts: maxAttempts },
    );
  }
}
