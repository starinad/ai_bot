-- ── Performance Metrics ───────────────────────────────────────────────────────
-- One row per UTC calendar day, upserted from PortfolioSnapshot events.
-- Captures end-of-day (or latest intraday) aggregate portfolio state.

CREATE TABLE IF NOT EXISTS performance_metrics (
    id                   BIGSERIAL   PRIMARY KEY,
    date                 DATE        NOT NULL UNIQUE,  -- UTC calendar day
    -- Trade counts
    total_trades         INTEGER     NOT NULL DEFAULT 0,
    winning_trades       INTEGER     NOT NULL DEFAULT 0,
    losing_trades        INTEGER     NOT NULL DEFAULT 0,
    win_rate             NUMERIC     NOT NULL DEFAULT 0,
    -- PnL
    daily_realized_pnl   NUMERIC     NOT NULL DEFAULT 0,
    total_realized_pnl   NUMERIC     NOT NULL DEFAULT 0,
    total_fees           NUMERIC     NOT NULL DEFAULT 0,
    total_funding_paid   NUMERIC     NOT NULL DEFAULT 0,
    net_pnl              NUMERIC     NOT NULL DEFAULT 0,
    -- Ratios
    profit_factor        NUMERIC     NOT NULL DEFAULT 0,
    -- Balance
    wallet_balance       NUMERIC     NOT NULL DEFAULT 0,
    available_margin     NUMERIC     NOT NULL DEFAULT 0,
    used_margin          NUMERIC     NOT NULL DEFAULT 0,
    margin_ratio         NUMERIC     NOT NULL DEFAULT 0,
    -- Exposure
    open_positions       INTEGER     NOT NULL DEFAULT 0,
    total_exposure_usdt  NUMERIC     NOT NULL DEFAULT 0,
    total_unrealized_pnl NUMERIC     NOT NULL DEFAULT 0,
    -- Drawdown
    drawdown_pct         NUMERIC     NOT NULL DEFAULT 0,
    snapshot_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_perf_date ON performance_metrics (date DESC);
