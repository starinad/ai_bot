export class TradingError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'TradingError';
  }
}

export class RiskError extends TradingError {
  constructor(message: string, context?: Record<string, unknown>) {
    super(message, 'RISK_ERROR', context);
    this.name = 'RiskError';
  }
}

export class ExecutionError extends TradingError {
  constructor(message: string, context?: Record<string, unknown>) {
    super(message, 'EXECUTION_ERROR', context);
    this.name = 'ExecutionError';
  }
}

export class BinanceApiError extends TradingError {
  constructor(
    message: string,
    public readonly binanceCode: number,
    public readonly statusCode: number,
    context?: Record<string, unknown>,
  ) {
    super(message, `BINANCE_${binanceCode}`, context);
    this.name = 'BinanceApiError';
  }
}

export class ConfigurationError extends TradingError {
  constructor(message: string, context?: Record<string, unknown>) {
    super(message, 'CONFIG_ERROR', context);
    this.name = 'ConfigurationError';
  }
}

export class ReconciliationError extends TradingError {
  constructor(message: string, context?: Record<string, unknown>) {
    super(message, 'RECONCILIATION_ERROR', context);
    this.name = 'ReconciliationError';
  }
}

export class StrategyError extends TradingError {
  constructor(message: string, public readonly strategyId: string, context?: Record<string, unknown>) {
    super(message, 'STRATEGY_ERROR', context);
    this.name = 'StrategyError';
  }
}
