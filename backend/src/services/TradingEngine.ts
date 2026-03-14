import { eventBus } from '../events/EventBus.js';
import { EVENT_TYPES } from '../events/event.constants.js';
import { createLogger } from '../utils/logger.js';
import { Signal } from '../core/types/signal.types.js';
import { RiskManager } from '../risk/RiskManager.js';
import { ExecutionEngine } from '../execution/ExecutionEngine.js';
import { MarketDataService } from '../data/MarketDataService.js';
import { StrategySignalEvent, EmergencyHaltEvent, SystemResumedEvent } from '../events/event.types.js';

const logger = createLogger('TradingEngine');

export type TradingMode = 'LIVE' | 'PAPER' | 'HALTED';

export class TradingEngine {
  private mode: TradingMode;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    private readonly riskManager: RiskManager,
    private readonly executionEngine: ExecutionEngine,
    initialMode: TradingMode = 'PAPER',
    private readonly marketDataService?: MarketDataService,
  ) {
    this.mode = initialMode;
  }

  start(): void {
    logger.info(`TradingEngine starting in ${this.mode} mode`);

    // Listen for incoming signals
    const unsubSignal = eventBus.subscribe<StrategySignalEvent>(
      EVENT_TYPES.SIGNAL_GENERATED,
      async (event) => this.handleSignal(event.payload),
      'TradingEngine',
    );

    // Listen for emergency halt
    const unsubHalt = eventBus.subscribe<EmergencyHaltEvent>(
      EVENT_TYPES.EMERGENCY_HALT,
      async (event) => {
        this.mode = 'HALTED';
        logger.error(`Emergency halt received: ${event.payload.reason}`);
        await this.executionEngine.cancelAllOrders();
      },
      'TradingEngine',
    );

    const unsubResume = eventBus.subscribe<SystemResumedEvent>(
      EVENT_TYPES.SYSTEM_RESUMED,
      (event) => {
        this.mode = 'PAPER'; // Resume in paper mode for safety
        logger.info(`Trading resumed by ${event.payload.authorizedBy} in PAPER mode`);
      },
      'TradingEngine',
    );

    this.unsubscribers.push(unsubSignal, unsubHalt, unsubResume);
    this.executionEngine.startListening();

    eventBus.publish(EVENT_TYPES.SYSTEM_STARTED, { mode: this.mode }, 'TradingEngine');
    logger.info('TradingEngine started');
  }

  stop(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.executionEngine.stop();
    logger.info('TradingEngine stopped');
  }

  setMode(mode: TradingMode, authorizedBy: string): void {
    const prev = this.mode;
    this.mode = mode;
    logger.info(`Trading mode changed: ${prev} -> ${mode}`, { authorizedBy });

    if (mode === 'HALTED') {
      // Cancel all open orders immediately.
      // Do NOT publish SYSTEM_HALTED here — that is the exclusive responsibility
      // of riskManager.halt(), which must also set isHalted=true on the risk state.
      // Callers that want to halt should call riskManager.halt() then setMode('HALTED').
      void this.executionEngine.cancelAllOrders();
    } else if (prev === 'HALTED' && (mode === 'LIVE' || mode === 'PAPER')) {
      this.riskManager.resume(authorizedBy);
    }
  }

  getMode(): TradingMode { return this.mode; }

  private async handleSignal(signal: Signal): Promise<void> {
    if (this.mode === 'HALTED') {
      logger.debug(`Signal rejected (system halted): ${signal.symbol} ${signal.direction}`);
      eventBus.publish(EVENT_TYPES.SIGNAL_REJECTED, {
        signal,
        reason: 'SYSTEM_HALTED',
      }, 'TradingEngine');
      return;
    }

    // Check signal expiry
    if (signal.expiresAt < Date.now()) {
      eventBus.publish(EVENT_TYPES.SIGNAL_REJECTED, { signal, reason: 'EXPIRED' }, 'TradingEngine');
      return;
    }

    // Enrich with live market data so FundingRateCheck, VolatilityCheck, and
    // OrderBookLiquidityCheck have real numbers to evaluate against.
    const marketData = this.marketDataService?.getRiskMarketData(signal.symbol);

    // Run through risk manager
    const riskResult = this.riskManager.evaluate(signal, marketData);

    if (!riskResult.passed) {
      eventBus.publish(EVENT_TYPES.SIGNAL_REJECTED, {
        signal,
        reason: `RISK_FAILED: ${riskResult.reasons.join('; ')}`,
      }, 'TradingEngine');
      return;
    }

    // Execute the signal
    try {
      await this.executionEngine.executeSignal(signal, riskResult);
    } catch (err) {
      logger.error(`Execution error for signal ${signal.id}`, { err });
    }
  }
}
