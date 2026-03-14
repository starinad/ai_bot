-- ── Extend backtest_results ───────────────────────────────────────────────────
-- Add full metrics JSONB and remaining scalar metrics missing from 005.

ALTER TABLE backtest_results
    ADD COLUMN IF NOT EXISTS expectancy          NUMERIC NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS calmar_ratio        NUMERIC NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS annualized_vol      NUMERIC NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS total_return        NUMERIC NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS max_drawdown_usdt   NUMERIC NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS liquidations        INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS total_funding_paid  NUMERIC NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS full_metrics        JSONB;

-- ── Backtest Trades ───────────────────────────────────────────────────────────
-- Individual trade records from a backtest run — allows querying / filtering
-- trades per run without deserialising the entire equity_curve JSONB blob.

CREATE TABLE IF NOT EXISTS backtest_trades (
    id               TEXT        NOT NULL,
    run_id           TEXT        NOT NULL REFERENCES backtest_results (run_id) ON DELETE CASCADE,
    symbol           TEXT        NOT NULL,
    side             TEXT        NOT NULL,  -- LONG | SHORT
    entry_price      NUMERIC     NOT NULL,
    exit_price       NUMERIC     NOT NULL,
    qty              NUMERIC     NOT NULL,
    leverage         INTEGER     NOT NULL,
    margin           NUMERIC     NOT NULL,
    stop_loss        NUMERIC     NOT NULL,
    take_profit      NUMERIC     NOT NULL,
    gross_pnl        NUMERIC     NOT NULL,
    fees             NUMERIC     NOT NULL,
    funding_paid     NUMERIC     NOT NULL DEFAULT 0,
    slippage         NUMERIC     NOT NULL DEFAULT 0,
    net_pnl          NUMERIC     NOT NULL,
    exit_reason      TEXT        NOT NULL,  -- SL | TP | SIGNAL | LIQUIDATION | FORCED_CLOSE
    open_time        TIMESTAMPTZ NOT NULL,
    close_time       TIMESTAMPTZ NOT NULL,
    hold_duration_ms BIGINT      NOT NULL,
    strategy_id      TEXT        NOT NULL,
    signal_id        TEXT        NOT NULL,
    PRIMARY KEY (run_id, id)
);

CREATE INDEX IF NOT EXISTS idx_bt_trades_run_id     ON backtest_trades (run_id);
CREATE INDEX IF NOT EXISTS idx_bt_trades_strategy   ON backtest_trades (strategy_id);
CREATE INDEX IF NOT EXISTS idx_bt_trades_symbol     ON backtest_trades (symbol, run_id);
CREATE INDEX IF NOT EXISTS idx_bt_trades_net_pnl    ON backtest_trades (run_id, net_pnl DESC);
