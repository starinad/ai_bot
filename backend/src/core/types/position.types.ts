import { PositionSide } from './order.types.js';

export type PositionStatus = 'OPEN' | 'CLOSED' | 'LIQUIDATED';

export interface Position {
  id: string;
  symbol: string;
  side: PositionSide;
  status: PositionStatus;
  size: string;           // Current size (absolute)
  entryPrice: string;
  markPrice: string;
  liquidationPrice: string;
  leverage: number;
  margin: string;         // Margin used (USDT)
  unrealizedPnl: string;
  realizedPnl: string;
  roe: string;            // Return on equity %
  strategyId: string;
  signalId: string;
  openedAt: number;
  closedAt?: number;
  updatedAt: number;
}

export interface PositionRisk {
  symbol: string;
  positionSide: PositionSide;
  marginType: 'isolated' | 'cross';
  isAutoAddMargin: boolean;
  leverage: number;
  maxNotionalValue: string;
  positionAmt: string;
  entryPrice: string;
  markPrice: string;
  unRealizedProfit: string;
  liquidationPrice: string;
  marginRatio: string;
  maintMargin: string;
  initialMargin: string;
  positionInitialMargin: string;
  openOrderInitialMargin: string;
  isolatedMargin: string;
  notional: string;
}

export interface PositionSnapshot {
  timestamp: number;
  positions: Position[];
  totalUnrealizedPnl: string;
  totalMarginUsed: string;
  totalNotional: string;
}
