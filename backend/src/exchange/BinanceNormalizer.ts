import {
  Candle, Tick, OrderBook, OrderBookLevel, MarkPrice, FundingRate,
  Account, Balance,
} from '../core/types/index.js';
import {
  Order, Fill, OrderStatus, OrderType, OrderSide,
  TimeInForce, PositionSide, WorkingType,
} from '../core/types/order.types.js';
import { PositionRisk } from '../core/types/position.types.js';
import { Interval } from '../core/types/market.types.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;

/** Raw income record from /fapi/v1/income */
export interface IncomeRecord {
  symbol:       string;
  incomeType:   string;   // REALIZED_PNL | FUNDING_FEE | COMMISSION | INSURANCE_CLEAR | …
  income:       string;
  asset:        string;
  info:         string;
  time:         number;
  tranId:       string;
  tradeId:      string;
}

export class BinanceNormalizer {

  // ─── Market Data ─────────────────────────────────────────────────────────

  static toCandle(raw: Raw, symbol: string, interval: Interval, isClosed: boolean): Candle {
    return {
      symbol,
      interval,
      openTime:    Number(raw[0]),
      closeTime:   Number(raw[6]),
      open:        String(raw[1]),
      high:        String(raw[2]),
      low:         String(raw[3]),
      close:       String(raw[4]),
      volume:      String(raw[5]),
      quoteVolume: String(raw[7]),
      trades:      Number(raw[8]),
      isClosed,
    };
  }

  static toCandleFromWsKline(raw: Raw): Candle {
    const k = raw.k;
    return {
      symbol:      k.s,
      interval:    k.i as Interval,
      openTime:    Number(k.t),
      closeTime:   Number(k.T),
      open:        k.o,
      high:        k.h,
      low:         k.l,
      close:       k.c,
      volume:      k.v,
      quoteVolume: k.q,
      trades:      Number(k.n),
      isClosed:    Boolean(k.x),
    };
  }

  static toTick(raw: Raw): Tick {
    return {
      symbol:    raw.s,
      price:     raw.p,
      qty:       raw.q,
      side:      raw.m ? 'SELL' : 'BUY',
      timestamp: Number(raw.T),
      tradeId:   Number(raw.a),
    };
  }

  static toOrderBook(raw: Raw, symbol: string): OrderBook {
    return {
      symbol,
      lastUpdateId: Number(raw.lastUpdateId ?? raw.u ?? 0),
      bids: (raw.bids as string[][]).map(([price, qty]): OrderBookLevel => ({ price, qty })),
      asks: (raw.asks as string[][]).map(([price, qty]): OrderBookLevel => ({ price, qty })),
      timestamp: Date.now(),
    };
  }

  /** Convert a WS diff-depth or partial-depth stream message to an OrderBook. */
  static toOrderBookFromWs(raw: Raw): OrderBook {
    return {
      symbol:       raw.s,
      lastUpdateId: Number(raw.u ?? raw.lastUpdateId ?? 0),
      bids: ((raw.b ?? raw.bids ?? []) as string[][]).map(
        ([price, qty]): OrderBookLevel => ({ price, qty }),
      ),
      asks: ((raw.a ?? raw.asks ?? []) as string[][]).map(
        ([price, qty]): OrderBookLevel => ({ price, qty }),
      ),
      timestamp: Number(raw.T ?? raw.E ?? Date.now()),
    };
  }

  /** From /fapi/v1/premiumIndex (single or array) or WS markPriceUpdate. */
  static toMarkPrice(raw: Raw): MarkPrice {
    return {
      symbol:               raw.s ?? raw.symbol,
      markPrice:            raw.p ?? raw.markPrice,
      indexPrice:           raw.i ?? raw.indexPrice,
      estimatedSettlePrice: raw.P ?? raw.estimatedSettlePrice ?? '0',
      lastFundingRate:      raw.r ?? raw.lastFundingRate ?? '0',
      nextFundingTime:      Number(raw.T ?? raw.nextFundingTime ?? 0),
      interestRate:         raw.R ?? raw.interestRate ?? '0',
      timestamp:            Number(raw.E ?? raw.time ?? Date.now()),
    };
  }

  /** From /fapi/v1/fundingRate endpoint. */
  static toFundingRate(raw: Raw): FundingRate {
    return {
      symbol:          raw.symbol,
      rate:            raw.fundingRate,
      nextFundingTime: Number(raw.fundingTime),
      timestamp:       Number(raw.fundingTime),
    };
  }

  // ─── Orders ──────────────────────────────────────────────────────────────

  static toOrder(raw: Raw): Partial<Order> {
    return {
      binanceOrderId:  Number(raw.orderId),
      clientOrderId:   String(raw.clientOrderId),
      symbol:          raw.symbol,
      side:            raw.side as OrderSide,
      positionSide:    (raw.positionSide ?? 'BOTH') as PositionSide,
      type:            raw.type as OrderType,
      status:          raw.status as OrderStatus,
      origQty:         raw.origQty,
      executedQty:     raw.executedQty,
      avgPrice:        raw.avgPrice ?? '0',
      price:           raw.price,
      stopPrice:       raw.stopPrice ?? '0',
      activationPrice: raw.activatePrice,
      callbackRate:    raw.priceRate,
      timeInForce:     raw.timeInForce as TimeInForce,
      reduceOnly:      Boolean(raw.reduceOnly),
      workingType:     (raw.workingType ?? 'CONTRACT_PRICE') as WorkingType,
      createdAt:       Number(raw.time),
      updatedAt:       Number(raw.updateTime),
    };
  }

