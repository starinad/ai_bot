-- ── Signals ──────────────────────────────────────────────────────────────────
-- Every signal emitted by a strategy, regardless of approval/rejection status.

CREATE TABLE IF NOT EXISTS signals (
    id               TEXT        PRIMARY KEY,
    strategy_id      TEXT        NOT NULL,
    symbol           TEXT        NOT NULL,
    direction        TEXT        NOT NULL,  -- LONG | SHORT | CLOSE_LONG | CLOSE_SHORT
    position_side    TEXT        NOT NULL,  -- LONG | SHORT | BOTH
    strength         TEXT        NOT NULL,  -- WEAK | MODERATE | STRONG
    entry_price      NUMERIC     NOT NULL,
    stop_loss        NUMERIC     NOT NULL,
    take_profit      NUMERIC     NOT NULL,
    size_hint        NUMERIC     NOT NULL,
    leverage         INTEGER     NOT NULL,
    reason           TEXT        NOT NULL,
    indicators       JSONB       NOT NULL DEFAULT '{}',
    status           TEXT        NOT NULL DEFAULT 'PENDING', -- PENDING | APPROVED | REJECTED | EXECUTED | EXPIRED
    rejection_reason TEXT,
    approved_size    NUMERIC,
    created_at       TIMESTAMPTZ NOT NULL,
    expires_at       TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_signals_strategy_id  ON signals (strategy_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_symbol       ON signals (symbol, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_status       ON signals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_created_at   ON signals (created_at DESC);
