import { DatabaseClient }             from '../DatabaseClient.js';
import { Signal, SignalFilter, SignalStatus } from '../../../core/types/signal.types.js';
import { createLogger }               from '../../../utils/logger.js';

const logger = createLogger('SignalRepository');

interface SignalRow {
  id:               string;
  strategy_id:      string;
  symbol:           string;
  direction:        string;
  position_side:    string;
  strength:         string;
  entry_price:      string;
  stop_loss:        string;
  take_profit:      string;
  size_hint:        string;
  leverage:         number;
  reason:           string;
  indicators:       Record<string, number>;
  status:           string;
  rejection_reason: string | null;
  approved_size:    string | null;
  created_at:       Date;
  expires_at:       Date;
}

function rowToSignal(r: SignalRow): Signal {
  return {
    id:              r.id,
    strategyId:      r.strategy_id,
    symbol:          r.symbol,
    direction:       r.direction        as Signal['direction'],
    positionSide:    r.position_side    as Signal['positionSide'],
    strength:        r.strength         as Signal['strength'],
    entryPrice:      r.entry_price,
    stopLoss:        r.stop_loss,
    takeProfit:      r.take_profit,
    sizeHint:        r.size_hint,
    leverage:        r.leverage,
    reason:          r.reason,
    indicators:      r.indicators ?? {},
    status:          r.status           as Signal['status'],
    rejectionReason: r.rejection_reason ?? undefined,
    approvedSize:    r.approved_size    ?? undefined,
    createdAt:       r.created_at.getTime(),
    expiresAt:       r.expires_at.getTime(),
  };
}

export class SignalRepository {
  private readonly db: DatabaseClient;

  constructor(db?: DatabaseClient) {
    this.db = db ?? DatabaseClient.getInstance();
  }

  async insert(signal: Signal): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO signals
           (id, strategy_id, symbol, direction, position_side, strength,
            entry_price, stop_loss, take_profit, size_hint, leverage, reason,
            indicators, status, rejection_reason, approved_size,
            created_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         ON CONFLICT (id) DO NOTHING`,
        [
          signal.id, signal.strategyId, signal.symbol,
          signal.direction, signal.positionSide, signal.strength,
          signal.entryPrice, signal.stopLoss, signal.takeProfit,
          signal.sizeHint, signal.leverage, signal.reason,
          JSON.stringify(signal.indicators),
          signal.status,
          signal.rejectionReason ?? null,
          signal.approvedSize    ?? null,
          new Date(signal.createdAt), new Date(signal.expiresAt),
        ],
      );
    } catch (err) {
      logger.error('Failed to insert signal', { signalId: signal.id, error: (err as Error).message });
      throw err;
    }
  }

  async updateStatus(
    id: string,
    status: SignalStatus,
    options: { rejectionReason?: string; approvedSize?: string } = {},
  ): Promise<void> {
    await this.db.query(
      `UPDATE signals
       SET status           = $2,
           rejection_reason = COALESCE($3, rejection_reason),
           approved_size    = COALESCE($4, approved_size)
       WHERE id = $1`,
      [id, status, options.rejectionReason ?? null, options.approvedSize ?? null],
    );
  }

  async findById(id: string): Promise<Signal | null> {
    const { rows } = await this.db.query<SignalRow>(
      'SELECT * FROM signals WHERE id = $1',
      [id],
    );
    return rows[0] ? rowToSignal(rows[0]) : null;
  }

  async findByFilter(filter: SignalFilter = {}): Promise<Signal[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let i = 1;

    if (filter.strategyId) { conditions.push(`strategy_id = $${i++}`); params.push(filter.strategyId); }
    if (filter.symbol)     { conditions.push(`symbol = $${i++}`);      params.push(filter.symbol); }
    if (filter.direction)  { conditions.push(`direction = $${i++}`);   params.push(filter.direction); }
    if (filter.status)     { conditions.push(`status = $${i++}`);      params.push(filter.status); }
    if (filter.from)       { conditions.push(`created_at >= $${i++}`); params.push(new Date(filter.from)); }
    if (filter.to)         { conditions.push(`created_at <= $${i++}`); params.push(new Date(filter.to)); }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const { rows } = await this.db.query<SignalRow>(
      `SELECT * FROM signals ${where} ORDER BY created_at DESC LIMIT 500`,
      params,
    );
    return rows.map(rowToSignal);
  }

  /** Count signals grouped by status for a strategy in a time window. */
  async statusSummary(
    strategyId: string,
    from: number,
    to: number,
  ): Promise<Record<SignalStatus, number>> {
    const { rows } = await this.db.query<{ status: string; count: string }>(
      `SELECT status, COUNT(*) AS count
       FROM signals
       WHERE strategy_id = $1 AND created_at BETWEEN $2 AND $3
       GROUP BY status`,
      [strategyId, new Date(from), new Date(to)],
    );

    const summary: Record<string, number> = {
      PENDING: 0, APPROVED: 0, REJECTED: 0, EXECUTED: 0, EXPIRED: 0,
    };
    for (const r of rows) summary[r.status] = parseInt(r.count, 10);
    return summary as Record<SignalStatus, number>;
  }
}
