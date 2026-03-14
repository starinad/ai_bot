import { PositionSide } from './order.types.js';

export type SignalDirection = 'LONG' | 'SHORT' | 'CLOSE_LONG' | 'CLOSE_SHORT';
export type SignalStrength = 'WEAK' | 'MODERATE' | 'STRONG';
export type SignalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXECUTED' | 'EXPIRED';

export interface Signal {
  id: string;
  strategyId: string;
  symbol: string;
  direction: SignalDirection;
  positionSide: PositionSide;
  strength: SignalStrength;
  entryPrice: string;       // Suggested entry price
  stopLoss: string;         // Hard stop loss price
  takeProfit: string;       // Target price
  sizeHint: string;         // Normalized size suggestion (0-1, fraction of max)
  leverage: number;         // Suggested leverage
  reason: string;           // Human-readable rationale
  indicators: Record<string, number>; // Indicator values at signal time
  status: SignalStatus;
  rejectionReason?: string;
  approvedSize?: string;    // Risk-approved actual size
  createdAt: number;
  expiresAt: number;        // Signal expires if not executed
}

export interface SignalFilter {
  strategyId?: string;
  symbol?: string;
  direction?: SignalDirection;
  status?: SignalStatus;
  from?: number;
  to?: number;
}
