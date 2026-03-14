/**
 * PersistenceService — event-driven database writer.
 *
 * Subscribes to the global EventBus and persists incoming events to their
 * respective repository tables.  All writes are fire-and-forget with error
 * logging; a DB failure never disrupts the trading flow.
 *
 * Responsibilities:
 *   STRATEGY_SIGNAL      → SignalRepository.insert()
 *   RISK_APPROVAL        → SignalRepository.updateStatus()
 *   POSITION_OPENED      → PositionRepository.upsert()
 *   POSITION_UPDATED     → PositionRepository.upsert()
 *   POSITION_CLOSED      → PositionRepository.upsert()
 *   TRADE_RECORDED       → TradeRepository.insert()
 *   PORTFOLIO_SNAPSHOT   → PerformanceRepository.upsertFromSnapshot()
 *
 * Backtest results are written explicitly via persistBacktestResult().
 */

import { eventBus }             from '../../events/EventBus.js';
import { EVENT_TYPES }          from '../../events/event.constants.js';
import {
  StrategySignalEvent,
  RiskApprovalEvent,
  PositionOpenedEvent,
  PositionUpdatedEvent,
  PositionClosedEvent,
  TradeRecordedEvent,
  PortfolioSnapshotEvent,
} from '../../events/event.types.js';
import { TradeRepository }       from './repositories/TradeRepository.js';
import { PositionRepository }    from './repositories/PositionRepository.js';
import { SignalRepository }      from './repositories/SignalRepository.js';
import { BacktestRepository }    from './repositories/BacktestRepository.js';
import { PerformanceRepository } from './repositories/PerformanceRepository.js';
import { DatabaseClient }        from './DatabaseClient.js';
import { BacktestResult }        from '../../backtest/BacktestEngine.js';
import { createLogger }          from '../../utils/logger.js';

const logger = createLogger('PersistenceService');

// Extra portfolio state that PortfolioManager knows but the snapshot doesn't include
export interface PortfolioStats {
  dailyRealizedPnl:  number;
  totalRealizedPnl:  number;
  totalFees:         number;
  totalFundingPaid:  number;
  winningTrades:     number;
  losingTrades:      number;
  drawdownPct:       number;
}

export class PersistenceService {
  private readonly trades:      TradeRepository;
  private readonly positions:   PositionRepository;
  private readonly signals:     SignalRepository;
  private readonly backtests:   BacktestRepository;
  private readonly performance: PerformanceRepository;

  private started = false;

  constructor(db?: DatabaseClient) {
    this.trades      = new TradeRepository(db);
    this.positions   = new PositionRepository(db);
    this.signals     = new SignalRepository(db);
    this.backtests   = new BacktestRepository(db);
    this.performance = new PerformanceRepository(db);
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  start(): void {
    if (this.started) return;
    this.started = true;

    // ── Signals ─────────────────────────────────────────────────────────
    eventBus.subscribe<StrategySignalEvent>(
      EVENT_TYPES.STRATEGY_SIGNAL,
      async (event) => {
        try {
          await this.signals.insert(event.payload);
        } catch (err) {
          logger.error('Failed to persist signal', {
            signalId: event.payload.id,
            error: (err as Error).message,
          });
        }
      },
    );

    // ── Risk approval → update signal status ─────────────────────────────
    eventBus.subscribe<RiskApprovalEvent>(
      EVENT_TYPES.RISK_APPROVAL,
      async (event) => {
        const { signalId, status, reasons, approvedSize } = event.payload;
        const signalStatus = status === 'APPROVED' ? 'APPROVED' : 'REJECTED';
        try {
          await this.signals.updateStatus(signalId, signalStatus, {
            rejectionReason: reasons.join('; ') || undefined,
            approvedSize,
          });
        } catch (err) {
          logger.error('Failed to update signal status', {
            signalId,
            error: (err as Error).message,
          });
        }
      },
    );

    // ── Positions ────────────────────────────────────────────────────────
    const upsertPosition = async (
      event: PositionOpenedEvent | PositionUpdatedEvent | PositionClosedEvent,
    ) => {
      try {
        await this.positions.upsert(event.payload);
      } catch (err) {
        logger.error('Failed to persist position', {
          positionId: event.payload.id,
          error: (err as Error).message,
        });
      }
    };

    eventBus.subscribe<PositionOpenedEvent>(EVENT_TYPES.POSITION_OPENED,  upsertPosition);
    eventBus.subscribe<PositionUpdatedEvent>(EVENT_TYPES.POSITION_UPDATED, upsertPosition);
    eventBus.subscribe<PositionClosedEvent>(EVENT_TYPES.POSITION_CLOSED,  upsertPosition);

    // ── Trades ───────────────────────────────────────────────────────────
    eventBus.subscribe<TradeRecordedEvent>(
      EVENT_TYPES.TRADE_RECORDED,
      async (event) => {
        try {
          await this.trades.insert(event.payload);
        } catch (err) {
          logger.error('Failed to persist trade', {
            tradeId: event.payload.id,
            error: (err as Error).message,
          });
        }
      },
    );

    // ── Portfolio snapshot → performance metrics ──────────────────────────
    // NOTE: PortfolioManager calls publishSnapshot() which emits this event.
    // The handler receives the snapshot but not the derived counters; those
    // must be injected separately via updatePortfolioStats().
    eventBus.subscribe<PortfolioSnapshotEvent>(
      EVENT_TYPES.PORTFOLIO_SNAPSHOT,
      async (event) => {
        const stats = this.latestStats;
        if (!stats) return;  // Not yet set; skip first snapshot

        try {
          await this.performance.upsertFromSnapshot(
            event.payload,
            stats.dailyRealizedPnl,
            stats.totalRealizedPnl,
            stats.totalFees,
            stats.totalFundingPaid,
            stats.winningTrades,
            stats.losingTrades,
            stats.drawdownPct,
          );
        } catch (err) {
          logger.error('Failed to persist performance snapshot', {
            error: (err as Error).message,
          });
        }
      },
    );

    logger.info('PersistenceService started — event subscriptions active');
  }

  stop(): void {
    this.started = false;
    // EventBus subscriptions are permanent for the process lifetime.
    // If hot-reload is needed, unsubscribe handles should be stored.
  }

  // ── Portfolio stats feed-in ──────────────────────────────────────────────

  private latestStats: PortfolioStats | null = null;

  /**
   * Called by PortfolioManager on every snapshot cycle to inject derived
   * counters that aren't part of the PortfolioSnapshot type.
   */
  updatePortfolioStats(stats: PortfolioStats): void {
    this.latestStats = stats;
  }

  // ── Explicit writes ──────────────────────────────────────────────────────

  /** Persist a completed BacktestResult.  Should be called at the call-site. */
  async persistBacktestResult(result: BacktestResult): Promise<void> {
    await this.backtests.insert(result);
  }

  // ── Repository accessors ─────────────────────────────────────────────────

  get tradeRepository():       TradeRepository       { return this.trades;      }
  get positionRepository():    PositionRepository    { return this.positions;   }
  get signalRepository():      SignalRepository      { return this.signals;     }
  get backtestRepository():    BacktestRepository    { return this.backtests;   }
  get performanceRepository(): PerformanceRepository { return this.performance; }
}
