import { DatabaseClient }   from '../DatabaseClient.js';
import { PortfolioSnapshot } from '../../../core/types/account.types.js';
import { createLogger }      from '../../../utils/logger.js';

const logger = createLogger('PerformanceRepository');

/** One row per UTC calendar day. */
export interface DailyPerformance {
  date:               string;   // 'YYYY-MM-DD'
  totalTrades:        number;
  winningTrades:      number;
  losingTrades:       number;
  winRate:            number;
  dailyRealizedPnl:   number;
  totalRealizedPnl:   number;
  totalFees:          number;
  totalFundingPaid:   number;
  netPnl:             number;
  profitFactor:       number;
  walletBalance:      number;
  availableMargin:    number;
  usedMargin:         number;
  marginRatio:        number;
  openPositions:      number;
  totalExposureUsdt:  number;
  totalUnrealizedPnl: number;
  drawdownPct:        number;
  snapshotAt:         number;   // Unix ms of last update
}

interface PerformanceRow {
  date:                 string;
  total_trades:         number;
  winning_trades:       number;
  losing_trades:        number;
  win_rate:             string;
  daily_realized_pnl:   string;
  total_realized_pnl:   string;
  total_fees:           string;
  total_funding_paid:   string;
  net_pnl:              string;
  profit_factor:        string;
  wallet_balance:       string;
  available_margin:     string;
  used_margin:          string;
  margin_ratio:         string;
  open_positions:       number;
  total_exposure_usdt:  string;
  total_unrealized_pnl: string;
  drawdown_pct:         string;
  snapshot_at:          Date;
}

function rowToPerf(r: PerformanceRow): DailyPerformance {
  return {
    date:               r.date,
    totalTrades:        r.total_trades,
    winningTrades:      r.winning_trades,
    losingTrades:       r.losing_trades,
    winRate:            parseFloat(r.win_rate),
    dailyRealizedPnl:   parseFloat(r.daily_realized_pnl),
    totalRealizedPnl:   parseFloat(r.total_realized_pnl),
    totalFees:          parseFloat(r.total_fees),
    totalFundingPaid:   parseFloat(r.total_funding_paid),
    netPnl:             parseFloat(r.net_pnl),
    profitFactor:       parseFloat(r.profit_factor),
    walletBalance:      parseFloat(r.wallet_balance),
    availableMargin:    parseFloat(r.available_margin),
    usedMargin:         parseFloat(r.used_margin),
    marginRatio:        parseFloat(r.margin_ratio),
    openPositions:      r.open_positions,
    totalExposureUsdt:  parseFloat(r.total_exposure_usdt),
    totalUnrealizedPnl: parseFloat(r.total_unrealized_pnl),
    drawdownPct:        parseFloat(r.drawdown_pct),
    snapshotAt:         r.snapshot_at.getTime(),
  };
}

export class PerformanceRepository {
  private readonly db: DatabaseClient;

  constructor(db?: DatabaseClient) {
    this.db = db ?? DatabaseClient.getInstance();
  }

