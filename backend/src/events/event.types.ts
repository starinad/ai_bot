import { EventType } from './event.constants.js';
import {
  Candle, Tick, OrderBook, MarkPrice,
  Order, Fill,
  Position,
  Signal,
  RiskCheckResult, RiskParameters,
  Account,
  StrategyConfig,
  FundingPayment,
  PortfolioSnapshot,
  TradeRecord,
} from '../core/types/index.js';

// ─── Envelope ────────────────────────────────────────────────────────────────

export interface BaseEvent<T = unknown> {
  /** Namespaced event type string (e.g. `'market:data:update'`). */
  readonly type: EventType;
  /** Unix timestamp (ms) at the moment of publication. */
  readonly timestamp: number;
  /** Component that published the event. */
  readonly source: string;
  /** UUID v4 tracing ID — shared across all events in a single flow. */
  readonly correlationId: string;
  /** Event-specific strongly-typed payload. */
  readonly payload: T;
}

// ─── 1. MarketDataUpdate ─────────────────────────────────────────────────────
// Consolidated snapshot broadcast once per price update cycle.

export interface MarketDataUpdatePayload {
  symbol:       string;
  markPrice:    string;
  indexPrice:   string;
  bestBid:      string;
  bestAsk:      string;
  spread:       string;
  volume24h:    string;
  fundingRate:  string;
  nextFundingTime: number;
  timestamp:    number;
}

export interface MarketDataUpdateEvent extends BaseEvent<MarketDataUpdatePayload> {
  type: 'market:data:update';
}

// ─── 2. StrategySignal ───────────────────────────────────────────────────────

export interface StrategySignalEvent extends BaseEvent<Signal> {
  type: 'signal:generated';
}

/** Alias kept for backward compatibility. */
export type SignalGeneratedEvent = StrategySignalEvent;

export interface SignalRejectedEvent extends BaseEvent<{ signal: Signal; reason: string }> {
  type: 'signal:rejected';
}

// ─── 3. RiskApproval ─────────────────────────────────────────────────────────
// Single event that replaces the split check:passed / check:failed pair.

export type RiskApprovalStatus = 'APPROVED' | 'REJECTED';

export interface RiskApprovalPayload {
  signalId:         string;
  strategyId:       string;
  symbol:           string;
  status:           RiskApprovalStatus;
  approvedSize?:    string;          // Set only when APPROVED
  adjustedLeverage?: number;
  reasons:          string[];        // Populated on REJECTED
  warnings:         string[];
  checksRunMs:      number;          // Latency of risk evaluation
}

export interface RiskApprovalEvent extends BaseEvent<RiskApprovalPayload> {
  type: 'risk:approval';
}

// Granular check events (still emitted alongside RiskApprovalEvent)
export interface RiskCheckPassedEvent extends BaseEvent<{ signalId: string; result: RiskCheckResult }> {
  type: 'risk:check:passed';
}

export interface RiskCheckFailedEvent extends BaseEvent<{ signalId: string; result: RiskCheckResult }> {
  type: 'risk:check:failed';
}

export interface RiskLimitBreachedEvent extends BaseEvent<{
  limitType:    string;
  currentValue: number;
  threshold:    number;
  action:       string;
}> {
  type: 'risk:limit:breached';
}

export interface EmergencyHaltEvent extends BaseEvent<{
  reason:        string;
  triggerMetric: string;
  currentValue:  number;
  threshold:     number;
}> {
  type: 'risk:emergency:halt';
}

export interface RiskParametersUpdatedEvent extends BaseEvent<Partial<RiskParameters>> {
  type: 'risk:parameters:updated';
}

export interface RiskWarningEvent extends BaseEvent<{
  metric:           string;
  currentValue:     number;
  warningThreshold: number;
}> {
  type: 'risk:warning';
}

// ─── 4. OrderRequest ─────────────────────────────────────────────────────────
// Published when the Trading Engine requests execution of an approved signal.

export interface OrderRequestPayload {
  requestId:    string;     // Internal correlation ID
  signalId:     string;
  strategyId:   string;
  symbol:       string;
  side:         'BUY' | 'SELL';
  positionSide: 'LONG' | 'SHORT' | 'BOTH';
  type:         'LIMIT' | 'MARKET' | 'STOP_MARKET' | 'TAKE_PROFIT_MARKET';
  qty:          string;
  price?:       string;
  stopPrice?:   string;
  reduceOnly:   boolean;
  postOnly:     boolean;
  leverage:     number;
  timestamp:    number;
}

export interface OrderRequestEvent extends BaseEvent<OrderRequestPayload> {
  type: 'order:request';
}

