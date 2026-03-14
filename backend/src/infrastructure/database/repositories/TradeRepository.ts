import { DatabaseClient } from '../DatabaseClient.js';
import { TradeRecord }    from '../../../core/types/account.types.js';
import { createLogger }   from '../../../utils/logger.js';

const logger = createLogger('TradeRepository');

export interface TradeFilter {
  strategyId?: string;
  symbol?: string;
  from?: number;    // Unix ms
  to?: number;      // Unix ms
  limit?: number;
  offset?: number;
}

// ── Row shape returned by PostgreSQL ─────────────────────────────────────────

interface TradeRow {
  id:               string;
  position_id:      string;
  order_id:         string;
  symbol:           string;
  strategy_id:      string;
  signal_id:        string;
  side:             string;
  qty:              string;
  entry_price:      string;
  exit_price:       string;
  realized_pnl:     string;
  fees:             string;
  net_pnl:          string;
  hold_duration_ms: string;
  opened_at:        Date;
  closed_at:        Date;
}

function rowToRecord(r: TradeRow): TradeRecord {
  return {
    id:             r.id,
    positionId:     r.position_id,
    orderId:        r.order_id,
    symbol:         r.symbol,
    strategyId:     r.strategy_id,
    signalId:       r.signal_id,
    side:           r.side as 'BUY' | 'SELL',
    qty:            r.qty,
    entryPrice:     r.entry_price,
    exitPrice:      r.exit_price,
    realizedPnl:    r.realized_pnl,
    fees:           r.fees,
    netPnl:         r.net_pnl,
    holdDurationMs: Number(r.hold_duration_ms),
    openedAt:       r.opened_at.getTime(),
    closedAt:       r.closed_at.getTime(),
  };
}

export class TradeRepository {
  private readonly db: DatabaseClient;

  constructor(db?: DatabaseClient) {
    this.db = db ?? DatabaseClient.getInstance();
  }

  async insert(trade: TradeRecord): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO trades
           (id, position_id, order_id, symbol, strategy_id, signal_id, side,
            qty, entry_price, exit_price, realized_pnl, fees, net_pnl,
            hold_duration_ms, opened_at, closed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (id) DO NOTHING`,
        [
          trade.id, trade.positionId, trade.orderId, trade.symbol,
          trade.strategyId, trade.signalId, trade.side,
          trade.qty, trade.entryPrice, trade.exitPrice,
          trade.realizedPnl, trade.fees, trade.netPnl,
          trade.holdDurationMs,
          new Date(trade.openedAt), new Date(trade.closedAt),
        ],
      );
    } catch (err) {
      logger.error('Failed to insert trade', { tradeId: trade.id, error: (err as Error).message });
      throw err;
    }
  }

  async findById(id: string): Promise<TradeRecord | null> {
    const { rows } = await this.db.query<TradeRow>(
      'SELECT * FROM trades WHERE id = $1',
      [id],
    );
    return rows[0] ? rowToRecord(rows[0]) : null;
  }

  async findByFilter(filter: TradeFilter = {}): Promise<TradeRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let i = 1;

    if (filter.strategyId) { conditions.push(`strategy_id = $${i++}`); params.push(filter.strategyId); }
    if (filter.symbol)     { conditions.push(`symbol = $${i++}`);      params.push(filter.symbol); }
    if (filter.from)       { conditions.push(`closed_at >= $${i++}`);  params.push(new Date(filter.from)); }
    if (filter.to)         { conditions.push(`closed_at <= $${i++}`);  params.push(new Date(filter.to)); }

    const where  = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit  = `LIMIT  ${filter.limit  ?? 500}`;
    const offset = `OFFSET ${filter.offset ?? 0}`;

    const { rows } = await this.db.query<TradeRow>(
      `SELECT * FROM trades ${where} ORDER BY closed_at DESC ${limit} ${offset}`,
      params,
    );
    return rows.map(rowToRecord);
  }

  async countByFilter(filter: TradeFilter = {}): Promise<number> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let i = 1;

    if (filter.strategyId) { conditions.push(`strategy_id = $${i++}`); params.push(filter.strategyId); }
    if (filter.symbol)     { conditions.push(`symbol = $${i++}`);      params.push(filter.symbol); }
    if (filter.from)       { conditions.push(`closed_at >= $${i++}`);  params.push(new Date(filter.from)); }
    if (filter.to)         { conditions.push(`closed_at <= $${i++}`);  params.push(new Date(filter.to)); }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await this.db.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM trades ${where}`,
      params,
    );
    return parseInt(rows[0]?.count ?? '0', 10);
  }

  /** Aggregate realised PnL grouped by strategy for a date range. */
  async aggregateByStrategy(from: number, to: number): Promise<
    Array<{ strategyId: string; totalTrades: number; netPnl: string; winRate: number }>
  > {
    const { rows } = await this.db.query<{
      strategy_id: string;
      total_trades: string;
      net_pnl: string;
      winning: string;
    }>(
      `SELECT
         strategy_id,
         COUNT(*)                                      AS total_trades,
         SUM(net_pnl)::TEXT                            AS net_pnl,
         COUNT(*) FILTER (WHERE net_pnl > 0)::TEXT     AS winning
       FROM trades
       WHERE closed_at BETWEEN $1 AND $2
       GROUP BY strategy_id
       ORDER BY SUM(net_pnl) DESC`,
      [new Date(from), new Date(to)],
    );

    return rows.map(r => ({
      strategyId:  r.strategy_id,
      totalTrades: parseInt(r.total_trades, 10),
      netPnl:      r.net_pnl,
      winRate:     parseInt(r.total_trades, 10) > 0
        ? parseInt(r.winning, 10) / parseInt(r.total_trades, 10)
        : 0,
    }));
  }
}
