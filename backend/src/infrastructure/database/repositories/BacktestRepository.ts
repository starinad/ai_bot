import { DatabaseClient }  from '../DatabaseClient.js';
import { createLogger }     from '../../../utils/logger.js';
import {
  BacktestResult,
  BacktestMetrics,
  BacktestTrade,
} from '../../../backtest/BacktestEngine.js';

const logger = createLogger('BacktestRepository');

/** Lightweight summary returned in list queries (no trades / equity curve). */
export interface BacktestSummary {
  runId:          string;
  strategyIds:    string[];
  symbols:        string[];
  interval:       string;
  startTime:      number;
  endTime:        number;
  initialCapital: number;
  finalCapital:   number;
  netPnl:         number;
  totalReturn:    number;
  totalTrades:    number;
  winRate:        number;
  sharpeRatio:    number;
  sortinoRatio:   number;
  maxDrawdown:    number;
  profitFactor:   number;
  calmarRatio:    number;
  cagr:           number;
  createdAt:      number;
}

interface BacktestRow {
  run_id:              string;
  strategy_ids:        string[];
  symbols:             string[];
  interval:            string;
  start_time:          Date;
  end_time:            Date;
  initial_capital:     string;
  final_capital:       string;
  net_pnl:             string;
  total_trades:        number;
  win_rate:            string;
  sharpe_ratio:        string;
  sortino_ratio:       string;
  max_drawdown:        string;
  profit_factor:       string;
  cagr:                string;
  expectancy:          string;
  calmar_ratio:        string;
  annualized_vol:      string;
  total_return:        string;
  max_drawdown_usdt:   string;
  liquidations:        number;
  total_funding_paid:  string;
  full_metrics:        BacktestMetrics | null;
  parameters:          Record<string, unknown>;
  equity_curve:        Array<{ timestamp: number; equity: number; drawdown: number }>;
  created_at:          Date;
}

interface BacktestTradeRow {
  id:               string;
  run_id:           string;
  symbol:           string;
  side:             string;
  entry_price:      string;
  exit_price:       string;
  qty:              string;
  leverage:         number;
  margin:           string;
  stop_loss:        string;
  take_profit:      string;
  gross_pnl:        string;
  fees:             string;
  funding_paid:     string;
  slippage:         string;
  net_pnl:          string;
  exit_reason:      string;
  open_time:        Date;
  close_time:       Date;
  hold_duration_ms: string;
  strategy_id:      string;
  signal_id:        string;
}

function rowToSummary(r: BacktestRow): BacktestSummary {
  return {
    runId:          r.run_id,
    strategyIds:    r.strategy_ids,
    symbols:        r.symbols,
    interval:       r.interval,
    startTime:      r.start_time.getTime(),
    endTime:        r.end_time.getTime(),
    initialCapital: parseFloat(r.initial_capital),
    finalCapital:   parseFloat(r.final_capital),
    netPnl:         parseFloat(r.net_pnl),
    totalReturn:    parseFloat(r.total_return),
    totalTrades:    r.total_trades,
    winRate:        parseFloat(r.win_rate),
    sharpeRatio:    parseFloat(r.sharpe_ratio),
    sortinoRatio:   parseFloat(r.sortino_ratio),
    maxDrawdown:    parseFloat(r.max_drawdown),
    profitFactor:   parseFloat(r.profit_factor),
    calmarRatio:    parseFloat(r.calmar_ratio),
    cagr:           parseFloat(r.cagr),
    createdAt:      r.created_at.getTime(),
  };
}

function tradeRowToTrade(r: BacktestTradeRow): BacktestTrade {
  return {
    id:             r.id,
    symbol:         r.symbol,
    side:           r.side as 'LONG' | 'SHORT',
    entryPrice:     parseFloat(r.entry_price),
    exitPrice:      parseFloat(r.exit_price),
    qty:            parseFloat(r.qty),
    leverage:       r.leverage,
    margin:         parseFloat(r.margin),
    stopLoss:       parseFloat(r.stop_loss),
    takeProfit:     parseFloat(r.take_profit),
    grossPnl:       parseFloat(r.gross_pnl),
    fees:           parseFloat(r.fees),
    fundingPaid:    parseFloat(r.funding_paid),
    slippage:       parseFloat(r.slippage),
    netPnl:         parseFloat(r.net_pnl),
    pnl:            parseFloat(r.gross_pnl),   // backward-compat alias
    exitReason:     r.exit_reason as BacktestTrade['exitReason'],
    openTime:       r.open_time.getTime(),
    closeTime:      r.close_time.getTime(),
    holdDurationMs: Number(r.hold_duration_ms),
    strategyId:     r.strategy_id,
    signalId:       r.signal_id,
  };
}

export class BacktestRepository {
  private readonly db: DatabaseClient;

  constructor(db?: DatabaseClient) {
    this.db = db ?? DatabaseClient.getInstance();
  }

