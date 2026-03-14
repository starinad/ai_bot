// ─── REST endpoints ───────────────────────────────────────────────────────────
export const BINANCE_FUTURES_REST_BASE      = 'https://fapi.binance.com';
export const BINANCE_FUTURES_TESTNET_REST   = 'https://testnet.binancefuture.com';

// ─── WebSocket endpoints ──────────────────────────────────────────────────────
export const BINANCE_FUTURES_WS_BASE        = 'wss://fstream.binance.com';
export const BINANCE_FUTURES_TESTNET_WS     = 'wss://stream.binancefuture.com';

// ─── Rate limits (USDT-M Futures) ────────────────────────────────────────────
export const REQUEST_WEIGHT_LIMIT_PER_MINUTE = 2400;
export const ORDER_COUNT_LIMIT_10S           = 300;
export const ORDER_COUNT_LIMIT_1MIN          = 1200;
export const RATE_LIMIT_WARNING_THRESHOLD    = 0.75;   // warn at 75% usage

// ─── Listen key ───────────────────────────────────────────────────────────────
/** Binance expires listen keys after 60 min; renew every 30 to be safe. */
export const LISTEN_KEY_RENEWAL_INTERVAL_MS  = 30 * 60 * 1_000;

// ─── WebSocket timeouts ───────────────────────────────────────────────────────
export const WS_PING_INTERVAL_MS             = 20_000;
export const WS_PONG_TIMEOUT_MS              = 10_000;  // close if no pong within 10 s
export const WS_RECONNECT_BASE_DELAY_MS      = 1_000;
export const WS_RECONNECT_MAX_DELAY_MS       = 30_000;
export const WS_RECONNECT_MAX_ATTEMPTS       = 20;

// ─── Retry settings ───────────────────────────────────────────────────────────
export const MAX_RETRY_ATTEMPTS              = 3;
export const RETRY_BASE_DELAY_MS             = 500;
export const RETRY_MAX_DELAY_MS              = 10_000;
/** HTTP status codes that indicate a transient server-side problem. */
export const RETRIABLE_HTTP_STATUSES         = new Set([408, 429, 500, 502, 503, 504]);

// ─── Depth stream ─────────────────────────────────────────────────────────────
/** Number of order-book levels emitted by the partial-depth stream. */
export const DEPTH_LEVELS                    = 20;
/** Update speed for depth and mark-price streams. */
export const DEPTH_UPDATE_SPEED              = '100ms' as const;

// ─── Endpoint weights ─────────────────────────────────────────────────────────
export const ENDPOINT_WEIGHTS = {
  '/fapi/v1/order':             1,
  '/fapi/v1/batchOrders':       5,
  '/fapi/v2/account':           5,
  '/fapi/v2/positionRisk':      5,
  '/fapi/v1/openOrders':        40,
  '/fapi/v1/allOrders':         20,
  '/fapi/v1/klines':            5,
  '/fapi/v1/depth':             10,
  '/fapi/v1/exchangeInfo':      40,
  '/fapi/v1/premiumIndex':      1,
  '/fapi/v1/fundingRate':       1,
  '/fapi/v1/income':            30,
  '/fapi/v1/leverageBracket':   1,
  '/fapi/v1/commissionRate':    20,
  '/fapi/v1/positionSide/dual': 1,
  '/fapi/v1/leverage':          1,
  '/fapi/v1/marginType':        1,
  '/fapi/v1/positionMargin':    1,
} as const;

// ─── Fatal Binance error codes (non-retriable) ────────────────────────────────
export const FATAL_ERROR_CODES = new Set([
  -1100,  // Illegal characters in parameter
  -1101,  // Too many parameters
  -1102,  // Mandatory parameter empty or missing
  -1111,  // Precision is over maximum defined for this asset
  -1115,  // Invalid side
  -1116,  // Invalid order type
  -1117,  // Invalid time in force
  -1121,  // Invalid symbol
  -2010,  // New order rejected
  -2011,  // Cancel rejected (order already filled / not found)
  -2022,  // ReduceOnly order rejected
  -4061,  // Order quantity is below minimum required
  -4164,  // Order's notional must be no smaller than minimum
]);

// ─── Retriable Binance error codes ───────────────────────────────────────────
export const RETRIABLE_ERROR_CODES = new Set([
  -1003,  // Too many requests; rate-limited by Binance
  -1007,  // Timeout waiting for response from back-end
  -1016,  // This service is no longer available
]);
