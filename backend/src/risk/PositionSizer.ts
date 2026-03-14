import Decimal from 'decimal.js';

// ─── Input / Output types ─────────────────────────────────────────────────────

export interface SizingInput {
  // Account context
  /** Total margin balance (USDT).  The equity base for risk budgeting. */
  equity:              number;
  /** Available balance that can actually be used as margin (USDT). */
  availableMargin:     number;

  // Trade parameters — all three are required
  entryPrice:          number;
  stopLoss:            number;
  leverage:            number;

  /** 'LONG' or 'SHORT'.  Used to validate stop-loss side. */
  direction:           'LONG' | 'SHORT';

  // Risk budget
  /** Percentage of equity to risk on this trade.  E.g. 1.0 = 1 %. */
  riskPercent:         number;

  // Optional hard caps (applied after primary sizing; can only reduce)
  /** Absolute notional cap in USDT.  0 / undefined = no cap. */
  maxNotionalUsdt?:    number;
  /** Notional cap as % of equity.  0 / undefined = no cap. */
  maxEquityPct?:       number;
  /** Binance minimum notional.  Defaults to 10 USDT. */
  minNotionalUsdt?:    number;
}

// ─────────────────────────────────────────────────────────────────────────────

/** Which constraint determined the final position size. */
export type BindingConstraint =
  | 'RISK_BUDGET'    // Sized purely by risk % and SL distance (primary / ideal path)
  | 'NOTIONAL_CAP'   // Reduced by absolute USDT notional limit
  | 'EQUITY_PCT'     // Reduced by equity-percentage notional cap
  | 'MARGIN'         // Reduced by available margin
  ;

export interface SizingAdjustment {
  constraint:  BindingConstraint;
  fromQty:     string;   // Decimal string, before reduction
  toQty:       string;   // Decimal string, after reduction
  reason:      string;
}

export interface SizingResult {
  valid:              boolean;
  /** Non-empty only when valid = false. */
  errors:             string[];

  // ── Recommended trade ────────────────────────────────────────────────────
  /** Base-asset quantity to trade. */
  quantity:           Decimal;
  /** USDT notional of the position (quantity × entryPrice). */
  notional:           Decimal;
  /**
   * Margin required at the exchange to hold this position.
   *   requiredMargin = notional / leverage
   */
  requiredMargin:     Decimal;

  // ── Risk metrics ─────────────────────────────────────────────────────────
  /**
   * Dollar loss if the stop-loss fires at exactly `stopLoss`.
   *   riskUsdt = quantity × |entryPrice − stopLoss|
   *
   * INVARIANT (always holds after a valid result):
   *   riskUsdt ≤ equity × riskPercent / 100
   */
  riskUsdt:           Decimal;
  /** riskUsdt expressed as a percentage of equity. Always ≤ riskPercent. */
  riskPct:            Decimal;

  // ── SL metrics ────────────────────────────────────────────────────────────
  /** |entryPrice − stopLoss| in price units. */
  slDistance:         Decimal;
  /** slDistance / entryPrice × 100. */
  slPct:              Decimal;

  // ── Sizing process ────────────────────────────────────────────────────────
  /**
   * Uncapped quantity from the pure risk formula before any constraint is applied.
   *   rawQty = riskBudget / slDistance
   */
  rawQtyFromRisk:     Decimal;
  /** Which constraint produced the final (lowest) quantity. */
  bindingConstraint:  BindingConstraint;
  /** Step-by-step record of every reduction applied. */
  adjustments:        SizingAdjustment[];
  warnings:           string[];
}

// ─── PositionSizer ────────────────────────────────────────────────────────────

/**
 * Authoritative position-sizing calculator for perpetual-futures trades.
 *
 * ## Sizing algorithm
 *
 * ### Step 1 — Validate inputs
 * Entry price, stop-loss, leverage, and equity must all be positive.
 * The stop-loss must be on the correct side of the entry price.
 *
 * ### Step 2 — Compute primary size from risk budget
 * The ONLY starting point is the equity risk budget and the SL distance:
 *
 *   riskBudget = equity × riskPercent / 100
 *   rawQty     = riskBudget / |entry − stopLoss|
 *
 * This guarantees `rawQty × slDistance = riskBudget` exactly.
 * Position size is NEVER derived from account balance alone.
 *
 * ### Step 3 — Apply hard caps (each can only reduce qty)
 *   Cap A — Absolute notional cap:  maxNotionalUsdt / entryPrice
 *   Cap B — Equity-% notional cap:  (equity × maxEquityPct / 100) / entryPrice
 *   Cap C — Available-margin cap:   availableMargin × leverage / entryPrice
 *
 * The minimum of rawQty and all active caps is the final quantity.
 *
 * ### Step 4 — Verify the invariant
 *
 *   finalQty × slDistance ≤ equity × riskPercent / 100
 *
 * Because all caps only reduce qty this invariant holds for every valid result.
 * An assertion error here would indicate a bug in the algorithm.
 */
