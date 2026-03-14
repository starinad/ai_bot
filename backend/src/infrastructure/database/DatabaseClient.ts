/**
 * DatabaseClient — singleton pg.Pool wrapper.
 *
 * Reads connection config from environment variables:
 *   DATABASE_URL        — full connection string (takes priority)
 *   PGHOST / PGPORT / PGDATABASE / PGUSER / PGPASSWORD — individual fields
 *   PGPOOL_MAX          — pool size (default: 10)
 */

import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('DatabaseClient');

export interface TransactionClient {
  query<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<R>>;
}

export class DatabaseClient {
  private readonly pool: Pool;
  private static instance: DatabaseClient | null = null;

  private constructor(pool: Pool) {
    this.pool = pool;
  }

  // ── Singleton factory ────────────────────────────────────────────────────

  static getInstance(): DatabaseClient {
    if (!DatabaseClient.instance) {
      const connectionString = process.env['DATABASE_URL'];

      const pool = new Pool(
        connectionString
          ? { connectionString, max: parseInt(process.env['PGPOOL_MAX'] ?? '10', 10) }
          : {
              host:     process.env['PGHOST']     ?? 'localhost',
              port:     parseInt(process.env['PGPORT'] ?? '5432', 10),
              database: process.env['PGDATABASE'] ?? 'trading',
              user:     process.env['PGUSER']     ?? 'postgres',
              password: process.env['PGPASSWORD'] ?? '',
              max:      parseInt(process.env['PGPOOL_MAX'] ?? '10', 10),
              idleTimeoutMillis:       30_000,
              connectionTimeoutMillis: 5_000,
              statement_timeout:       60_000,
            },
      );

      pool.on('error', (err: Error) => {
        logger.error('Unexpected pool error', { error: err.message, stack: err.stack });
      });

      pool.on('connect', () => {
        logger.debug('New pool connection established');
      });

      DatabaseClient.instance = new DatabaseClient(pool);
      logger.info('Database pool created', {
        host: process.env['PGHOST'] ?? 'localhost',
        database: process.env['PGDATABASE'] ?? 'trading',
        maxConnections: pool.options.max,
      });
    }

    return DatabaseClient.instance;
  }

  // ── Query API ────────────────────────────────────────────────────────────

  async query<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<R>> {
    const start = Date.now();
    try {
      const result = await this.pool.query<R>(sql, params);
      const ms = Date.now() - start;
      if (ms > 500) {
        logger.warn('Slow query detected', { ms, sql: sql.slice(0, 200) });
      }
      return result;
    } catch (err) {
      const ms = Date.now() - start;
      logger.error('Query failed', {
        ms,
        sql: sql.slice(0, 200),
        params: params?.slice(0, 10),
        error: (err as Error).message,
      });
      throw err;
    }
  }

  /**
   * Execute a set of statements within a single serialisable transaction.
   * The callback receives a thin client wrapper; on error the transaction is
   * rolled back automatically.
   */
  async transaction<T>(fn: (client: TransactionClient) => Promise<T>): Promise<T> {
    const client: PoolClient = await this.pool.connect();
    await client.query('BEGIN');
    try {
      const result = await fn({
        query: <R extends QueryResultRow>(sql: string, params?: unknown[]) =>
          client.query<R>(sql, params),
      });
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  async healthCheck(): Promise<{ healthy: boolean; latencyMs: number }> {
    const start = Date.now();
    try {
      await this.pool.query('SELECT 1');
      return { healthy: true, latencyMs: Date.now() - start };
    } catch {
      return { healthy: false, latencyMs: Date.now() - start };
    }
  }

  get stats() {
    return {
      total:   this.pool.totalCount,
      idle:    this.pool.idleCount,
      waiting: this.pool.waitingCount,
    };
  }

  async end(): Promise<void> {
    await this.pool.end();
    DatabaseClient.instance = null;
    logger.info('Database pool closed');
  }
}