  async insert(result: BacktestResult): Promise<void> {
    const { config, metrics, trades, equityCurve, runId } = result;

    try {
      await this.db.transaction(async (client) => {
        // ── Main result row ───────────────────────────────────────────────
        await client.query(
          `INSERT INTO backtest_results
             (run_id, strategy_ids, symbols, interval, start_time, end_time,
              initial_capital, final_capital, net_pnl, total_trades, win_rate,
              sharpe_ratio, sortino_ratio, max_drawdown, profit_factor, cagr,
              expectancy, calmar_ratio, annualized_vol, total_return,
              max_drawdown_usdt, liquidations, total_funding_paid,
              full_metrics, parameters, equity_curve)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
                   $17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
           ON CONFLICT (run_id) DO NOTHING`,
          [
            runId,
            config.strategyConfigs.map((s: { id: string }) => s.id),
            config.symbols,
            config.interval,
            new Date(config.startTime),
            new Date(config.endTime),
            config.initialCapital,
            metrics.finalCapital,
            metrics.netPnl,
            metrics.totalTrades,
            metrics.winRate,
            metrics.sharpeRatio,
            metrics.sortinoRatio,
            metrics.maxDrawdown,
            metrics.profitFactor,
            metrics.cagr,
            metrics.expectancy,
            metrics.calmarRatio,
            metrics.annualizedVolatility,
            metrics.totalReturn,
            metrics.maxDrawdownUsdt,
            metrics.liquidations,
            metrics.totalFundingPaid,
            JSON.stringify(metrics),
            JSON.stringify(config.strategyConfigs.map((s: { parameters: unknown }) => s.parameters)),
            JSON.stringify(equityCurve),
          ],
        );

        // ── Individual trades ─────────────────────────────────────────────
        if (trades.length > 0) {
          // Batch insert in chunks of 100 to avoid huge parameter lists
          const CHUNK = 100;
          for (let i = 0; i < trades.length; i += CHUNK) {
            const chunk = trades.slice(i, i + CHUNK);
            const placeholders = chunk.map((_: BacktestTrade, j: number) => {
              const base = j * 21;
              return `($${base+1},$${base+2},$${base+3},$${base+4},$${base+5},$${base+6},$${base+7},$${base+8},$${base+9},$${base+10},$${base+11},$${base+12},$${base+13},$${base+14},$${base+15},$${base+16},$${base+17},$${base+18},$${base+19},$${base+20},$${base+21})`;
            }).join(',');

            const values: unknown[] = [];
            for (const t of chunk) {
              values.push(
                t.id, runId, t.symbol, t.side,
                t.entryPrice, t.exitPrice, t.qty, t.leverage, t.margin,
                t.stopLoss, t.takeProfit,
                t.grossPnl, t.fees, t.fundingPaid, t.slippage, t.netPnl,
                t.exitReason,
                new Date(t.openTime), new Date(t.closeTime), t.holdDurationMs,
                t.strategyId,
              );
            }

            await client.query(
              `INSERT INTO backtest_trades
                 (id, run_id, symbol, side, entry_price, exit_price, qty,
                  leverage, margin, stop_loss, take_profit,
                  gross_pnl, fees, funding_paid, slippage, net_pnl, exit_reason,
                  open_time, close_time, hold_duration_ms, strategy_id)
               VALUES ${placeholders}
               ON CONFLICT (run_id, id) DO NOTHING`,
              values,
            );
          }
        }
      });
    } catch (err) {
      logger.error('Failed to insert backtest result', { runId, error: (err as Error).message });
      throw err;
    }
  }

  async findByRunId(runId: string): Promise<BacktestResult | null> {
    const { rows } = await this.db.query<BacktestRow>(
      'SELECT * FROM backtest_results WHERE run_id = $1',
      [runId],
    );
    if (!rows[0]) return null;

    const summary = rows[0];
    const trades  = await this.findTrades(runId);

    // full_metrics contains the complete BacktestMetrics if present
    const metrics: BacktestMetrics = summary.full_metrics ?? ({
      totalTrades:          summary.total_trades,
      winningTrades:        0,
      losingTrades:         0,
      winRate:              parseFloat(summary.win_rate),
      totalPnl:             0,
      totalFees:            0,
      totalFundingPaid:     parseFloat(summary.total_funding_paid),
      totalSlippage:        0,
      netPnl:               parseFloat(summary.net_pnl),
      totalReturn:          parseFloat(summary.total_return),
      maxDrawdown:          parseFloat(summary.max_drawdown),
      maxDrawdownUsdt:      parseFloat(summary.max_drawdown_usdt),
      sharpeRatio:          parseFloat(summary.sharpe_ratio),
      sortinoRatio:         parseFloat(summary.sortino_ratio),
      calmarRatio:          parseFloat(summary.calmar_ratio),
      profitFactor:         parseFloat(summary.profit_factor),
      expectancy:           parseFloat(summary.expectancy),
      averageWin:           0,
      averageLoss:          0,
      largestWin:           0,
      largestLoss:          0,
      averageHoldDurationMs: 0,
      maxConsecutiveWins:   0,
      maxConsecutiveLosses: 0,
      liquidations:         summary.liquidations,
      cancelledByRisk:      0,
      finalCapital:         parseFloat(summary.final_capital),
      cagr:                 parseFloat(summary.cagr),
      annualizedVolatility: parseFloat(summary.annualized_vol),
    } as BacktestMetrics);

    return {
      runId,
      config:      summary.parameters as unknown as BacktestResult['config'],
      trades,
      metrics,
      equityCurve: summary.equity_curve,
    };
  }

  async list(limit = 50, offset = 0): Promise<BacktestSummary[]> {
    const { rows } = await this.db.query<BacktestRow>(
      `SELECT * FROM backtest_results ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset],
    );
    return rows.map(rowToSummary);
  }

  async findTrades(runId: string): Promise<BacktestTrade[]> {
    const { rows } = await this.db.query<BacktestTradeRow>(
      `SELECT * FROM backtest_trades WHERE run_id = $1 ORDER BY open_time`,
      [runId],
    );
    return rows.map(tradeRowToTrade);
  }

  async delete(runId: string): Promise<void> {
    // backtest_trades cascade-deleted via FK ON DELETE CASCADE
    await this.db.query('DELETE FROM backtest_results WHERE run_id = $1', [runId]);
  }

  async exists(runId: string): Promise<boolean> {
    const { rows } = await this.db.query<{ exists: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM backtest_results WHERE run_id = $1) AS exists',
      [runId],
    );
    return rows[0]?.exists ?? false;
  }
}
