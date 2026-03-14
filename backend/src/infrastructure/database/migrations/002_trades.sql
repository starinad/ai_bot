CREATE TABLE IF NOT EXISTS trades (
    id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    position_id         UUID        NOT NULL,
    order_id            TEXT        NOT NULL,
    symbol              TEXT        NOT NULL,
    strategy_id         TEXT        NOT NULL,
    signal_id           TEXT        NOT NULL,
    side                TEXT        NOT NULL,
    qty                 NUMERIC     NOT NULL,
    entry_price         NUMERIC     NOT NULL,
    exit_price          NUMERIC     NOT NULL,
    realized_pnl        NUMERIC     NOT NULL,
    fees                NUMERIC     NOT NULL,
    net_pnl             NUMERIC     NOT NULL,
    hold_duration_ms    BIGINT      NOT NULL,
    opened_at           TIMESTAMPTZ NOT NULL,
    closed_at           TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trades_strategy_id ON trades (strategy_id);
CREATE INDEX IF NOT EXISTS idx_trades_closed_at   ON trades (closed_at DESC);
CREATE INDEX IF NOT EXISTS idx_trades_symbol      ON trades (symbol, closed_at DESC);