/** Backward-compatible alias. */
export type OrderRequestedEvent = OrderRequestEvent;

// ─── 5. OrderExecuted ────────────────────────────────────────────────────────
// Terminal event fired when an order reaches FILLED state (full lifecycle complete).

export interface OrderExecutedPayload {
  orderId:       string;
  binanceOrderId: number;
  clientOrderId: string;
  signalId:      string;
  strategyId:    string;
  symbol:        string;
  side:          'BUY' | 'SELL';
  positionSide:  'LONG' | 'SHORT' | 'BOTH';
  filledQty:     string;
  avgFillPrice:  string;
  notional:      string;     // filledQty × avgFillPrice
  fee:           string;
  feeCurrency:   string;
  realizedPnl:   string;
  isMaker:       boolean;
  durationMs:    number;     // Time from ORDER_REQUEST to fill
  timestamp:     number;
}

export interface OrderExecutedEvent extends BaseEvent<OrderExecutedPayload> {
  type: 'order:executed';
}

// Granular order lifecycle events
export interface OrderSubmittedEvent extends BaseEvent<Order> {
  type: 'order:submitted';
}

export interface OrderFilledEvent extends BaseEvent<Fill> {
  type: 'order:filled';
}

export interface OrderPartiallyFilledEvent extends BaseEvent<{
  orderId:      string;
  filledQty:    string;
  remainingQty: string;
  avgPrice:     string;
}> {
  type: 'order:partially_filled';
}

export interface OrderCancelledEvent extends BaseEvent<{ orderId: string; reason: string }> {
  type: 'order:cancelled';
}

export interface OrderRejectedEvent extends BaseEvent<{
  orderId:     string;
  reason:      string;
  binanceCode?: number;
}> {
  type: 'order:rejected';
}

export interface OrderTimeoutEvent extends BaseEvent<{ orderId: string; elapsedMs: number }> {
  type: 'order:timeout';
}

// ─── 6. PositionUpdated ──────────────────────────────────────────────────────

export interface PositionOpenedEvent extends BaseEvent<Position> {
  type: 'portfolio:position:opened';
}

export interface PositionUpdatedEvent extends BaseEvent<Position> {
  type: 'portfolio:position:updated';
}

export interface PositionClosedEvent extends BaseEvent<Position & {
  holdDurationMs: number;
  exitPrice?: string;
  fees?: string;
  netPnl?: string;
}> {
  type: 'portfolio:position:closed';
}

// ─── 7. PnLUpdated ───────────────────────────────────────────────────────────

export interface PnLUpdatedPayload {
  symbol:          string;
  positionId:      string;
  strategyId:      string;
  unrealizedPnl:   string;
  realizedPnl:     string;
  dailyRealizedPnl: string;
  totalEquity:     string;
  drawdownPercent: number;
  roe:             string;    // Return on equity for this position
  timestamp:       number;
}

export interface PnLUpdatedEvent extends BaseEvent<PnLUpdatedPayload> {
  type: 'portfolio:pnl:updated';
}

export interface AccountUpdatedEvent extends BaseEvent<Account> {
  type: 'portfolio:account:updated';
}

export interface ReconciliationCompleteEvent extends BaseEvent<{
  discrepanciesFound: boolean;
  resolved: boolean;
}> {
  type: 'portfolio:reconciliation:complete';
}

export interface ReconciliationErrorEvent extends BaseEvent<{
  description: string;
  discrepancies: Array<{ symbol: string; field: string; internal: string; exchange: string }>;
}> {
  type: 'portfolio:reconciliation:error';
}

export interface TradeRecordedEvent extends BaseEvent<TradeRecord> {
  type: 'portfolio:trade:recorded';
}

export interface PortfolioSnapshotEvent extends BaseEvent<PortfolioSnapshot> {
  type: 'portfolio:snapshot';
}

export interface FundingRateAppliedEvent extends BaseEvent<{
  symbol: string;
  fundingRate: string;
  positionSide: 'LONG' | 'SHORT';
  markPrice: string;
  notionalUsdt: string;
  /** USDT received (+) or paid (−) by this position. */
  paymentAmount: string;
  timestamp: number;
}> {
  type: 'market:funding:applied';
}

// Re-export used in PortfolioManager for convenience
export type { FundingPayment };

// ─── 8. ErrorEvent ───────────────────────────────────────────────────────────

export type ErrorSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface ErrorEventPayload {
  severity:   ErrorSeverity;
  code:       string;          // e.g. 'BINANCE_API_ERROR', 'RECONCILIATION_FAILED'
  message:    string;
  component:  string;          // Source component name
  stack?:     string;
  context?:   Record<string, unknown>;
  /** If this error is linked to a specific event flow. */
  originatingEventId?: string;
}

