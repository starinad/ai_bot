/**
 * Trading Platform — Main Entry Point
 *
 * Boot order (CRITICAL — do not reorder):
 * 1. Load & validate configuration
 * 2. Initialize API Client (exchange connection)
 * 3. Initialize Portfolio Manager + reconcile with exchange
 * 4. Initialize Risk Manager (depends on portfolio state)
 * 5. Initialize Market Data Service + load historical candles
 * 6. Initialize Strategy Engine
 * 7. Initialize Execution Engine
 * 8. Initialize Trading Engine (orchestrator)
 * 9. Start market data streaming
 * 10. Start strategy engine listening
 * 11. Start trading engine
 * 12. Load strategy configurations
 * 13. Start monitoring API
 */

import { config, getBinanceRestUrl, getBinanceWsUrl } from './config/index.js';
import { createLogger } from './utils/logger.js';
import { BinanceApiClient } from './exchange/BinanceApiClient.js';
import { MarketDataService } from './data/MarketDataService.js';
import { RiskManager } from './risk/RiskManager.js';
import { StrategyEngine } from './strategies/StrategyEngine.js';
import { ExecutionEngine } from './execution/ExecutionEngine.js';
import { PortfolioManager } from './portfolio/PortfolioManager.js';
import { TradingEngine } from './services/TradingEngine.js';
import { MonitoringApi } from './api/MonitoringApi.js';
import { PaperBroker } from './paper/PaperBroker.js';
import { StrategyConfig } from './core/types/strategy.types.js';

const logger = createLogger('Main');

async function main(): Promise<void> {
  logger.info('=== Trading Platform Starting ===', { mode: config.TRADING_MODE, env: config.NODE_ENV });

  // ─── 1. Binance API Client ───────────────────────────────────────────────
  const apiClient = new BinanceApiClient({
    apiKey:     config.BINANCE_API_KEY,
    apiSecret:  config.BINANCE_API_SECRET,
    restBaseUrl: getBinanceRestUrl(),
    wsBaseUrl:   getBinanceWsUrl(),
    testnet:    config.BINANCE_TESTNET,
  });

  // ─── 2. Paper Broker (paper mode only) ───────────────────────────────────
  const isPaperMode  = config.TRADING_MODE === 'PAPER';
  const paperBroker  = isPaperMode
    ? new PaperBroker({
        initialBalance: parseFloat(process.env['PAPER_INITIAL_BALANCE'] ?? '10000'),
        takerFee:       parseFloat(process.env['PAPER_TAKER_FEE']       ?? '0.0004'),
        makerFee:       parseFloat(process.env['PAPER_MAKER_FEE']       ?? '0.0002'),
        slippageBps:    parseFloat(process.env['PAPER_SLIPPAGE_BPS']    ?? '2'),
      })
    : undefined;

  if (paperBroker) {
    paperBroker.startListening();
    logger.info('Paper trading mode active', { balance: paperBroker.balance });
  }

  // ─── 3. Risk Manager ─────────────────────────────────────────────────────
  const riskManager = new RiskManager();

  // ─── 4. Portfolio Manager ────────────────────────────────────────────────
  const portfolioManager = new PortfolioManager(apiClient, riskManager, isPaperMode);
  await portfolioManager.initialize();

  // ─── 5. Market Data Service ──────────────────────────────────────────────
  const symbols = ['BTCUSDT', 'ETHUSDT'];  // Configure from YAML in production
  const marketDataService = new MarketDataService(apiClient, {
    symbols,
    intervals: ['1h', '4h', '1d'],
    enableOrderBook: false,
  });
  await marketDataService.initialize();

  // ─── 6. Strategy Engine ──────────────────────────────────────────────────
  // Pass marketDataService so each StrategyContext includes live mark price,
  // funding rate, and order-book imbalance alongside candle data.
  const strategyEngine = new StrategyEngine(marketDataService.candles, marketDataService);

  // ─── 7. Execution Engine ─────────────────────────────────────────────────
  // In HALTED mode we pass paperBroker=undefined (no fills will be simulated
  // since TradingEngine rejects all signals while halted).
  const executionEngine = new ExecutionEngine(apiClient, paperBroker);

  // ─── 8. Trading Engine ───────────────────────────────────────────────────
  // Pass marketDataService so TradingEngine can supply a RiskMarketData snapshot
  // to the risk pipeline on every signal (enabling FundingRateCheck, VolatilityCheck,
  // and OrderBookLiquidityCheck with real data instead of skipping silently).
  const tradingEngine = new TradingEngine(
    riskManager,
    executionEngine,
    config.TRADING_MODE as 'LIVE' | 'PAPER' | 'HALTED',
    marketDataService,
  );

  // ─── 9. Monitoring API ───────────────────────────────────────────────────
  const monitoringApi = new MonitoringApi(
    portfolioManager,
    riskManager,
    strategyEngine,
    tradingEngine,
  );

  // ─── 9. Start everything ─────────────────────────────────────────────────
  await apiClient.startUserDataStream();
  marketDataService.startStreaming();
  strategyEngine.startListening();
  portfolioManager.startListening();
  tradingEngine.start();

  // ─── 10. Load strategies ──────────────────────────────────────────────────
  const btcStrategy: StrategyConfig = {
    id:          'ema-crossover-btc',
    name:        'EMACrossover',
    description: 'EMA 9/21 crossover with RSI filter on BTC 1H',
    version:     '1.0.0',
    enabled:     true,
    symbols:     ['BTCUSDT'],
    intervals:   ['1h'],
    maxConcurrentPositions: 1,
    parameters: {
      fastPeriod:        9,
      slowPeriod:        21,
      trendPeriod:       200,
      rsiPeriod:         14,
      atrPeriod:         14,
      atrStopMultiplier: 2.0,
      atrTpMultiplier:   3.0,
      leverage:          5,
      sizeHint:          0.5,
    },
  };

  const ethStrategy: StrategyConfig = {
    id:          'ema-crossover-eth',
    name:        'EMACrossover',
    description: 'EMA 9/21 crossover with RSI filter on ETH 4H',
    version:     '1.0.0',
    enabled:     true,
    symbols:     ['ETHUSDT'],
    intervals:   ['4h'],
    maxConcurrentPositions: 1,
    parameters: {
      fastPeriod:        9,
      slowPeriod:        21,
      trendPeriod:       200,
      rsiPeriod:         14,
      atrPeriod:         14,
      atrStopMultiplier: 2.0,
      atrTpMultiplier:   4.0,
      leverage:          3,
      sizeHint:          0.4,
    },
  };

  strategyEngine.loadStrategy(btcStrategy);
  strategyEngine.loadStrategy(ethStrategy);

  // ─── 11. Start API ────────────────────────────────────────────────────────
  await monitoringApi.start();

  logger.info('=== Trading Platform Ready ===', {
    mode:      config.TRADING_MODE,
    strategies: strategyEngine.getAllStates().map(s => `${s.id}:${s.status}`),
    apiPort:   config.API_PORT,
  });

  // ─── Graceful shutdown ────────────────────────────────────────────────────
  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}, shutting down gracefully`);

    tradingEngine.stop();
    strategyEngine.stop();
    marketDataService.stop();
    portfolioManager.stop();
    paperBroker?.stop();
    await apiClient.shutdown();
    await monitoringApi.stop();

    logger.info('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT',  () => void shutdown('SIGINT'));

  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception', { err: err.message, stack: err.stack });
    void shutdown('uncaughtException');
  });

  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled rejection', { reason });
    void shutdown('unhandledRejection');
  });
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
