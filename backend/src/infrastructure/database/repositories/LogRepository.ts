/**
 * LogRepository — dual-purpose module:
 *
 * 1. DatabaseTransport: a Winston Transport that writes log records to the
 *    `logs` table asynchronously (fire-and-forget; errors are suppressed to
 *    avoid log-induced crashes).
 *
 * 2. LogRepository: query interface for fetching stored log entries, useful
 *    for the monitoring API and admin UI.
 */

import TransportStream from 'winston-transport';
import { DatabaseClient } from '../DatabaseClient.js';

// ── Log model ─────────────────────────────────────────────────────────────────

export interface LogEntry {
  id:        number;
  timestamp: number;
  level:     string;
  component: string | null;
  message:   string;
  meta:      Record<string, unknown> | null;
}

export interface LogFilter {
  level?:      string;
  component?:  string;
  from?:       number;
  to?:         number;
  search?:     string;   // Full-text search in message
  limit?:      number;
  offset?:     number;
}

interface LogRow {
  id:        number;
  timestamp: Date;
  level:     string;
  component: string | null;
  message:   string;
  meta:      Record<string, unknown> | null;
}

function rowToEntry(r: LogRow): LogEntry {
  return {
    id:        r.id,
    timestamp: r.timestamp.getTime(),
    level:     r.level,
    component: r.component,
    message:   r.message,
    meta:      r.meta,
  };
}

// ── Winston transport ─────────────────────────────────────────────────────────

export interface DatabaseTransportOptions {
  db?: DatabaseClient;
  /** Minimum Winston level to persist. Default: 'info' */
  level?: string;
}

export class DatabaseTransport extends TransportStream {
  private readonly db: DatabaseClient;

  constructor(opts: DatabaseTransportOptions = {}) {
    super({ level: opts.level ?? 'info' });
    this.db = opts.db ?? DatabaseClient.getInstance();
  }

  log(info: Record<string, unknown>, callback: () => void): void {
    // Call callback immediately — we don't block the logger on DB writes
    setImmediate(callback);

    const { level, message, component, ...rest } = info;

    // Strip Winston internal symbols from meta
    const meta: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) {
      if (typeof k === 'string' && !k.startsWith(Symbol.toPrimitive.toString())) {
        meta[k] = v;
      }
    }

    this.db
      .query(
        `INSERT INTO logs (level, component, message, meta)
         VALUES ($1, $2, $3, $4)`,
        [
          String(level ?? 'info'),
          component ? String(component) : null,
          String(message ?? ''),
          Object.keys(meta).length ? JSON.stringify(meta) : null,
        ],
      )
      .catch(() => {
        // Suppress — we must never throw from a transport
      });
  }
}

// ── Query repository ──────────────────────────────────────────────────────────

export class LogRepository {
  private readonly db: DatabaseClient;

  constructor(db?: DatabaseClient) {
    this.db = db ?? DatabaseClient.getInstance();
  }

  async findByFilter(filter: LogFilter = {}): Promise<LogEntry[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let i = 1;

    if (filter.level)     { conditions.push(`level = $${i++}`);            params.push(filter.level); }
    if (filter.component) { conditions.push(`component = $${i++}`);        params.push(filter.component); }
    if (filter.from)      { conditions.push(`timestamp >= $${i++}`);       params.push(new Date(filter.from)); }
    if (filter.to)        { conditions.push(`timestamp <= $${i++}`);       params.push(new Date(filter.to)); }
    if (filter.search)    { conditions.push(`message ILIKE $${i++}`);      params.push(`%${filter.search}%`); }

    const where  = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit  = `LIMIT  ${filter.limit  ?? 200}`;
    const offset = `OFFSET ${filter.offset ?? 0}`;

    const { rows } = await this.db.query<LogRow>(
      `SELECT * FROM logs ${where} ORDER BY timestamp DESC ${limit} ${offset}`,
      params,
    );
    return rows.map(rowToEntry);
  }

  async countByLevel(from: number, to: number): Promise<Record<string, number>> {
    const { rows } = await this.db.query<{ level: string; count: string }>(
      `SELECT level, COUNT(*) AS count
       FROM logs
       WHERE timestamp BETWEEN $1 AND $2
       GROUP BY level`,
      [new Date(from), new Date(to)],
    );
    const result: Record<string, number> = {};
    for (const r of rows) result[r.level] = parseInt(r.count, 10);
    return result;
  }

  /** Delete log entries older than `olderThanMs` milliseconds. */
  async purge(olderThanMs: number): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanMs);
    const { rowCount } = await this.db.query(
      'DELETE FROM logs WHERE timestamp < $1',
      [cutoff],
    );
    return rowCount ?? 0;
  }
}
