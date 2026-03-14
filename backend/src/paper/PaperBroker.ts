/**
 * PaperBroker — financial simulation core for paper trading mode.
 *
 * Responsibilities (no real orders ever reach Binance):
 *  - Virtual USDT wallet: tracks balance, locked margin, available balance
 *  - Isolated margin per position: margin = notional / leverage
 *  - Liquidation price enforcement (LONG/SHORT formulas, same as BacktestEngine)
 *  - Real-time unrealized PnL from mark-price stream
 *  - Funding payment simulation every 8 h (detected via nextFundingTime change)
 *  - Slippage model: configurable one-way basis points applied at entry & exit
 *  - Publishes ACCOUNT_UPDATED (source='PaperBroker') so PortfolioManager and
 *    RiskManager always have an up-to-date picture of the virtual account
 */

import Decimal                from 'decimal.js';
import { v4 as uuidv4 }       from 'uuid';
import { eventBus }           from '../events/EventBus.js';
import { EVENT_TYPES }        from '../events/event.constants.js';
import { createLogger }       from '../utils/logger.js';
import {
  Account, Balance, FundingPayment,
} from '../core/types/account.types.js';
import { PositionSide }       from '../core/types/order.types.js';
import { MarkPriceUpdatedEvent } from '../events/event.types.js';

const logger = createLogger('PaperBroker');

// ─── Constants ────────────────────────────────────────────────────────────────

const MAINTENANCE_MARGIN_RATE = 0.004;   // 0.4% — Binance default for major pairs
const ACCOUNT_EMIT_INTERVAL   = 5_000;   // Emit ACCOUNT_UPDATED every 5 s

// ─── Config ───────────────────────────────────────────────────────────────────

export interface PaperBrokerConfig {
  /** Starting virtual USDT balance. */
  initialBalance:        number;
  /** Taker fee rate (e.g. 0.0004 = 0.04%). */
  takerFee?:             number;
  /** Maker fee rate (e.g. 0.0002 = 0.02%). */
  makerFee?:             number;
  /**
   * One-way slippage in basis points applied to entry and exit fills.
   * Default: 2 bps (0.02%).
   */
  slippageBps?:          number;
  /**
   * Maintenance margin rate override (default 0.004 = 0.4%).
   * Used for liquidation price calculation.
   */
  maintenanceMarginRate?: number;
}

// ─── Public API types ─────────────────────────────────────────────────────────

/** Parameters required to open a paper position. */
export interface PaperEntryParams {
  positionId:   string;
  symbol:       string;
  side:         'LONG' | 'SHORT';
  positionSide: PositionSide;
  qty:          string;
  entryPrice:   string;
  leverage:     number;
  /** clientOrderId used for the entry fill event. */
  orderId:      string;
  signalId:     string;
  strategyId:   string;
}

/** Returned by tryEntry on success. */
export interface PaperEntryResult {
  fillPrice:        number;
  filledQty:        string;
  fee:              number;
  feeCurrency:      string;
  margin:           number;
  liquidationPrice: number;
}

/** Returned by onClose. */
export interface PaperCloseResult {
  fillPrice: number;
  grossPnl:  number;
  fee:       number;
  netPnl:    number;
}

/** Financial details for a single paper position (for POSITION_ event payloads). */
export interface PaperPositionFinancials {
  margin:           string;
  liquidationPrice: string;
  unrealizedPnl:    string;
  roe:              string;
  leverage:         number;
  markPrice:        string;
}

// ─── Internal ─────────────────────────────────────────────────────────────────

interface PaperPosition {
  id:               string;    // = positionId from ExecutionEngine
  symbol:           string;
  side:             'LONG' | 'SHORT';
  qty:              Decimal;
  entryPrice:       Decimal;
  leverage:         number;
  /** Locked initial margin (notional / leverage). */
  margin:           Decimal;
  liquidationPrice: Decimal;
  entryFee:         Decimal;
  openedAt:         number;
  // Updated by MARK_PRICE_UPDATED
  markPrice:        Decimal;
  unrealizedPnl:    Decimal;
  /** Cumulative funding: negative = net cost to holder. */
  fundingPaid:      Decimal;
  // For funding period detection
  lastFundingTime:  number;
}

// ─── PaperBroker ─────────────────────────────────────────────────────────────

export class PaperBroker {
  private readonly takerFee: number;
  private readonly slipBps:  number;
  private readonly mmr:      number;