export class PositionSizer {
  private static readonly MIN_NOTIONAL = new Decimal(10);

  /**
   * Calculate position size.  Returns a fully populated `SizingResult`.
   * Always check `result.valid` before using `result.quantity`.
   */
  static calculate(input: SizingInput): SizingResult {
    const errors:      string[]            = [];
    const warnings:    string[]            = [];
    const adjustments: SizingAdjustment[]  = [];

    // ── Step 1: Validate inputs ───────────────────────────────────────────────

    const equity     = new Decimal(input.equity);
    const available  = new Decimal(input.availableMargin);
    const entry      = new Decimal(input.entryPrice);
    const sl         = new Decimal(input.stopLoss);
    const leverage   = new Decimal(input.leverage);
    const riskPct    = new Decimal(input.riskPercent);

    if (equity.lte(0)) {
      errors.push('Account equity must be greater than zero');
    }
    if (entry.lte(0)) {
      errors.push('Entry price must be greater than zero');
    }
    if (sl.lte(0)) {
      errors.push('Stop-loss price must be greater than zero');
    }
    if (leverage.lt(1)) {
      errors.push('Leverage must be at least 1×');
    }
    if (riskPct.lte(0) || riskPct.gt(100)) {
      errors.push(`Risk percent must be in (0, 100]; got ${input.riskPercent}`);
    }

    const slDistance = entry.minus(sl).abs();
    if (errors.length === 0 && slDistance.lte(0)) {
      errors.push('Stop-loss price must differ from entry price');
    }

    // SL must be on the correct side of entry
    if (errors.length === 0) {
      if (input.direction === 'LONG' && sl.gte(entry)) {
        errors.push(`Long stop-loss (${sl.toFixed(8)}) must be below entry (${entry.toFixed(8)})`);
      }
      if (input.direction === 'SHORT' && sl.lte(entry)) {
        errors.push(`Short stop-loss (${sl.toFixed(8)}) must be above entry (${entry.toFixed(8)})`);
      }
    }

    if (errors.length > 0) {
      return PositionSizer.invalidResult(errors, warnings, slDistance, entry, riskPct, equity);
    }

    // ── Step 2: Primary size from risk budget ─────────────────────────────────
    //
    //   riskBudget = equity × riskPercent / 100
    //   rawQty     = riskBudget / slDistance
    //
    // This is the ONLY quantity derived from balance — immediately divided by
    // sl-distance so it expresses units-at-risk, not units-of-balance.

    const riskBudget = equity.mul(riskPct).div(100);
    const rawQty     = riskBudget.div(slDistance);

    let qty                          = rawQty;
    let bindingConstraint: BindingConstraint = 'RISK_BUDGET';

    // ── Step 3: Apply hard caps ───────────────────────────────────────────────

    // Cap A — Absolute notional cap
    const maxNotionalUsdt = input.maxNotionalUsdt ?? 0;
    if (maxNotionalUsdt > 0) {
      const maxQtyByNotional = new Decimal(maxNotionalUsdt).div(entry);
      if (qty.gt(maxQtyByNotional)) {
        adjustments.push({
          constraint: 'NOTIONAL_CAP',
          fromQty:    qty.toFixed(8),
          toQty:      maxQtyByNotional.toFixed(8),
          reason:
            `Notional cap $${maxNotionalUsdt}: ` +
            `qty ${qty.toFixed(8)} → ${maxQtyByNotional.toFixed(8)}`,
        });
        qty               = maxQtyByNotional;
        bindingConstraint = 'NOTIONAL_CAP';
      }
    }

    // Cap B — Equity-percentage notional cap
    const maxEquityPct = input.maxEquityPct ?? 0;
    if (maxEquityPct > 0) {
      const maxNotionalByPct = equity.mul(new Decimal(maxEquityPct)).div(100);
      const maxQtyByPct      = maxNotionalByPct.div(entry);
      if (qty.gt(maxQtyByPct)) {
        adjustments.push({
          constraint: 'EQUITY_PCT',
          fromQty:    qty.toFixed(8),
          toQty:      maxQtyByPct.toFixed(8),
          reason:
            `Equity % cap ${maxEquityPct}% ($${maxNotionalByPct.toFixed(2)}): ` +
            `qty ${qty.toFixed(8)} → ${maxQtyByPct.toFixed(8)}`,
        });
        qty               = maxQtyByPct;
        bindingConstraint = 'EQUITY_PCT';
      }
    }

    // Cap C — Available-margin cap
    //   requiredMargin = (qty × entry) / leverage
    //   maxQtyByMargin = availableMargin × leverage / entry
    if (available.gt(0)) {
      const maxQtyByMargin = available.mul(leverage).div(entry);
      if (qty.gt(maxQtyByMargin)) {
        adjustments.push({
          constraint: 'MARGIN',
          fromQty:    qty.toFixed(8),
          toQty:      maxQtyByMargin.toFixed(8),
          reason:
            `Available margin $${available.toFixed(2)} × ${leverage.toFixed(0)}× leverage: ` +
            `qty ${qty.toFixed(8)} → ${maxQtyByMargin.toFixed(8)}`,
        });
        qty               = maxQtyByMargin;
        bindingConstraint = 'MARGIN';
      }
    }

    // ── Compute final metrics ─────────────────────────────────────────────────

    const notional       = qty.mul(entry);
    const requiredMargin = notional.div(leverage);
    const riskUsdt       = qty.mul(slDistance);
    const riskPctFinal   = equity.gt(0) ? riskUsdt.div(equity).mul(100) : new Decimal(0);
    const slPct          = slDistance.div(entry).mul(100);

    // ── Minimum notional check ────────────────────────────────────────────────

    const minNotional = new Decimal(input.minNotionalUsdt ?? PositionSizer.MIN_NOTIONAL);
    if (notional.lt(minNotional)) {
      errors.push(
        `Final notional $${notional.toFixed(2)} is below minimum $${minNotional.toFixed(2)}. ` +
        `Equity=$${equity.toFixed(2)}, SL distance=${slDistance.toFixed(8)} ` +
        `(${slPct.toFixed(3)}%), risk budget=$${riskBudget.toFixed(2)}.`,
      );
      return PositionSizer.invalidResult(errors, warnings, slDistance, entry, riskPct, equity);
    }

    // ── Step 4: Verify the invariant ─────────────────────────────────────────
    //
    //   riskUsdt ≤ equity × riskPercent / 100
    //
    // This must always hold. If it doesn't, there is a bug in this algorithm.

    if (riskUsdt.gt(riskBudget.mul('1.0001'))) {
      // Allow 0.01% floating-point tolerance
      errors.push(
        `[BUG] Invariant violated: riskUsdt=${riskUsdt.toFixed(8)} > ` +
        `riskBudget=${riskBudget.toFixed(8)}. ` +
        `This is a bug in PositionSizer — please report it.`,
      );
      return PositionSizer.invalidResult(errors, warnings, slDistance, entry, riskPct, equity);
    }

    // Warn if size was reduced significantly from the target (budget not fully used)
    if (adjustments.length > 0) {
      const reductionPct = rawQty.gt(0)
        ? new Decimal(1).minus(qty.div(rawQty)).mul(100).toNumber()
        : 0;
      if (reductionPct > 50) {
        warnings.push(
          `Size reduced by ${reductionPct.toFixed(0)}% from risk-budget maximum ` +
          `(binding constraint: ${bindingConstraint}). ` +
          `Actual risk is ${riskPctFinal.toFixed(4)}% vs target ${input.riskPercent}%.`,
        );
      }
    }

    // Warn if required margin is a large fraction of available margin
    if (available.gt(0)) {
      const marginUsagePct = requiredMargin.div(available).mul(100).toNumber();
      if (marginUsagePct > 80) {
        warnings.push(
          `This trade requires ${marginUsagePct.toFixed(1)}% of available margin ` +
          `($${requiredMargin.toFixed(2)} of $${available.toFixed(2)}).`,
        );
      }
    }

    return {
      valid: true,
      errors: [],
      quantity:          qty,
      notional,
      requiredMargin,
      riskUsdt,
      riskPct:           riskPctFinal,
      slDistance,
      slPct,
      rawQtyFromRisk:    rawQty,
      bindingConstraint,
      adjustments,
      warnings,
    };
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Format a `SizingResult` as a human-readable summary for logging.
   */
  static summarise(r: SizingResult): string {
    if (!r.valid) return `SizingResult INVALID: ${r.errors.join('; ')}`;
    return (
      `qty=${r.quantity.toFixed(8)} ` +
      `notional=$${r.notional.toFixed(2)} ` +
      `margin=$${r.requiredMargin.toFixed(2)} ` +
      `risk=$${r.riskUsdt.toFixed(2)}(${r.riskPct.toFixed(4)}%) ` +
      `SL=${r.slPct.toFixed(3)}% ` +
      `binding=${r.bindingConstraint}`
    );
  }

  private static invalidResult(
    errors:     string[],
    warnings:   string[],
    slDistance: Decimal,
    entry:      Decimal,
    _riskPct:   Decimal,
    _equity:    Decimal,
  ): SizingResult {
    const zero = new Decimal(0);
    const slPct = entry.gt(0) ? slDistance.div(entry).mul(100) : zero;
    return {
      valid:              false,
      errors,
      quantity:           zero,
      notional:           zero,
      requiredMargin:     zero,
      riskUsdt:           zero,
      riskPct:            zero,
      slDistance,
      slPct,
      rawQtyFromRisk:     zero,
      bindingConstraint:  'RISK_BUDGET',
      adjustments:        [],
      warnings,
    };
  }
}
