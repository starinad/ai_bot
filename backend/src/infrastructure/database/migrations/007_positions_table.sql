-- ── Positions ─────────────────────────────────────────────────────────────────
-- Full position lifecycle records (open → updated → closed/liquidated).
-- position_snapshots (003) captures periodic time-series slices; this table
-- holds the authoritative single row per position, upserted on every state change.

CREATE TABLE IF NOT EXISTS positions (
    id                  TEXT        PRIMARY KEY,
    symbol              TEXT        NOT NULL,
    side                TEXT        NOT NULL,  -- LONG | SHORT | BOTH
    status              TEXT        NOT NULL,  -- OPEN | CLOSED | LIQUIDATED
    size                NUMERIC     NOT NULL,
    entry_price         NUMERIC     NOT NULL,
    mark_price          NUMERIC     NOT NULL,
    liquidation_price   NUMERIC     NOT NULL,
    leverage            INTEGER     NOT NULL,
    margin              NUMERIC     NOT NULL,
    unrealized_pnl      NUMERIC     NOT NULL DEFAULT 0,
    realized_pnl        NUMERIC     NOT NULL DEFAULT 0,
    roe                 NUMERIC     NOT NULL DEFAULT 0,
    strategy_id         TEXT        NOT NULL,
    signal_id           TEXT        NOT NULL,
    opened_at           TIMESTAMPTZ NOT NULL,
    closed_at           TIMESTAMPTZ,
    updated_at          TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_positions_status      ON positions (status, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_positions_strategy_id ON positions (strategy_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_positions_symbol      ON positions (symbol, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_positions_opened_at   ON positions (opened_at DESC);