export interface ErrorEvent extends BaseEvent<ErrorEventPayload> {
  type: 'system:error';
}

// ─── System Events ───────────────────────────────────────────────────────────

export interface SystemStartedEvent extends BaseEvent<{ mode: string }> {
  type: 'system:started';
}

export interface SystemHaltedEvent extends BaseEvent<{ reason: string }> {
  type: 'system:halted';
}

export interface SystemResumedEvent extends BaseEvent<{ authorizedBy: string }> {
  type: 'system:resumed';
}

export interface StrategyEnabledEvent extends BaseEvent<{ strategyId: string; config: StrategyConfig }> {
  type: 'system:strategy:enabled';
}

export interface StrategyDisabledEvent extends BaseEvent<{ strategyId: string; reason: string }> {
  type: 'system:strategy:disabled';
}

export interface ApiRateLimitWarningEvent extends BaseEvent<{
  usedWeight: number;
  limit:      number;
  resetMs:    number;
}> {
  type: 'system:api:rate_limit_warning';
}

export interface WsReconnectingEvent extends BaseEvent<{ stream: string; attempt: number }> {
  type: 'system:ws:reconnecting';
}

export interface WsReconnectedEvent extends BaseEvent<{ stream: string }> {
  type: 'system:ws:reconnected';
}

// ─── Market Tick / Candle ────────────────────────────────────────────────────

export interface MarketTickEvent extends BaseEvent<Tick> {
  type: 'market:tick';
}

export interface CandleClosedEvent extends BaseEvent<Candle> {
  type: 'market:candle:closed';
}

export interface CandleUpdatedEvent extends BaseEvent<Candle> {
  type: 'market:candle:updated';
}

export interface OrderBookUpdatedEvent extends BaseEvent<OrderBook> {
  type: 'market:orderbook:updated';
}

export interface MarkPriceUpdatedEvent extends BaseEvent<MarkPrice> {
  type: 'market:markprice:updated';
}

// ─── Backtest ────────────────────────────────────────────────────────────────

export interface BacktestStartedEvent extends BaseEvent<{ runId: string }> {
  type: 'backtest:started';
}

export interface BacktestProgressEvent extends BaseEvent<{
  runId: string;
  percentComplete: number;
  currentDate: string;
}> {
  type: 'backtest:progress';
}

export interface BacktestCompletedEvent extends BaseEvent<{
  runId: string;
  metrics: Record<string, number>;
}> {
  type: 'backtest:completed';
}

export interface BacktestFailedEvent extends BaseEvent<{ runId: string; error: string }> {
  type: 'backtest:failed';
}

// ─── Union of all events ─────────────────────────────────────────────────────

export type TradingEvent =
  // Market
  | MarketDataUpdateEvent
  | MarketTickEvent
  | CandleClosedEvent
  | CandleUpdatedEvent
  | OrderBookUpdatedEvent
  | MarkPriceUpdatedEvent
  // Signals
  | StrategySignalEvent
  | SignalRejectedEvent
  // Risk
  | RiskApprovalEvent
  | RiskCheckPassedEvent
  | RiskCheckFailedEvent
  | RiskLimitBreachedEvent
  | EmergencyHaltEvent
  | RiskParametersUpdatedEvent
  | RiskWarningEvent
  // Orders
  | OrderRequestEvent
  | OrderExecutedEvent
  | OrderSubmittedEvent
  | OrderFilledEvent
  | OrderPartiallyFilledEvent
  | OrderCancelledEvent
  | OrderRejectedEvent
  | OrderTimeoutEvent
  // Portfolio
  | PositionOpenedEvent
  | PositionUpdatedEvent
  | PositionClosedEvent
  | PnLUpdatedEvent
  | AccountUpdatedEvent
  | ReconciliationCompleteEvent
  | ReconciliationErrorEvent
  | TradeRecordedEvent
  | PortfolioSnapshotEvent
  | FundingRateAppliedEvent
  // System
  | ErrorEvent
  | SystemStartedEvent
  | SystemHaltedEvent
  | SystemResumedEvent
  | StrategyEnabledEvent
  | StrategyDisabledEvent
  | ApiRateLimitWarningEvent
  | WsReconnectingEvent
  | WsReconnectedEvent
  // Backtest
  | BacktestStartedEvent
  | BacktestProgressEvent
  | BacktestCompletedEvent
  | BacktestFailedEvent;

/** Extract the payload type for a given event type string. */
export type PayloadOf<T extends TradingEvent['type']> =
  Extract<TradingEvent, { type: T }>['payload'];
