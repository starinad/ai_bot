CREATE TABLE IF NOT EXISTS position_snapshots (
    time            TIMESTAMPTZ NOT NULL,
    position_id     UUID        NOT NULL,
    symbol          TEXT        NOT NULL,
    side            TEXT        NOT NULL,
    status          TEXT        NOT NULL,
    size            NUMERIC     NOT NULL,
    entry_price     NUMERIC     NOT NULL,
    mark_price      NUMERIC     NOT NULL,
    unrealized_pnl  NUMERIC     NOT NULL,
    realized_pnl    NUMERIC     NOT NULL,
    strategy_id     TEXT        NOT NULL
);

SELECT create_hypertable('position_snapshots', 'time', if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS idx_positions_id_time ON position_snapshots (position_id, time DESC);