  /** WS ORDER_TRADE_UPDATE order fill payload. */
  static toFillFromWsOrder(raw: Raw): Partial<Fill> {
    return {
      binanceOrderId: Number(raw.i),
      clientOrderId:  raw.c,
      symbol:         raw.s,
      side:           raw.S as OrderSide,
      positionSide:   raw.ps as PositionSide,
      filledQty:      raw.l,    // last filled quantity
      avgPrice:       raw.L,    // last filled price
      fee:            raw.n,
      feeCurrency:    raw.N ?? 'USDT',
      realizedPnl:    raw.rp ?? '0',
      isMaker:        Boolean(raw.m),
      timestamp:      Number(raw.T),
    };
  }

  /** Full order from WS ORDER_TRADE_UPDATE (all fields). */
  static toOrderFromWsUpdate(raw: Raw): Partial<Order> {
    return {
      binanceOrderId:  Number(raw.i),
      clientOrderId:   raw.c,
      symbol:          raw.s,
      side:            raw.S as OrderSide,
      positionSide:    raw.ps as PositionSide,
      type:            raw.o as OrderType,
      status:          raw.X as OrderStatus,
      origQty:         raw.q,
      executedQty:     raw.z,
      avgPrice:        raw.ap ?? '0',
      price:           raw.p,
      stopPrice:       raw.sp ?? '0',
      activationPrice: raw.AP,
      callbackRate:    raw.cr,
      timeInForce:     raw.f as TimeInForce,
      reduceOnly:      Boolean(raw.R),
      workingType:     (raw.wt ?? 'CONTRACT_PRICE') as WorkingType,
      createdAt:       Number(raw.T),
      updatedAt:       Number(raw.T),
    };
  }

  // ─── Position ─────────────────────────────────────────────────────────────

  static toPositionRisk(raw: Raw): PositionRisk {
    return {
      symbol:                     raw.symbol,
      positionSide:               (raw.positionSide ?? 'BOTH') as PositionSide,
      marginType:                 raw.marginType as 'isolated' | 'cross',
      isAutoAddMargin:            raw.isAutoAddMargin === 'true' || raw.isAutoAddMargin === true,
      leverage:                   Number(raw.leverage),
      maxNotionalValue:           raw.maxNotionalValue,
      positionAmt:                raw.positionAmt,
      entryPrice:                 raw.entryPrice,
      markPrice:                  raw.markPrice,
      unRealizedProfit:           raw.unRealizedProfit,
      liquidationPrice:           raw.liquidationPrice ?? '0',
      marginRatio:                raw.marginRatio ?? '0',
      maintMargin:                raw.maintMargin ?? '0',
      initialMargin:              raw.initialMargin ?? '0',
      positionInitialMargin:      raw.positionInitialMargin ?? '0',
      openOrderInitialMargin:     raw.openOrderInitialMargin ?? '0',
      isolatedMargin:             raw.isolatedMargin ?? '0',
      notional:                   raw.notional ?? '0',
    };
  }

  // ─── Account ──────────────────────────────────────────────────────────────

  static toAccount(raw: Raw): Account {
    return {
      totalWalletBalance:          raw.totalWalletBalance,
      totalUnrealizedProfit:       raw.totalUnrealizedProfit,
      totalMarginBalance:          raw.totalMarginBalance,
      totalInitialMargin:          raw.totalInitialMargin,
      totalMaintMargin:            raw.totalMaintMargin,
      totalPositionInitialMargin:  raw.totalPositionInitialMargin,
      totalOpenOrderInitialMargin: raw.totalOpenOrderInitialMargin,
      totalCrossWalletBalance:     raw.totalCrossWalletBalance,
      totalCrossUnPnl:             raw.totalCrossUnPnl,
      availableBalance:            raw.availableBalance,
      maxWithdrawAmount:           raw.maxWithdrawAmount,
      marginRatio:                 raw.totalMaintMargin && raw.totalMarginBalance
        ? String(Number(raw.totalMaintMargin) / Math.max(Number(raw.totalMarginBalance), 0.000_1))
        : '0',
      canTrade:    Boolean(raw.canTrade),
      canDeposit:  Boolean(raw.canDeposit),
      canWithdraw: Boolean(raw.canWithdraw),
      updateTime:  Number(raw.updateTime),
      assets: (raw.assets ?? []).map((a: Raw): Balance => ({
        asset:                       a.asset,
        walletBalance:               a.walletBalance,
        unrealizedProfit:            a.unrealizedProfit,
        marginBalance:               a.marginBalance,
        maintMargin:                 a.maintMargin,
        initialMargin:               a.initialMargin,
        positionInitialMargin:       a.positionInitialMargin,
        openOrderInitialMargin:      a.openOrderInitialMargin,
        crossWalletBalance:          a.crossWalletBalance,
        crossUnPnl:                  a.crossUnPnl,
        availableBalance:            a.availableBalance,
        maxWithdrawAmount:           a.maxWithdrawAmount,
      })),
    };
  }

  // ─── Income ───────────────────────────────────────────────────────────────

  static toIncomeRecord(raw: Raw): IncomeRecord {
    return {
      symbol:     raw.symbol,
      incomeType: raw.incomeType,
      income:     raw.income,
      asset:      raw.asset,
      info:       raw.info,
      time:       Number(raw.time),
      tranId:     String(raw.tranId),
      tradeId:    String(raw.tradeId),
    };
  }
}
