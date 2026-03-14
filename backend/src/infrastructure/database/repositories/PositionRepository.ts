import { DatabaseClient } from '../DatabaseClient.js';
import { Position }        from '../../../core/types/position.types.js';
import { createLogger }    from '../../../utils/logger.js';

const logger = createLogger('PositionRepository');

export interface PositionFilter {
  status?:     'OPEN' | 'CLOSED' | 'LIQUIDATED';
  strategyId?: string;
  symbol?:     string;
  from?:       number;
  to?:         number;
  limit?:      number;
  offset?:     number;
}

interface PositionRow {
  id:                 string;
  symbol:             string;
  side:               string;
  status:             string;
  size:               string;
  entry_price:        string;
  mark_price:         string;
  liquidation_price:  string;
  leverage:           number;
  margin:             string;
  unrealized_pnl:     string;
  realized_pnl:       string;
  roe:                string;
  strategy_id:        string;
  signal_id:          string;
  opened_at:          Date;
  closed_at:          Date | null;
  updated_at:         Date;
}

function rowToPosition(r: PositionRow): Position {
  return {
    id:               r.id,
    symbol:           r.symbol,
    side:             r.side as Position['side'],
    status:           r.status as Position['status'],
    size:             r.size,
    entryPrice:       r.entry_price,
    markPrice:        r.mark_price,
    liquidationPrice: r.liquidation_price,
    leverage:         r.leverage,
    margin:           r.margin,
    unrealizedPnl:    r.unrealized_pnl,
    realizedPnl:      r.realized_pnl,
    roe:              r.roe,
    strategyId:       r.strategy_id,
    signalId:         r.signal_id,
    openedAt:         r.opened_at.getTime(),
    closedAt:         r.closed_at ? r.closed_at.getTime() : undefined,
    updatedAt:        r.updated_at.getTime(),
  };
}

export class PositionRepository {
  private readonly db: DatabaseClient;

  constructor(db?: DatabaseClient) {
    this.db = db ?? DatabaseClient.getInstance();
  }

  /** Insert or update a position by id. */
  async upsert(pos: Position): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO positions
           (id, symbol, side, status, size, entry_price, mark_price,
            liquidation_price, leverage, margin, unrealized_pnl, realized_pnl,
            roe, strategy_id, signal_id, opened_at, closed_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         ON CONFLICT (id) DO UPDATE SET
           status            = EXCLUDED.status,
           size              = EXCLUDED.size,
           mark_price        = EXCLUDED.mark_price,
           liquidation_price = EXCLUDED.liquidation_price,
           unrealized_pnl    = EXCLUDED.unrealized_pnl,
           realized_pnl      = EXCLUDED.realized_pnl,
           roe               = EXCLUDED.roe,
           closed_at         = EXCLUDED.closed_at,
           updated_at        = EXCLUDED.updated_at`,
        [
          pos.id, pos.symbol, pos.side, pos.status,
          pos.size, pos.entryPrice, pos.markPrice, pos.liquidationPrice,
          pos.leverage, pos.margin,
          pos.unrealizedPnl, pos.realizedPnl, pos.roe,
          pos.strategyId, pos.signalId,
          new Date(pos.openedAt),
          pos.closedAt ? new Date(pos.closedAt) : null,
          new Date(pos.updatedAt),
        ],
      );
    } catch (err) {
      logger.error('Failed to upsert position', { positionId: pos.id, error: (err as Error).message });
      throw err;
    }
  }

  async findById(id: string): Promise<Position | null> {
    const { rows } = await this.db.query<PositionRow>(
      'SELECT * FROM positions WHERE id = $1',
      [id],
    );
    return rows[0] ? rowToPosition(rows[0]) : null;
  }

  async findOpen(): Promise<Position[]> {
    const { rows } = await this.db.query<PositionRow>(
      `SELECT * FROM positions WHERE status = 'OPEN' ORDER BY opened_at DESC`,
    );
    return rows.map(rowToPosition);
  }

  async findByFilter(filter: PositionFilter = {}): Promise<Position[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let i = 1;

    if (filter.status)     { conditions.push(`status = $${i++}`);      params.push(filter.status); }
    if (filter.strategyId) { conditions.push(`strategy_id = $${i++}`); params.push(filter.strategyId); }
    if (filter.symbol)     { conditions.push(`symbol = $${i++}`);      params.push(filter.symbol); }
    if (filter.from)       { conditions.push(`opened_at >= $${i++}`);  params.push(new Date(filter.from)); }
    if (filter.to)         { conditions.push(`opened_at <= $${i++}`);  params.push(new Date(filter.to)); }

    const where  = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit  = `LIMIT  ${filter.limit  ?? 200}`;
    const offset = `OFFSET ${filter.offset ?? 0}`;

    const { rows } = await this.db.query<PositionRow>(
      `SELECT * FROM positions ${where} ORDER BY opened_at DESC ${limit} ${offset}`,
      params,
    );
    return rows.map(rowToPosition);
  }

  async countOpen(): Promise<number> {
    const { rows } = await this.db.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM positions WHERE status = 'OPEN'`,
    );
    return parseInt(rows[0]?.count ?? '0', 10);
  }
}
