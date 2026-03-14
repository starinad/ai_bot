-- ── Application Logs ──────────────────────────────────────────────────────────
-- Structured log records written by the DatabaseTransport Winston transport.
-- Separate from event_audit_log (which captures event envelope hashes).

CREATE TABLE IF NOT EXISTS logs (
    id          BIGSERIAL   PRIMARY KEY,
    timestamp   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    level       TEXT        NOT NULL,   -- error | warn | info | debug
    component   TEXT,                   -- createLogger() component name
    message     TEXT        NOT NULL,
    meta        JSONB
);

CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_logs_level     ON logs (level, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_logs_component ON logs (component, timestamp DESC);

-- Optional: auto-purge logs older than 30 days (requires pg_cron or TimescaleDB).
-- If TimescaleDB is installed, convert to hypertable for efficient range queries.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_extension WHERE extname = 'timescaledb'
    ) THEN
        PERFORM create_hypertable('logs', 'timestamp', if_not_exists => TRUE);
        PERFORM add_retention_policy('logs', INTERVAL '30 days', if_not_exists => TRUE);
    END IF;
EXCEPTION WHEN OTHERS THEN
    -- TimescaleDB not available; plain PostgreSQL table is used.
    NULL;
END;
$$;
