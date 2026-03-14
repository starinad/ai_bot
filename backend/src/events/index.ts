/**
 * Event Bus module — public API
 *
 * Usage:
 *   import { eventBus, EVENT_TYPES, EventPriority } from '../events/index.js';
 *   import type { TradingEvent, RiskApprovalEvent } from '../events/index.js';
 */

// ─── Core bus & singleton ─────────────────────────────────────────────────────
export { EventBus, eventBus }         from './EventBus.js';
export type { EventBusConfig }        from './EventBus.js';

// ─── Constants & priority ─────────────────────────────────────────────────────
export {
  EVENT_TYPES,
  EventPriority,
  EVENT_PRIORITY_MAP,
  getPriority,
}                                     from './event.constants.js';
export type { EventType }             from './event.constants.js';

// ─── Event types ─────────────────────────────────────────────────────────────
export type {
  BaseEvent,
  TradingEvent,
  PayloadOf,
  // ── 8 primary event types ─────────────────────────────────
  MarketDataUpdateEvent,
  MarketDataUpdatePayload,
  StrategySignalEvent,
  SignalGeneratedEvent,       // backward-compat alias
  RiskApprovalEvent,
  RiskApprovalPayload,
  RiskApprovalStatus,
  OrderRequestEvent,
  OrderRequestedEvent,        // backward-compat alias
  OrderRequestPayload,
  OrderExecutedEvent,
  OrderExecutedPayload,
  PositionUpdatedEvent,
  PnLUpdatedEvent,
  PnLUpdatedPayload,
  ErrorEvent,
  ErrorEventPayload,
  ErrorSeverity,
  // ── Supporting events ──────────────────────────────────────
  SignalRejectedEvent,
  RiskCheckPassedEvent,
  RiskCheckFailedEvent,
  RiskLimitBreachedEvent,
  EmergencyHaltEvent,
  RiskParametersUpdatedEvent,
  RiskWarningEvent,
  OrderSubmittedEvent,
  OrderFilledEvent,
  OrderPartiallyFilledEvent,
  OrderCancelledEvent,
  OrderRejectedEvent,
  OrderTimeoutEvent,
  PositionOpenedEvent,
  PositionClosedEvent,
  AccountUpdatedEvent,
  ReconciliationCompleteEvent,
  ReconciliationErrorEvent,
  SystemStartedEvent,
  SystemHaltedEvent,
  SystemResumedEvent,
  StrategyEnabledEvent,
  StrategyDisabledEvent,
  ApiRateLimitWarningEvent,
  MarketTickEvent,
  CandleClosedEvent,
  CandleUpdatedEvent,
  OrderBookUpdatedEvent,
  MarkPriceUpdatedEvent,
  BacktestStartedEvent,
  BacktestProgressEvent,
  BacktestCompletedEvent,
  BacktestFailedEvent,
}                                     from './event.types.js';

// ─── Handler / subscription ───────────────────────────────────────────────────
export type {
  AsyncHandler,
  SubscribeOptions,
  HandlerRegistration,
  CircuitState,
}                                     from './HandlerRegistry.js';
export { HandlerRegistry }            from './HandlerRegistry.js';

// ─── Queue ───────────────────────────────────────────────────────────────────
export { EventQueue }                 from './EventQueue.js';
export type { QueueEntry }            from './EventQueue.js';

// ─── Dead-letter queue ────────────────────────────────────────────────────────
export { DeadLetterQueue }            from './DeadLetterQueue.js';
export type { DeadLetterEntry }       from './DeadLetterQueue.js';

// ─── Middleware ───────────────────────────────────────────────────────────────
export {
  MiddlewarePipeline,
  loggingMiddleware,
  validationMiddleware,
  timestampGuardMiddleware,
  throttleMiddleware,
}                                     from './EventMiddleware.js';
export type { EventMiddlewareFn, MiddlewareNext } from './EventMiddleware.js';

// ─── Metrics ─────────────────────────────────────────────────────────────────
export { EventMetrics }               from './EventMetrics.js';
export type {
  BusMetrics,
  EventTypeMetrics,
  HandlerMetrics,
  QueueMetrics,
}                                     from './EventMetrics.js';
