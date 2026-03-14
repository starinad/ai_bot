/**
 * MigrationRunner — applies SQL migration files in filename order.
 *
 * Tracks applied migrations in a `schema_migrations` table so each file
 * is executed exactly once.  Migrations run inside a transaction so a
 * partial failure leaves the schema unchanged.
 */

import fs   from 'node:fs';
import path from 'node:path';
import { DatabaseClient, TransactionClient } from './DatabaseClient.js';
import { createLogger }                       from '../../utils/logger.js';

const logger = createLogger('MigrationRunner');

export class MigrationRunner {
  private readonly db: DatabaseClient;
  private readonly migrationsDir: string;

  constructor(db?: DatabaseClient, migrationsDir?: string) {
    this.db = db ?? DatabaseClient.getInstance();
    // Default: src/infrastructure/database/migrations/ relative to cwd
    this.migrationsDir = migrationsDir
      ?? path.join(process.cwd(), 'src', 'infrastructure', 'database', 'migrations');
  }

  async run(): Promise<{ applied: string[]; skipped: string[] }> {
    await this.ensureMigrationsTable();

    const applied  = await this.getAppliedMigrations();
    const allFiles = this.getMigrationFiles();
    const pending  = allFiles.filter(f => !applied.has(f));
    const skipped  = allFiles.filter(f => applied.has(f));

    if (pending.length === 0) {
      logger.info('Database schema is up to date', { applied: applied.size });
      return { applied: [], skipped: Array.from(applied) };
    }

    logger.info(`Applying ${pending.length} pending migration(s)`, { pending });

    const appliedNow: string[] = [];
    for (const file of pending) {
      await this.applyMigration(file);
      appliedNow.push(file);
    }

    logger.info('All migrations applied', { count: appliedNow.length });
    return { applied: appliedNow, skipped };
  }

  // ── Private ──────────────────────────────────────────────────────────────

  private async ensureMigrationsTable(): Promise<void> {
    await this.db.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    TEXT        PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
  }

  private async getAppliedMigrations(): Promise<Set<string>> {
    const result = await this.db.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version',
    );
    return new Set(result.rows.map(r => r.version));
  }

  private getMigrationFiles(): string[] {
    if (!fs.existsSync(this.migrationsDir)) {
      logger.warn('Migrations directory not found', { dir: this.migrationsDir });
      return [];
    }
    return fs
      .readdirSync(this.migrationsDir)
      .filter(f => f.endsWith('.sql'))
      .sort();  // Lexicographic order — relies on numeric prefix (001_, 002_, …)
  }

  private async applyMigration(filename: string): Promise<void> {
    const filePath = path.join(this.migrationsDir, filename);
    const sql = fs.readFileSync(filePath, 'utf-8');

    logger.info(`Applying migration: ${filename}`);

    await this.db.transaction(async (client: TransactionClient) => {
      // Execute the full migration file as a single statement batch.
      // pg driver sends multi-statement strings to the server intact.
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version) VALUES ($1)',
        [filename],
      );
    });

    logger.info(`Migration applied: ${filename}`);
  }
}
