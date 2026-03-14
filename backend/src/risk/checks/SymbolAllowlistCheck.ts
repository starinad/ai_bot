import { RiskCheck, RiskCheckContext, RiskCheckOutcome } from './RiskCheck.base.js';

export class SymbolAllowlistCheck extends RiskCheck {
  readonly name = 'SymbolAllowlistCheck';

  evaluate({ signal, parameters }: RiskCheckContext): RiskCheckOutcome {
    const { symbol } = signal;

    if (parameters.blacklistedSymbols.includes(symbol)) {
      return { passed: false, reason: `Symbol ${symbol} is blacklisted` };
    }

    if (parameters.allowedSymbols.length > 0 && !parameters.allowedSymbols.includes(symbol)) {
      return { passed: false, reason: `Symbol ${symbol} not in allowlist` };
    }

    return { passed: true };
  }
}
