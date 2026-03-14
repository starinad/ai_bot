import { Signal } from '../../core/types/index.js';
import { RiskParameters, RiskState, RiskMarketData } from '../../core/types/risk.types.js';
import { Account } from '../../core/types/account.types.js';
import { Position } from '../../core/types/position.types.js';

export interface RiskCheckContext {
  signal:         Signal;
  parameters:     RiskParameters;
  state:          RiskState;
  account:        Account;
  openPositions:  Position[];
  /** Live market data injected by the caller. Optional — checks must guard for undefined. */
  marketData?:    RiskMarketData;
}

export interface RiskCheckOutcome {
  passed:           boolean;
  reason?:          string;
  /** Approved position quantity in base asset (e.g. BTC). */
  adjustedSize?:    string;
  adjustedLeverage?: number;
  warning?:         string;
}

export abstract class RiskCheck {
  abstract readonly name: string;
  abstract evaluate(ctx: RiskCheckContext): RiskCheckOutcome;
}
