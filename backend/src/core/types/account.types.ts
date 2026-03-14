import { Position } from './position.types.js';

export interface Balance {
  asset: string;
  walletBalance: string;
  unrealizedProfit: string;
  marginBalance: string;
  maintMargin: string;
  initialMargin: string;
  positionInitialMargin: string;
  openOrderInitialMargin: string;
  crossWalletBalance: string;
  crossUnPnl: string;
  availableBalance: string;
  maxWithdrawAmount: string;
}

export interface Account {
  totalWalletBalance: string;
  totalUnrealizedProfit: string;
  totalMarginBalance: string;
  totalInitialMargin: string;
  totalMaintMargin: string;
  totalPositionInitialMargin: string;
  totalOpenOrderInitialMargin: string;
  totalCrossWalletBalance: string;
  totalCrossUnPnl: string;
  availableBalance: string;
  maxWithdrawAmount: string;
  marginRatio: string;       // Computed: maintMargin / marginBalance
  assets: Balance[];
  canTrade: boolean;
  canDeposit: boolean;
  canWithdraw: boolean;
  updateTime: number;
}

export interface TradeRecord {
  id: string;
  positionId: string;
  orderId: string;
  symbol: string;
  strategyId: string;
  signalId: string;
  side: 'BUY' | 'SELL';
  qty: string;
  entryPrice: string;
  exitPrice: string;
  realizedPnl: string;
  fees: string;
  netPnl: string;            // realizedPnl - fees
  holdDurationMs: number;
  openedAt: number;
  closedAt: number;
}

/** A single funding payment event (positive = received, negative = paid). */
export interface FundingPayment {
  id: string;
  symbol: string;
  /** USDT amount received (+) or paid (−) by this position. */
  amount: string;
  fundingRate: string;
  /** Position notional (size × markPrice) at time of payment. */
  notionalUsdt: string;
  positionSide: 'LONG' | 'SHORT';
  timestamp: number;
}

/** Comprehensive portfolio state snapshot broadcast periodically. */
export interface PortfolioSnapshot {
  timestamp: number;
  // Wallet & margin
  walletBalance: string;
  availableMargin: string;
  usedMargin: string;       // totalInitialMargin
  marginRatio: string;
  // PnL aggregates
  totalUnrealizedPnl: string;
  totalRealizedPnl: string;  // cumulative since process start
  dailyRealizedPnl: string;  // today only (resets at UTC midnight)
  totalFundingPaid: string;  // cumulative; negative = net cost
  // Open positions
  openPositions: Position[];
  openPositionsCount: number;
  totalExposureUsdt: string;
  // Performance
  totalTrades: number;
  winRate: number;
  profitFactor: number;
}

export interface PerformanceMetrics {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;            // 0-1
  totalRealizedPnl: string;
  totalFees: string;
  netPnl: string;
  profitFactor: number;
  averageWin: string;
  averageLoss: string;
  largestWin: string;
  largestLoss: string;
  averageHoldDurationMs: number;
  sharpeRatio?: number;
  sortinoRatio?: number;
  maxDrawdown?: number;
  calmarRatio?: number;
  from: number;
  to: number;
}
