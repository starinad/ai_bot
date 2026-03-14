import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import http from 'http';
import { createLogger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { errorMiddleware, notFoundHandler } from './middleware/error.middleware.js';
import { createAccountRouter } from './routes/account.routes.js';
import { createRiskRouter } from './routes/risk.routes.js';
import { createStrategyRouter } from './routes/strategy.routes.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createBacktestRouter } from './routes/backtest.routes.js';
import { WsGateway } from './websocket/WsGateway.js';
import { PortfolioManager } from '../portfolio/PortfolioManager.js';
import { RiskManager } from '../risk/RiskManager.js';
import { StrategyEngine } from '../strategies/StrategyEngine.js';
import { TradingEngine } from '../services/TradingEngine.js';

const logger = createLogger('MonitoringApi');

export class MonitoringApi {
  private readonly app: express.Application;
  private server?: http.Server;
  readonly wsGateway: WsGateway;

  constructor(
    portfolio: PortfolioManager,
    riskManager: RiskManager,
    strategyEngine: StrategyEngine,
    tradingEngine: TradingEngine,
  ) {
    this.app = express();
    this.wsGateway = new WsGateway();
    this.configure(portfolio, riskManager, strategyEngine, tradingEngine);
  }

  private configure(
    portfolio: PortfolioManager,
    riskManager: RiskManager,
    strategyEngine: StrategyEngine,
    tradingEngine: TradingEngine,
  ): void {
    this.app.use(helmet());
    this.app.use(cors({ origin: config.CORS_ORIGIN, credentials: true }));
    this.app.use(express.json({ limit: '1mb' }));

    this.app.use(rateLimit({
      windowMs: 60_000,
      max: 300,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many requests' },
    }));

    // Routes
    this.app.use('/api', createHealthRouter(tradingEngine));
    this.app.use('/api', createAccountRouter(portfolio));
    this.app.use('/api', createRiskRouter(riskManager, tradingEngine));
    this.app.use('/api', createStrategyRouter(strategyEngine));
    this.app.use('/api', createBacktestRouter());

    // 404 & error handler (must be last)
    this.app.use(notFoundHandler);
    this.app.use(errorMiddleware);
  }

  async start(): Promise<void> {
    return new Promise((resolve) => {
      this.server = this.app.listen(config.API_PORT, config.API_HOST, () => {
        logger.info(`Monitoring API listening on ${config.API_HOST}:${config.API_PORT}`);
        this.wsGateway.attach(this.server!);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    this.wsGateway.close();
    return new Promise((resolve, reject) => {
      this.server?.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }
}