  /**
   * Upsert a daily performance record from a PortfolioSnapshot.
   * The date is derived from the snapshot timestamp (UTC).
   */
  async upsertFromSnapshot(
    snapshot:         PortfolioSnapshot,
    dailyRealizedPnl: number,
    totalRealizedPnl: number,
    totalFees:        number,
    totalFundingPaid: number,
    winningTrades:    number,
    losingTrades:     number,
    drawdownPct:      number,
  ): Promise<void> {
    const date = new Date(snapshot.timestamp).toISOString().slice(0, 10);

    try {
      await this.db.query(
        `INSERT INTO performance_metrics
           (date, total_trades, winning_trades, losing_trades, win_rate,
            daily_realized_pnl, total_realized_pnl, total_fees,
            total_funding_paid, net_pnl, profit_factor,
            wallet_balance, available_margin, used_margin, margin_ratio,
            open_positions, total_exposure_usdt, total_unrealized_pnl,
            drawdown_pct, snapshot_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         ON CONFLICT (date) DO UPDATE SET
           total_trades         = EXCLUDED.total_trades,
           winning_trades       = EXCLUDED.winning_trades,
           losing_trades        = EXCLUDED.losing_trades,
           win_rate             = EXCLUDED.win_rate,
           daily_realized_pnl   = EXCLUDED.daily_realized_pnl,
           total_realized_pnl   = EXCLUDED.total_realized_pnl,
           total_fees           = EXCLUDED.total_fees,
           total_funding_paid   = EXCLUDED.total_funding_paid,
           net_pnl              = EXCLUDED.net_pnl,
           profit_factor        = EXCLUDED.profit_factor,
           wallet_balance       = EXCLUDED.wallet_balance,
           available_margin     = EXCLUDED.available_margin,
           used_margin          = EXCLUDED.used_margin,
           margin_ratio         = EXCLUDED.margin_ratio,
           open_positions       = EXCLUDED.open_positions,
           total_exposure_usdt  = EXCLUDED.total_exposure_usdt,
           total_unrealized_pnl = EXCLUDED.total_unrealized_pnl,
           drawdown_pct         = EXCLUDED.drawdown_pct,
           snapshot_at          = EXCLUDED.snapshot_at`,
        [
          date,
          snapshot.totalTrades,
          winningTrades,
          losingTrades,
          snapshot.winRate,
          dailyRealizedPnl,
          totalRealizedPnl,
          totalFees,
          totalFundingPaid,
          parseFloat(snapshot.totalRealizedPnl),
          snapshot.profitFactor,
          parseFloat(snapshot.walletBalance),
          parseFloat(snapshot.availableMargin),
          parseFloat(snapshot.usedMargin),
          parseFloat(snapshot.marginRatio),
          snapshot.openPositionsCount,
          parseFloat(snapshot.totalExposureUsdt),
          parseFloat(snapshot.totalUnrealizedPnl),
          drawdownPct,
          new Date(snapshot.timestamp),
        ],
      );
    } catch (err) {
      logger.error('Failed to upsert performance metrics', { date, error: (err as Error).message });
      throw err;
    }
  }

  async getLatest(): Promise<DailyPerformance | null> {
    const { rows } = await this.db.query<PerformanceRow>(
      'SELECT * FROM performance_metrics ORDER BY date DESC LIMIT 1',
    );
    return rows[0] ? rowToPerf(rows[0]) : null;
  }

  async getHistory(from: number, to: number): Promise<DailyPerformance[]> {
    const { rows } = await this.db.query<PerformanceRow>(
      `SELECT * FROM performance_metrics
       WHERE date BETWEEN $1 AND $2
       ORDER BY date ASC`,
      [
        new Date(from).toISOString().slice(0, 10),
        new Date(to).toISOString().slice(0, 10),
      ],
    );
    return rows.map(rowToPerf);
  }

  async getByDate(date: string): Promise<DailyPerformance | null> {
    const { rows } = await this.db.query<PerformanceRow>(
      'SELECT * FROM performance_metrics WHERE date = $1',
      [date],
    );
    return rows[0] ? rowToPerf(rows[0]) : null;
  }

  /** Cumulative PnL curve: one point per calendar day. */
  async equityCurve(from: number, to: number): Promise<Array<{ date: string; walletBalance: number; totalRealizedPnl: number }>> {
    const { rows } = await this.db.query<{
      date: string;
      wallet_balance: string;
      total_realized_pnl: string;
    }>(
      `SELECT date, wallet_balance, total_realized_pnl
       FROM performance_metrics
       WHERE date BETWEEN $1 AND $2
       ORDER BY date ASC`,
      [
        new Date(from).toISOString().slice(0, 10),
        new Date(to).toISOString().slice(0, 10),
      ],
    );
    return rows.map(r => ({
      date:             r.date,
      walletBalance:    parseFloat(r.wallet_balance),
      totalRealizedPnl: parseFloat(r.total_realized_pnl),
    }));
  }
}
