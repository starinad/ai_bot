CREATE TABLE IF NOT EXISTS backtest_results (
    id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id          TEXT        NOT NULL UNIQUE,
    strategy_ids    TEXT[]      NOT NULL,
    symbols         TEXT[]      NOT NULL,
    interval        TEXT        NOT NULL,
    start_time      TIMESTAMPTZ NOT NULL,
    end_time        TIMESTAMPTZ NOT NULL,
    initial_capital NUMERIC     NOT NULL,
    final_capital   NUMERIC     NOT NULL,
    net_pnl         NUMERIC     NOT NULL,
    total_trades    INTEGER     NOT NULL,
    win_rate        NUMERIC     NOT NULL,
    sharpe_ratio    NUMERIC     NOT NULL,
    sortino_ratio   NUMERIC     NOT NULL,
    max_drawdown    NUMERIC     NOT NULL,
    profit_factor   NUMERIC     NOT NULL,
    cagr            NUMERIC     NOT NULL,
    parameters      JSONB       NOT NULL,
    equity_curve    JSONB       NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_backtest_created_at ON backtest_results (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_backtest_sharpe     ON backtest_results (sharpe_ratio DESC);
