CREATE TABLE IF NOT EXISTS event_audit_log (
    time            TIMESTAMPTZ NOT NULL,
    event_type      TEXT        NOT NULL,
    source          TEXT        NOT NULL,
    correlation_id  UUID        NOT NULL,
    payload_hash    TEXT        NOT NULL,
    payload         JSONB       NOT NULL
);

SELECT create_hypertable('event_audit_log', 'time', if_not_exists => TRUE);

-- Retain audit log for 90 days
SELECT add_retention_policy('event_audit_log', INTERVAL '90 days', if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS idx_audit_event_type ON event_audit_log (event_type, time DESC);
CREATE INDEX IF NOT EXISTS idx_audit_correlation ON event_audit_log (correlation_id);
