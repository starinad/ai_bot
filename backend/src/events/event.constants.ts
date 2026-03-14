// ─── Priority levels ─────────────────────────────────────────────────────────
// Determines both dispatch urgency and queue processing order.

export enum EventPriority {
  /** Synchronous dispatch — bypasses the queue entirely (EMERGENCY_HALT). */
  CRITICAL = 0,
  /** process.nextTick() delivery — next iteration of the event loop. */
  HIGH     = 1,
  /** setImmediate() delivery — after I/O callbacks. */
  NORMAL   = 2,
  /** setTimeout(fn, 0) delivery — lowest urgency, batched. */
  LOW      = 3,
}

// ─── Event type registry ─────────────────────────────────────────────────────

export const EVENT_TYPES = {
  // ── Market Data ──────────────────────────────────────────────────────────
  /** Consolidated snapshot: symbol price, spread, volume, funding rate. */
  MARKET_DATA_UPDATE:      'market:data:update',
  MARKET_DATA_TICK:        'market:tick',
  CANDLE_CLOSED:           'market:candle:closed',
  CANDLE_UPDATED:          'market:candle:updated',
  ORDER_BOOK_UPDATED:      'market:orderbook:updated',
  MARK_PRICE_UPDATED:      'market:markprice:updated',
  FUNDING_RATE_APPLIED:    'market:funding:applied',

  // ── Strategy Signals ─────────────────────────────────────────────────────
  /** Canonical signal event emitted by any strategy. */
  STRATEGY_SIGNAL:         'signal:generated',
  /** Backward-compatible alias for STRATEGY_SIGNAL. */
  SIGNAL_GENERATED:        'signal:generated',
  SIGNAL_REJECTED:         'signal:rejected',

  // ── Risk ─────────────────────────────────────────────────────────────────
  /** Single approval/rejection event replacing the check:passed/failed pair. */
  RISK_APPROVAL:           'risk:approval',
  RISK_CHECK_PASSED:       'risk:check:passed',
  RISK_CHECK_FAILED:       'risk:check:failed',
  RISK_LIMIT_BREACHED:     'risk:limit:breached',
  RISK_WARNING:            'risk:warning',
  RISK_PARAMETERS_UPDATED: 'risk:parameters:updated',
  EMERGENCY_HALT:          'risk:emergency:halt',

  // ── Orders ───────────────────────────────────────────────────────────────
  /** Fully typed order placement request (pre-execution). */
  ORDER_REQUEST:           'order:request',
  /** Backward-compatible alias for ORDER_REQUEST. */
  ORDER_REQUESTED:         'order:request',
  /** Fired once an order reaches terminal FILLED state. */
  ORDER_EXECUTED:          'order:executed',
  ORDER_SUBMITTED:         'order:submitted',
  ORDER_FILLED:            'order:filled',
  ORDER_PARTIALLY_FILLED:  'order:partially_filled',
  ORDER_CANCELLED:         'order:cancelled',
  ORDER_REJECTED:          'order:rejected',
  ORDER_TIMEOUT:           'order:timeout',

  // ── Portfolio ────────────────────────────────────────────────────────────
  POSITION_OPENED:         'portfolio:position:opened',
  POSITION_UPDATED:        'portfolio:position:updated',
  POSITION_CLOSED:         'portfolio:position:closed',
  /** Fired on every realised or unrealised PnL change. */
  PNL_UPDATED:             'portfolio:pnl:updated',
  ACCOUNT_UPDATED:         'portfolio:account:updated',
  RECONCILIATION_COMPLETE: 'portfolio:reconciliation:complete',
  RECONCILIATION_ERROR:    'portfolio:reconciliation:error',
  /** Fired each time a closed trade is recorded in trade history. */
  TRADE_RECORDED:          'portfolio:trade:recorded',
  /** Periodic full-state snapshot: wallet, margin, positions, PnL, funding. */
  PORTFOLIO_SNAPSHOT:      'portfolio:snapshot',

  // ── System ───────────────────────────────────────────────────────────────
  /** Structured error event for any component-level failure. */
  ERROR_EVENT:             'system:error',
  SYSTEM_STARTED:          'system:started',
  SYSTEM_HALTED:           'system:halted',
  SYSTEM_RESUMED:          'system:resumed',
  STRATEGY_ENABLED:        'system:strategy:enabled',
  STRATEGY_DISABLED:       'system:strategy:disabled',
  API_RATE_LIMIT_WARNING:  'system:api:rate_limit_warning',
  WS_RECONNECTING:         'system:ws:reconnecting',
  WS_RECONNECTED:          'system:ws:reconnected',

  // ── Backtest ─────────────────────────────────────────────────────────────
  BACKTEST_STARTED:        'backtest:started',
  BACKTEST_PROGRESS:       'backtest:progress',
  BACKTEST_COMPLETED:      'backtest:completed',
  BACKTEST_FAILED:         'backtest:failed',
  OPTIMIZATION_COMPLETED:  'backtest:optimization:completed',
} as const;

export type EventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];

// ─── Priority map ─────────────────────────────────────────────────────────────
// Any type not listed defaults to NORMAL.

export const EVENT_PRIORITY_MAP: Partial<Record<EventType, EventPriority>> = {
  // CRITICAL — synchronous, bypasses queue
  'risk:emergency:halt':              EventPriority.CRITICAL,
  'risk:limit:breached':              EventPriority.CRITICAL,
  'portfolio:reconciliation:error':   EventPriority.CRITICAL,
  'system:error':                     EventPriority.CRITICAL,

  // HIGH — process.nextTick
  'risk:approval':                    EventPriority.HIGH,
  'risk:check:passed':                EventPriority.HIGH,
  'risk:check:failed':                EventPriority.HIGH,
  'order:request':                    EventPriority.HIGH,
  'order:executed':                   EventPriority.HIGH,
  'order:filled':                     EventPriority.HIGH,
  'order:submitted':                  EventPriority.HIGH,
  'order:rejected':                   EventPriority.HIGH,
  'portfolio:position:opened':        EventPriority.HIGH,
  'portfolio:position:closed':        EventPriority.HIGH,

  // NORMAL — setImmediate (default, so these entries are optional)
  'signal:generated':                 EventPriority.NORMAL,
  'signal:rejected':                  EventPriority.NORMAL,
  'order:partially_filled':           EventPriority.NORMAL,
  'order:cancelled':                  EventPriority.NORMAL,
  'order:timeout':                    EventPriority.NORMAL,
  'portfolio:position:updated':       EventPriority.NORMAL,
  'portfolio:pnl:updated':            EventPriority.NORMAL,
  'portfolio:account:updated':        EventPriority.NORMAL,
  'portfolio:trade:recorded':         EventPriority.NORMAL,
  'portfolio:snapshot':               EventPriority.LOW,
  'risk:warning':                     EventPriority.NORMAL,

  // LOW — setTimeout(0), background / high-frequency streams
  'market:data:update':               EventPriority.LOW,
  'market:tick':                      EventPriority.LOW,
  'market:candle:updated':            EventPriority.LOW,
  'market:markprice:updated':         EventPriority.LOW,
  'market:orderbook:updated':         EventPriority.LOW,
  'market:funding:applied':           EventPriority.LOW,
};

export function getPriority(type: EventType): EventPriority {
  return EVENT_PRIORITY_MAP[type] ?? EventPriority.NORMAL;
}
