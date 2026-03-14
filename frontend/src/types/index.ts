// ─── Market ───────────────────────────────────────────────────────────────────

export type Interval = '1m' | '3m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d';

export interface Candle {
  symbol: string;
  interval: Interval;
  openTime: number;
  closeTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  isClosed: boolean;
}

export interface MarkPrice {
  symbol: string;
  markPrice: string;
  indexPrice: string;
  lastFundingRate: string;
  nextFundingTime: number;
}

// ─── Account ─────────────────────────────────────────────────────────────────

export interface Account {
  totalWalletBalance: string;
  totalUnrealizedProfit: string;
  totalMarginBalance: string;
  availableBalance: string;
  marginRatio: string;
  updateTime: number;
}

// ─── Position ────────────────────────────────────────────────────────────────

export type PositionSide = 'LONG' | 'SHORT' | 'BOTH';
export type PositionStatus = 'OPEN' | 'CLOSED' | 'LIQUIDATED';

export interface Position {
  id: string;
  symbol: string;
  side: PositionSide;
  status: PositionStatus;
  size: string;
  entryPrice: string;
  markPrice: string;
  liquidationPrice: string;
  leverage: number;
  margin: string;
  unrealizedPnl: string;
  realizedPnl: string;
  roe: string;
  strategyId: string;
  openedAt: number;
  updatedAt: number;
}

// ─── Orders ──────────────────────────────────────────────────────────────────

export type OrderSide = 'BUY' | 'SELL';
export type OrderStatus = 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'REJECTED' | 'EXPIRED';

export interface Order {
  id: string;
  symbol: string;
  side: OrderSide;
  type: string;
  status: OrderStatus;
  origQty: string;
  executedQty: string;
  avgPrice: string;
  price: string;
  createdAt: number;
}

// ─── Trades ──────────────────────────────────────────────────────────────────

export interface TradeRecord {
  id: string;
  symbol: string;
  strategyId: string;
  side: OrderSide;
  qty: string;
  entryPrice: string;
  exitPrice: string;
  realizedPnl: string;
  fees: string;
  netPnl: string;
  holdDurationMs: number;
  openedAt: number;
  closedAt: number;
}

// ─── Signals ─────────────────────────────────────────────────────────────────

export type SignalDirection = 'LONG' | 'SHORT' | 'CLOSE_LONG' | 'CLOSE_SHORT';
export type SignalStrength  = 'WEAK' | 'MODERATE' | 'STRONG';
export type SignalStatus    = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXECUTED' | 'EXPIRED';

export interface Signal {
  id: string;
  strategyId: string;
  symbol: string;
  direction: SignalDirection;
  strength: SignalStrength;
  entryPrice: string;
  stopLoss: string;
  takeProfit: string;
  leverage: number;
  reason: string;
  status: SignalStatus;
  createdAt: number;
  expiresAt: number;
}

// ─── Risk ────────────────────────────────────────────────────────────────────

export interface RiskState {
  dailyRealizedPnl: string;
  peakEquity: string;
  currentEquity: string;
  drawdownPercent: number;
  consecutiveLosses: number;
  openPositionsCount: number;
  totalExposureUsdt: string;
  isHalted: boolean;
  haltReason?: string;
  haltedAt?: number;
}

export interface RiskParameters {
  maxPositionSizeUsdt: number;
  maxTotalExposureUsdt: number;
  maxPositionsCount: number;
  maxLeverage: number;
  maxDailyLossUsdt: number;
  maxDailyLossPercent: number;
  maxDrawdownPercent: number;
  drawdownWarningPercent: number;
  drawdownEmergencyPercent: number;
  minAvailableMarginPercent: number;
  maxRiskPerTradePercent?: number;
  consecutiveLossCooldownCount?: number;
  consecutiveLossCooldownMs?: number;
}

export interface RiskMetrics {
  current: RiskState;
  parameters: RiskParameters;
}

// ─── Strategy ────────────────────────────────────────────────────────────────

export type StrategyStatus = 'ENABLED' | 'DISABLED' | 'ERROR' | 'INITIALIZING';

export interface StrategyConfig {
  id: string;
  name: string;
  description: string;
  version: string;
  enabled: boolean;
  symbols: string[];
  intervals: string[];
  maxConcurrentPositions: number;
  parameters: Record<string, number | string | boolean>;
}

export interface StrategyState {
  id: string;
  status: StrategyStatus;
  config: StrategyConfig;
  openPositionsCount: number;
  todaySignalsCount: number;
  lastSignalAt?: number;
  performance: {
    totalSignals: number;
    executedSignals: number;
    rejectedSignals: number;
    winRate: number;
    totalPnl: string;
  };
}

// ─── Performance ─────────────────────────────────────────────────────────────

export interface PerformanceMetrics {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  totalRealizedPnl: string;
  totalFees: string;
  netPnl: string;
  profitFactor: number;
  averageWin: string;
  averageLoss: string;
  largestWin: string;
  largestLoss: string;
  sharpeRatio?: number;
  sortinoRatio?: number;
  maxDrawdown?: number;
}

// ─── Backtest ─────────────────────────────────────────────────────────────────

export interface BacktestSummary {
  runId: string;
  strategyIds: string[];
  symbols: string[];
  interval: string;
  startTime: number;
  endTime: number;
  initialCapital: number;
  finalCapital: number;
  netPnl: number;
  totalReturn: number;
  totalTrades: number;
  winRate: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdown: number;
  profitFactor: number;
  calmarRatio: number;
  cagr: number;
  createdAt: number;
}

export interface BacktestTrade {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  qty: number;
  leverage: number;
  margin: number;
  grossPnl: number;
  fees: number;
  fundingPaid: number;
  netPnl: number;
  exitReason: string;
  openTime: number;
  closeTime: number;
  holdDurationMs: number;
  strategyId: string;
}

export interface BacktestMetrics {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  netPnl: number;
  totalReturn: number;
  finalCapital: number;
  maxDrawdown: number;
  maxDrawdownUsdt: number;
  sharpeRatio: number;
  sortinoRatio: number;
  calmarRatio: number;
  profitFactor: number;
  expectancy: number;
  cagr: number;
  annualizedVolatility: number;
  averageWin: number;
  averageLoss: number;
  largestWin: number;
  largestLoss: number;
  liquidations: number;
  totalFundingPaid: number;
  totalFees: number;
}

export interface BacktestResult {
  runId: string;
  metrics: BacktestMetrics;
  trades: BacktestTrade[];
  equityCurve: Array<{ timestamp: number; equity: number; drawdown: number }>;
}

// ─── Logs ────────────────────────────────────────────────────────────────────

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface LogEntry {
  id: string;
  level: LogLevel;
  message: string;
  component: string;
  timestamp: number;
  meta?: Record<string, unknown>;
}

// ─── System ──────────────────────────────────────────────────────────────────

export type TradingMode = 'LIVE' | 'PAPER' | 'HALTED';

export interface SystemHealth {
  status: string;
  mode: TradingMode;
  timestamp: number;
  uptime: number;
  eventBus: { publishCount: number; errorCount: number };
  memory: { heapUsed: number; heapTotal: number };
}

// ─── WS Events ───────────────────────────────────────────────────────────────

export interface WsEvent<T = unknown> {
  type: string;
  timestamp: number;
  source: string;
  correlationId: string;
  payload: T;
}