  /** Virtual USDT wallet — excludes unrealized PnL. */
  private walletBalance: Decimal;
  /** Sum of initial margins for all currently open positions. */
  private usedMargin:    Decimal = new Decimal(0);

  /** positionId → PaperPosition */
  private readonly paperPositions = new Map<string, PaperPosition>();

  /** symbol → latest nextFundingTime (ms) — for funding period detection. */
  private readonly fundingPeriods = new Map<string, number>();

  /** Cumulative funding paid across all closed + open positions. */
  private totalFundingPaid = new Decimal(0);

  private readonly unsubscribers: Array<() => void> = [];
  private accountEmitTimer?: ReturnType<typeof setInterval>;

  constructor(config: PaperBrokerConfig) {
    this.takerFee     = config.takerFee             ?? 0.0004;
    this.slipBps      = config.slippageBps          ?? 2;
    this.mmr          = config.maintenanceMarginRate ?? MAINTENANCE_MARGIN_RATE;
    this.walletBalance = new Decimal(config.initialBalance);

    logger.info(`PaperBroker created (balance=${config.initialBalance} USDT)`);
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  startListening(): void {
    this.unsubscribers.push(
      eventBus.subscribe<MarkPriceUpdatedEvent>(
        EVENT_TYPES.MARK_PRICE_UPDATED,
        (event) => this.onMarkPrice(event.payload),
        'PaperBroker',
      ),
    );

    // Periodic account state emit so PortfolioManager stays in sync
    this.accountEmitTimer = setInterval(() => this.emitAccount(), ACCOUNT_EMIT_INTERVAL);

    logger.info('PaperBroker listening');
  }

  stop(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    if (this.accountEmitTimer) clearInterval(this.accountEmitTimer);
    logger.info('PaperBroker stopped');
  }

  // ── Entry simulation ─────────────────────────────────────────────────────

  /**
   * Attempt to open a paper position.
   *
   * Checks available margin.  On success: registers the position, locks margin,
   * deducts the entry fee, and emits an ORDER_SUBMITTED + ORDER_FILLED fill
   * so the rest of the pipeline (ExecutionEngine → PortfolioManager) processes
   * the entry exactly as a live fill would.
   *
   * Returns the fill details on success, or null if margin is insufficient
   * (ORDER_REJECTED is published in that case).
   */
  tryEntry(params: PaperEntryParams): PaperEntryResult | null {
    const slip      = this.slipBps / 10_000;
    const basePrice = parseFloat(params.entryPrice);
    // BUY (LONG) entry: slip up; SELL (SHORT) entry: slip down
    const fillPrice = params.side === 'LONG'
      ? basePrice * (1 + slip)
      : basePrice * (1 - slip);

    const qty       = new Decimal(params.qty);
    const notional  = qty.mul(fillPrice);
    const margin    = notional.div(params.leverage);
    const fee       = notional.mul(this.takerFee);

    const available = this.walletBalance.minus(this.usedMargin);
    if (available.lt(margin)) {
      const reason = `Insufficient paper margin: need ${margin.toFixed(2)} USDT, ` +
                     `have ${available.toFixed(2)} USDT available`;
      logger.warn(`[PAPER] Entry rejected — ${reason}`, { positionId: params.positionId });

      eventBus.publish(EVENT_TYPES.ORDER_REJECTED, {
        orderId: params.orderId,
        reason,
      }, 'PaperBroker');

      return null;
    }

    // Compute liquidation price
    const liqFactor = params.side === 'LONG'
      ? 1 - (1 - this.mmr) / params.leverage
      : 1 + (1 - this.mmr) / params.leverage;
    const liquidationPrice = new Decimal(fillPrice).mul(liqFactor);

    // Lock margin and deduct entry fee from wallet
    this.usedMargin    = this.usedMargin.plus(margin);
    this.walletBalance = this.walletBalance.minus(fee);

    const pp: PaperPosition = {
      id:               params.positionId,
      symbol:           params.symbol,
      side:             params.side,
      qty,
      entryPrice:       new Decimal(fillPrice),
      leverage:         params.leverage,
      margin,
      liquidationPrice,
      entryFee:         fee,
      openedAt:         Date.now(),
      markPrice:        new Decimal(fillPrice),
      unrealizedPnl:    new Decimal(0),
      fundingPaid:      new Decimal(0),
      lastFundingTime:  0,
    };
    this.paperPositions.set(params.positionId, pp);

    logger.info(
      `[PAPER] Position opened: ${params.symbol} ${params.side} ` +
      `${params.qty}@${fillPrice.toFixed(4)} lev=${params.leverage}x ` +
      `margin=${margin.toFixed(2)} liq=${liquidationPrice.toFixed(4)}`,
      { positionId: params.positionId },
    );

    // Emit a synthetic ORDER_SUBMITTED so PortfolioManager can correlate the fill
    eventBus.publish(EVENT_TYPES.ORDER_SUBMITTED, {
      id:             params.orderId,
      clientOrderId:  params.orderId,
      binanceOrderId: Math.floor(Math.random() * 1e12),
      signalId:       params.signalId,
      strategyId:     params.strategyId,
      symbol:         params.symbol,
      side:           params.side === 'LONG' ? 'BUY' as const : 'SELL' as const,
      positionSide:   params.positionSide,
      type:           'LIMIT' as const,
      status:         'FILLED' as const,
      origQty:        params.qty,
      executedQty:    params.qty,
      avgPrice:       fillPrice.toFixed(8),
      price:          params.entryPrice,
      stopPrice:      '0',
      timeInForce:    'GTC' as const,
      reduceOnly:     false,
      workingType:    'MARK_PRICE' as const,
      createdAt:      Date.now(),
      updatedAt:      Date.now(),
    }, 'PaperBroker');

    this.emitAccount();

    return {
      fillPrice,
      filledQty:        params.qty,
      fee:              fee.toNumber(),
      feeCurrency:      'USDT',
      margin:           margin.toNumber(),
      liquidationPrice: liquidationPrice.toNumber(),
    };
  }

  // ── Close simulation ─────────────────────────────────────────────────────

  /**
   * Compute PnL for a position close and update the virtual wallet.
   * Does NOT emit ORDER_FILLED — ExecutionEngine does that after calling this.
   */
  onClose(
    positionId: string,
    exitPriceStr: string,
    direction:    'LONG' | 'SHORT',
    qty:          Decimal,
  ): PaperCloseResult {
    const pp = this.paperPositions.get(positionId);
    if (!pp) {
      logger.warn(
        `[PAPER] onClose called for unknown position ${positionId} — ` +
        `PnL will be estimated from exit price only (margin not released)`,
      );
    }
    const slip     = this.slipBps / 10_000;
    const rawExit  = parseFloat(exitPriceStr);
    // Adverse slippage on exit: LONG exit is lower, SHORT exit is higher
    const fillExit = direction === 'LONG'
      ? rawExit * (1 - slip)
      : rawExit * (1 + slip);

    const priceDiff = direction === 'LONG'
      ? fillExit - (pp?.entryPrice.toNumber() ?? rawExit)
      : (pp?.entryPrice.toNumber() ?? rawExit) - fillExit;
    const grossPnl = qty.mul(priceDiff);
    const exitFee  = qty.mul(fillExit).mul(this.takerFee);
    const netPnl   = grossPnl.minus(exitFee);

    if (pp) {
      // Release margin and update wallet balance (realized PnL, net of exit fee)
      this.usedMargin    = Decimal.max(0, this.usedMargin.minus(pp.margin));
      this.walletBalance = this.walletBalance
        .plus(grossPnl)
        .minus(exitFee)
        .plus(pp.fundingPaid);   // funding was already accrued to fundingPaid

      logger.info(
        `[PAPER] Position closed: ${pp.symbol} ${direction} ` +
        `exit=${fillExit.toFixed(4)} grossPnl=${grossPnl.toFixed(4)} ` +
        `fee=${exitFee.toFixed(4)} net=${netPnl.toFixed(4)} ` +
        `funding=${pp.fundingPaid.toFixed(4)}`,
        { positionId },
      );

      this.paperPositions.delete(positionId);
    }

    this.emitAccount();

    return {
      fillPrice: fillExit,
      grossPnl:  grossPnl.toNumber(),
      fee:       exitFee.toNumber(),
      netPnl:    netPnl.toNumber(),
    };
  }

  // ── Liquidation check ────────────────────────────────────────────────────

  /**
   * Return all open paper positions on `symbol` that the given mark price
   * has breached the liquidation threshold for.
   * Called by ExecutionEngine.checkPaperStops() on every MARK_PRICE_UPDATED.
   */
  getLiquidations(symbol: string, markPrice: number): Array<{ positionId: string; liqPrice: number }> {
    const result: Array<{ positionId: string; liqPrice: number }> = [];

    for (const pp of this.paperPositions.values()) {
      if (pp.symbol !== symbol) continue;
      const liq = pp.liquidationPrice.toNumber();
      const isLiquidated = pp.side === 'LONG'
        ? markPrice <= liq
        : markPrice >= liq;

      if (isLiquidated) {
        logger.warn(
          `[PAPER] LIQUIDATION: ${symbol} ${pp.side} mark=${markPrice} liq=${liq}`,
          { positionId: pp.id },
        );
        result.push({ positionId: pp.id, liqPrice: liq });
      }
    }
    return result;
  }

  // ── Position financials ──────────────────────────────────────────────────

  getFinancials(positionId: string): PaperPositionFinancials | null {
    const pp = this.paperPositions.get(positionId);
    if (!pp) return null;

    const roe = pp.margin.gt(0)
      ? pp.unrealizedPnl.div(pp.margin).mul(100).toFixed(4)
      : '0';

    return {
      margin:           pp.margin.toFixed(8),
      liquidationPrice: pp.liquidationPrice.toFixed(8),
      unrealizedPnl:    pp.unrealizedPnl.toFixed(8),
      roe,
      leverage:         pp.leverage,
      markPrice:        pp.markPrice.toFixed(8),
    };
  }

  // ── Virtual account ──────────────────────────────────────────────────────

  getVirtualAccount(): Account {
    return this.buildAccount();
  }

  /** Emit ACCOUNT_UPDATED so PortfolioManager and RiskManager stay in sync. */
  emitAccount(): void {
    const account = this.buildAccount();
    eventBus.publish(EVENT_TYPES.ACCOUNT_UPDATED, account, 'PaperBroker');
  }

  // ── Private: mark price processing ───────────────────────────────────────

  private onMarkPrice(mp: {
    symbol:           string;
    markPrice:        string;
    lastFundingRate?: string;
    fundingRate?:     string;
    nextFundingTime?: number;
  }): void {
    const { symbol } = mp;
    const mark   = parseFloat(mp.markPrice);
    if (!mark || mark <= 0) return;

    // Resolve funding rate from either field name
    const fundingRate = parseFloat(mp.lastFundingRate ?? mp.fundingRate ?? '0');

    for (const pp of this.paperPositions.values()) {
      if (pp.symbol !== symbol) continue;

      pp.markPrice = new Decimal(mark);

      const priceDiff    = pp.side === 'LONG'
        ? mark - pp.entryPrice.toNumber()
        : pp.entryPrice.toNumber() - mark;
      pp.unrealizedPnl   = pp.qty.mul(priceDiff);
    }

    // Funding period detection
    const nextFundingTime = mp.nextFundingTime ?? 0;
    if (nextFundingTime > 0) {
      const prev = this.fundingPeriods.get(symbol);
      if (prev !== undefined && prev !== nextFundingTime && prev > 0) {
        this.applyFunding(symbol, fundingRate, mark, nextFundingTime);
      }
      this.fundingPeriods.set(symbol, nextFundingTime);
    }
  }

  private applyFunding(
    symbol:          string,
    fundingRate:     number,
    markPrice:       number,
    newFundingTime:  number,
  ): void {
    for (const pp of this.paperPositions.values()) {
      if (pp.symbol !== symbol) continue;
      if (pp.lastFundingTime === newFundingTime) continue;  // already applied

      const notional = pp.qty.mul(markPrice);
      // LONG pays when rate > 0 (negative to holder), SHORT receives
      const amount = notional.mul(fundingRate).mul(pp.side === 'LONG' ? -1 : 1);

      pp.fundingPaid      = pp.fundingPaid.plus(amount);
      pp.lastFundingTime  = newFundingTime;

      // Debit/credit immediately from wallet balance
      this.walletBalance      = this.walletBalance.plus(amount);
      this.totalFundingPaid   = this.totalFundingPaid.plus(amount);

      logger.debug(
        `[PAPER] Funding: ${symbol} ${pp.side} ${amount.toFixed(4)} USDT ` +
        `(rate=${fundingRate}, notional=${notional.toFixed(0)})`,
        { positionId: pp.id },
      );

      const payment: FundingPayment = {
        id:           uuidv4(),
        symbol,
        amount:       amount.toFixed(8),
        fundingRate:  fundingRate.toString(),
        notionalUsdt: notional.toFixed(2),
        positionSide: pp.side,
        timestamp:    Date.now(),
      };

      eventBus.publish(EVENT_TYPES.FUNDING_RATE_APPLIED, {
        symbol,
        fundingRate:   fundingRate.toString(),
        positionSide:  pp.side,
        markPrice:     markPrice.toFixed(8),
        notionalUsdt:  notional.toFixed(2),
        paymentAmount: amount.toFixed(8),
        timestamp:     Date.now(),
      }, 'PaperBroker');

      // Keep PortfolioManager's history updated
      eventBus.publish(EVENT_TYPES.ACCOUNT_UPDATED, this.buildAccount(), 'PaperBroker');

      void payment; // captured in log only; production would persist via PersistenceService
    }
  }

  // ── Private: account builder ─────────────────────────────────────────────

  private buildAccount(): Account {
    let totalUnrealizedPnl = new Decimal(0);
    let totalMaintMargin   = new Decimal(0);
    let totalInitialMargin = this.usedMargin;

    for (const pp of this.paperPositions.values()) {
      totalUnrealizedPnl = totalUnrealizedPnl.plus(pp.unrealizedPnl);
      // Maintenance margin = notional * mmr = margin * leverage * mmr
      totalMaintMargin = totalMaintMargin.plus(
        pp.margin.mul(pp.leverage).mul(this.mmr),
      );
    }

    const marginBalance   = this.walletBalance.plus(totalUnrealizedPnl);
    const availableBalance = Decimal.max(0, this.walletBalance.minus(this.usedMargin));
    const marginRatio     = marginBalance.gt(0)
      ? totalMaintMargin.div(marginBalance).toFixed(6)
      : '0';

    const usdtBalance: Balance = {
      asset:                     'USDT',
      walletBalance:             this.walletBalance.toFixed(8),
      unrealizedProfit:          totalUnrealizedPnl.toFixed(8),
      marginBalance:             marginBalance.toFixed(8),
      maintMargin:               totalMaintMargin.toFixed(8),
      initialMargin:             totalInitialMargin.toFixed(8),
      positionInitialMargin:     totalInitialMargin.toFixed(8),
      openOrderInitialMargin:    '0',
      crossWalletBalance:        this.walletBalance.toFixed(8),
      crossUnPnl:                '0',
      availableBalance:          availableBalance.toFixed(8),
      maxWithdrawAmount:         availableBalance.toFixed(8),
    };

    return {
      totalWalletBalance:             this.walletBalance.toFixed(8),
      totalUnrealizedProfit:          totalUnrealizedPnl.toFixed(8),
      totalMarginBalance:             marginBalance.toFixed(8),
      totalInitialMargin:             totalInitialMargin.toFixed(8),
      totalMaintMargin:               totalMaintMargin.toFixed(8),
      totalPositionInitialMargin:     totalInitialMargin.toFixed(8),
      totalOpenOrderInitialMargin:    '0',
      totalCrossWalletBalance:        this.walletBalance.toFixed(8),
      totalCrossUnPnl:                '0',
      availableBalance:               availableBalance.toFixed(8),
      maxWithdrawAmount:              availableBalance.toFixed(8),
      marginRatio,
      assets:                         [usdtBalance],
      canTrade:                       true,
      canDeposit:                     false,   // Paper account; no real deposits
      canWithdraw:                    false,
      updateTime:                     Date.now(),
    };
  }

  // ── State queries ────────────────────────────────────────────────────────

  get balance():          number { return this.walletBalance.toNumber(); }
  get availableBalance(): number {
    return Decimal.max(0, this.walletBalance.minus(this.usedMargin)).toNumber();
  }
  get openPositionCount(): number { return this.paperPositions.size; }

  /** Reset the virtual account — useful for sequential paper trading sessions. */
  reset(newBalance?: number): void {
    this.walletBalance  = new Decimal(newBalance ?? this.walletBalance.toNumber());
    this.usedMargin     = new Decimal(0);
    this.totalFundingPaid = new Decimal(0);
    this.paperPositions.clear();
    this.fundingPeriods.clear();
    logger.info(`[PAPER] Account reset (balance=${this.walletBalance.toFixed(2)} USDT)`);
    this.emitAccount();
  }
}
