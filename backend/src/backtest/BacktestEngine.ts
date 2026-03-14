/**
 * BacktestEngine — realistic USDT-M futures simulator.
 *
 * Features:
 *  - Intra-bar SL/TP detection via candle high/low (pessimistic: SL first)
 *  - Leverage, margin, and liquidation simulation
 *  - Taker/maker fee simulation per leg
 *  - Slippage on both entry and exit
 *  - Funding rate simulation (historical data or synthetic 8h rate)
 *  - Risk-rule simulation (max positions, daily loss, drawdown halt, daily trades)
 *  - PositionSizer for risk-based sizing (or fixed notional/pct modes)
 *  - Multi-symbol interleaved replay (candles sorted by openTime across symbols)
 *  - Configurable warmup period so indicators have enough history before trading
 *
 * NOTE: Strategies internally publish SIGNAL_GENERATED to the global EventBus
 * as a side effect of emitSignal(). Do not run BacktestEngine concurrently with
 * a live TradingEngine in the same process.
 */

import { v4 as uuidv4 }                    from 'uuid';
import { createLogger }                    from '../utils/logger.js';
import { CandleAggregator }                from '../data/CandleAggregator.js';
import { PositionSizer }                   from '../risk/PositionSizer.js';
import { BaseStrategy }                    from '../strategies/strategies/Strategy.base.js';
import { EMACrossoverStrategy }            from '../strategies/strategies/EMAcrossover.strategy.js';
import { RSIMeanReversionStrategy }        from '../strategies/strategies/RSIMeanReversion.strategy.js';
import { MACDTrendStrategy }               from '../strategies/strategies/MACDTrend.strategy.js';
import { BollingerBandsReversionStrategy } from '../strategies/strategies/BollingerBandsReversion.strategy.js';
import { BreakoutStrategy }                from '../strategies/strategies/Breakout.strategy.js';
import { TrendFollowingStrategy }          from '../strategies/strategies/TrendFollowing.strategy.js';
import { StrategyConfig, StrategyContext } from '../core/types/strategy.types.js';
import { Candle, Interval }                from '../core/types/index.js';
import { Signal }                          from '../core/types/signal.types.js';
import { dayStartMs }                       from '../utils/time.js';

const logger = createLogger('BacktestEngine');

// ─── Constants ────────────────────────────────────────────────────────────────

/** Binance funds every 8 hours. */
const FUNDING_INTERVAL_MS = 8 * 3_600_000;
/** Typical Binance maintenance margin rate for BTC/ETH perpetuals. */
const MAINTENANCE_MARGIN_RATE = 0.004;
/** Default funding rate per 8h period if no historical data is provided. */
const DEFAULT_FUNDING_RATE = 0.0001;

// ─── Strategy registry (mirrors StrategyEngine) ───────────────────────────────

type StrategyCtor = new (config: StrategyConfig) => BaseStrategy;
const REGISTRY = new Map<string, StrategyCtor>([
  ['EMACrossover',            EMACrossoverStrategy],
  ['RSIMeanReversion',        RSIMeanReversionStrategy],
  ['MACDTrend',               MACDTrendStrategy],
  ['BollingerBandsReversion', BollingerBandsReversionStrategy],
  ['Breakout',                BreakoutStrategy],
  ['TrendFollowing',          TrendFollowingStrategy],
]);

// ─── Public types ─────────────────────────────────────────────────────────────

/** Position sizing modes. */
export interface BacktestPositionSizing {
  /** Default: FIXED_FRACTIONAL. */
  mode: 'FIXED_FRACTIONAL' | 'FIXED_NOTIONAL' | 'FIXED_PCT';
  /** FIXED_FRACTIONAL: % of equity to risk per trade (e.g. 1.0 = 1%). */
  riskPercent: number;
  /** FIXED_NOTIONAL: fixed USDT notional per trade (before leverage). */
  fixedNotionalUsdt?: number;
  /** FIXED_PCT: fraction of equity to use as notional (e.g. 10 = 10%). */
  fixedPct?: number;
  /** Hard cap: maximum USDT notional per position. */
  maxPositionSizeUsdt?: number;
  /** Hard cap: maximum notional as % of equity. */
  maxPositionSizePct?: number;
}

/** Risk rule thresholds applied during simulation. */
export interface BacktestRiskConfig {
  /** Maximum simultaneously open positions across all strategies. */
  maxPositions: number;
  /** Halt new entries if today's realized PnL drops below this (USDT). */
  maxDailyLossUsdt: number;
  /** Halt new entries if today's realized PnL drops below this % of equity. */
  maxDailyLossPct: number;
  /** Emergency halt if drawdown from equity peak exceeds this %. */
  maxDrawdownPct: number;
  /** Maximum new entries per calendar day. 0 = unlimited. */
  maxDailyTrades: number;
  /** Halt after N consecutive losses. 0 = disabled. */
  consecutiveLossLimit: number;
}

export interface BacktestConfig {
  strategyConfigs: StrategyConfig[];
  symbols: string[];
  interval: Interval;
  startTime: number;
  endTime: number;
  initialCapital: number;
  /** Fee rate for aggressive (taker) fills, e.g. 0.0004 = 0.04%. */
  makerFee: number;
  /** Fee rate for passive (maker) fills, e.g. 0.0002 = 0.02%. */
  takerFee: number;
  /** One-way slippage as % of price, applied on both entry and exit. */
  slippagePct: number;
  /** Position sizing configuration. Defaults to 1% risk per trade. */
  positionSizing?: Partial<BacktestPositionSizing>;
  /** Risk rule overrides. All limits disabled by default. */
  riskConfig?: Partial<BacktestRiskConfig>;
  /**
   * Synthetic funding rate per 8h period.  Used when no fundingData is passed.
   * Positive = longs pay shorts.  Default: 0.0001 (0.01%).
   */
  syntheticFundingRate?: number;
  /**
   * Candles before config.startTime that are fed as warmup but not traded.
   * If the historicalCandles map already starts before startTime, those earlier
   * candles serve as warmup automatically.  Default: 0.
   */
  warmupCandles?: number;
}

export type ExitReason = 'SL' | 'TP' | 'SIGNAL' | 'LIQUIDATION' | 'FORCED_CLOSE';

export interface BacktestTrade {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  qty: number;
  leverage: number;
  /** Initial margin locked for this position (USDT). */
  margin: number;
  stopLoss: number;
  takeProfit: number;
  /** Raw price-move PnL before fees and funding. */
  grossPnl: number;
  /** Total entry + exit fees. */
  fees: number;
  /** Net funding received (+) or paid (−) over the hold period. */
  fundingPaid: number;
  /** Total slippage cost in USDT. */
  slippage: number;
  /** grossPnl − fees + fundingPaid */
  netPnl: number;
  /** Backward-compatible alias for grossPnl. */
  pnl: number;
  exitReason: ExitReason;
  openTime: number;
  closeTime: number;
  holdDurationMs: number;
  strategyId: string;
  signalId: string;
}

export interface BacktestMetrics {
  // Trade counts
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  // PnL breakdown
  totalPnl: number;
  totalFees: number;
  totalFundingPaid: number;
  totalSlippage: number;
  netPnl: number;
  totalReturn: number;           // % return on initial capital
  // Risk metrics
  maxDrawdown: number;           // % peak-to-trough equity drawdown
  maxDrawdownUsdt: number;       // Absolute USDT drawdown
  // Ratios
  sharpeRatio: number;
  sortinoRatio: number;
  calmarRatio: number;           // CAGR / maxDrawdown
  profitFactor: number;
  expectancy: number;            // Average netPnl per trade (USDT)
  // Trade statistics
  averageWin: number;
  averageLoss: number;
  largestWin: number;
  largestLoss: number;
  averageHoldDurationMs: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  // Operational
  liquidations: number;
  cancelledByRisk: number;
  // Growth
  finalCapital: number;
  cagr: number;                  // Compound Annual Growth Rate (%)
  annualizedVolatility: number;  // Annualized std-dev of daily returns (%)
}

export interface BacktestResult {
  runId: string;
  config: BacktestConfig;
  trades: BacktestTrade[];
  metrics: BacktestMetrics;
  /** Per-candle equity (realised + unrealised) and drawdown from peak. */
  equityCurve: Array<{ timestamp: number; equity: number; drawdown: number }>;
}

// ─── Internal simulation types ────────────────────────────────────────────────

interface SimPosition {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  qty: number;
  leverage: number;
  margin: number;
  stopLoss: number;
  takeProfit: number;
  /** Estimated liquidation price. */
  liqPrice: number;
  strategyId: string;
  signalId: string;
  openTime: number;
  entryFee: number;
  /** Cumulative funding paid (negative = cost). */
  fundingPaid: number;
  entrySlippage: number;
  /** Index of last funding period applied (floor(timestamp / FUNDING_INTERVAL_MS)). */
  lastFundingPeriod: number;
}

interface RiskState {
  currentDayStart: number;
  dailyPnl: number;
  dailyTrades: number;
  peakEquity: number;
  consecutiveLosses: number;
  isHalted: boolean;
  haltReason?: string;
}

// ─── Default configs ──────────────────────────────────────────────────────────

const DEFAULT_RISK: BacktestRiskConfig = {
  maxPositions:       5,
  maxDailyLossUsdt:   Infinity,
  maxDailyLossPct:    100,
  maxDrawdownPct:     100,
  maxDailyTrades:     0,
  consecutiveLossLimit: 0,
};

const DEFAULT_SIZING: BacktestPositionSizing = {
  mode:               'FIXED_FRACTIONAL',
  riskPercent:        1.0,
  maxPositionSizePct: 25,
};

// ─── BacktestEngine ───────────────────────────────────────────────────────────

export class BacktestEngine {

  /**
   * Run a backtest.
   *
   * @param config           Backtest configuration.
   * @param historicalCandles  Map of symbol → sorted Candle[].  May include
   *                          candles before config.startTime as warmup data.
   * @param fundingData       Optional map of symbol → [{timestamp, rate}] for
   *                          historically accurate funding simulation.
   */
  async run(
    config:           BacktestConfig,
    historicalCandles: Map<string, Candle[]>,
    fundingData?:     Map<string, Array<{ timestamp: number; rate: number }>>,
  ): Promise<BacktestResult> {
    const runId = uuidv4();
    logger.info(`Backtest started [${runId}]`, {
      symbols:   config.symbols,
      interval:  config.interval,
      from:      new Date(config.startTime).toISOString(),
      to:        new Date(config.endTime).toISOString(),
      capital:   config.initialCapital,
    });

    const sizing   = { ...DEFAULT_SIZING, ...config.positionSizing };
    const riskCfg  = { ...DEFAULT_RISK,   ...config.riskConfig };
    const fundRate = config.syntheticFundingRate ?? DEFAULT_FUNDING_RATE;

    // ── Instantiate strategies ───────────────────────────────────────────────
    const strategies = this.buildStrategies(config.strategyConfigs);

    // ── Candle aggregator for indicator context ──────────────────────────────
    const aggregator = new CandleAggregator();

    // Pre-seed with all provided candles so indicators have history from t=0.
    // The warmup window is simply any candle with openTime < config.startTime.
    for (const [symbol, candles] of historicalCandles) {
      const sorted = [...candles].sort((a, b) => a.openTime - b.openTime);
      aggregator.initFromHistorical(symbol, config.interval as Interval, sorted);
    }

    // ── Merge and sort candles across all symbols ────────────────────────────
    const allCandles: Candle[] = [];
    for (const candles of historicalCandles.values()) {
      allCandles.push(...candles.filter(c =>
        c.openTime >= config.startTime && c.openTime <= config.endTime,
      ));
    }
    allCandles.sort((a, b) => a.openTime - b.openTime);

    if (allCandles.length === 0) {
      logger.warn(`No candles in replay window [${runId}]`);
    }

    // ── Simulation state ─────────────────────────────────────────────────────
    let capital         = config.initialCapital;
    let lockedMargin    = 0;
    const openPositions = new Map<string, SimPosition>(); // positionId → SimPosition

    const trades: BacktestTrade[] = [];
    const equityCurve: Array<{ timestamp: number; equity: number; drawdown: number }> = [];

    const riskState: RiskState = {
      currentDayStart:   dayStartMs(config.startTime),
      dailyPnl:          0,
      dailyTrades:       0,
      peakEquity:        config.initialCapital,
      consecutiveLosses: 0,
      isHalted:          false,
    };

    let cancelledByRisk = 0;
    let liquidations    = 0;
    /** Last known close price per symbol — used for cross-symbol unrealized PnL. */
    const lastPrices = new Map<string, number>();

    // ── Main replay loop ─────────────────────────────────────────────────────
    for (const candle of allCandles) {
      const { symbol } = candle;
      lastPrices.set(symbol, parseFloat(candle.close));

      // Day rollover
      this.maybeRollDay(candle.openTime, riskState);

      // 1. Apply funding to positions on this symbol
      this.applyFunding(candle, openPositions, fundingData, fundRate);

      // 2. Check SL / TP / liquidation for positions on this symbol
      const closedNow = this.processExits(candle, openPositions, config);
      for (const { position, exitPrice, reason, exitSlippage } of closedNow) {
        const result = this.buildClosedTrade(
          position, exitPrice, reason, exitSlippage, candle.closeTime, config,
        );
        trades.push(result);
        capital      += result.grossPnl - result.fees + result.margin;
        lockedMargin -= position.margin;

        // Update risk state
        riskState.dailyPnl += result.netPnl;
        if (result.netPnl < 0) {
          riskState.consecutiveLosses++;
          if (riskCfg.consecutiveLossLimit > 0 &&
              riskState.consecutiveLosses >= riskCfg.consecutiveLossLimit) {
            riskState.isHalted  = true;
            riskState.haltReason = `${riskState.consecutiveLosses} consecutive losses`;
            logger.warn(`Backtest halted: ${riskState.haltReason}`);
          }
        } else {
          riskState.consecutiveLosses = 0;
        }

        if (reason === 'LIQUIDATION') liquidations++;

        // Notify strategy so maxConcurrentPositions stays accurate
        strategies.get(position.strategyId)?.decrementOpenPositions();
      }

      // Update equity and drawdown (include all symbols)
      const unrealizedPnl = this.computeAllUnrealizedPnl(openPositions, lastPrices);
      const equity        = capital + unrealizedPnl;
      if (equity > riskState.peakEquity) riskState.peakEquity = equity;
      const drawdownPct   = riskState.peakEquity > 0
        ? (riskState.peakEquity - equity) / riskState.peakEquity * 100
        : 0;
      equityCurve.push({ timestamp: candle.closeTime, equity, drawdown: drawdownPct });

      // Drawdown emergency halt
      if (!riskState.isHalted && drawdownPct >= riskCfg.maxDrawdownPct) {
        riskState.isHalted   = true;
        riskState.haltReason = `Drawdown ${drawdownPct.toFixed(2)}% ≥ ${riskCfg.maxDrawdownPct}%`;
        logger.warn(`Backtest halted: ${riskState.haltReason}`);
      }

      // 3. Feed candle to aggregator and generate signals
      aggregator.onCandleClosed(candle);

      if (riskState.isHalted) continue;

      const signals = this.collectSignals(candle, strategies, aggregator);

      // 4. Process incoming signals (open positions)
      for (const signal of signals) {
        if (signal.direction !== 'LONG' && signal.direction !== 'SHORT') continue;

        // Skip if we already have an open position on this symbol
        const alreadyOpen = [...openPositions.values()].some(
          p => p.symbol === symbol && p.strategyId === signal.strategyId,
        );
        if (alreadyOpen) continue;

        // Risk gate
        if (!this.canEnter(signal, riskState, riskCfg, openPositions, capital, equity)) {
          cancelledByRisk++;
          continue;
        }

        const strategy = strategies.get(signal.strategyId);
        if (!strategy?.canOpenPosition()) continue;

        // Compute position size
        const entryResult = this.computeEntry(signal, capital, lockedMargin, equity, sizing, config);
        if (!entryResult) { cancelledByRisk++; continue; }

        const { actualEntry, qty, margin, entryFee, entrySlippage, liqPrice } = entryResult;

        // Open position.
        // Fees are fully deducted when the position closes (via buildClosedTrade
        // which computes fees = entryFee + exitFee).  Only the margin is tracked
        // as locked capital here; we do NOT subtract entryFee separately to
        // avoid double-counting when the close P&L adjusts capital.
        lockedMargin += margin;

        const position: SimPosition = {
          id:                  uuidv4(),
          symbol,
          side:                signal.direction as 'LONG' | 'SHORT',
          entryPrice:          actualEntry,
          qty,
          leverage:            signal.leverage,
          margin,
          stopLoss:            parseFloat(signal.stopLoss),
          takeProfit:          parseFloat(signal.takeProfit),
          liqPrice,
          strategyId:          signal.strategyId,
          signalId:            signal.id,
          openTime:            candle.openTime,
          entryFee,
          fundingPaid:         0,
          entrySlippage,
          lastFundingPeriod:   Math.floor(candle.closeTime / FUNDING_INTERVAL_MS),
        };

        openPositions.set(position.id, position);
        riskState.dailyTrades++;
        strategy.incrementOpenPositions();

        logger.debug(`Opened ${signal.direction} ${symbol} @${actualEntry.toFixed(4)}`, {
          qty: qty.toFixed(6), leverage: signal.leverage, margin: margin.toFixed(2),
        });
      }
    }

    // ── Force-close remaining open positions at last available price ─────────
    for (const position of openPositions.values()) {
      const symCandles = historicalCandles.get(position.symbol) ?? [];
      const eligible   = symCandles.filter(c => c.openTime <= config.endTime);
      const lastCandle = eligible[eligible.length - 1];
      if (!lastCandle) continue;

      const exitPrice = parseFloat(lastCandle.close);
      const slip      = config.slippagePct / 100;
      const slippedExit = position.side === 'LONG'
        ? exitPrice * (1 - slip)
        : exitPrice * (1 + slip);

      const exitSlippage = Math.abs(slippedExit - exitPrice) * position.qty;
      const trade = this.buildClosedTrade(
        position, slippedExit, 'FORCED_CLOSE', exitSlippage, lastCandle.closeTime, config,
      );
      trades.push(trade);
      capital      += trade.grossPnl - trade.fees + trade.margin;
      lockedMargin -= position.margin;
      strategies.get(position.strategyId)?.decrementOpenPositions();
    }

    strategies.forEach(s => s.setStatus('DISABLED'));

    const result = this.computeMetrics(
      runId, config, trades, equityCurve, capital, cancelledByRisk, liquidations,
    );

    logger.info(`Backtest complete [${runId}]`, {
      trades:     result.metrics.totalTrades,
      netPnl:     result.metrics.netPnl.toFixed(2),
      totalReturn: result.metrics.totalReturn.toFixed(2) + '%',
      sharpe:     result.metrics.sharpeRatio.toFixed(3),
      maxDD:      result.metrics.maxDrawdown.toFixed(2) + '%',
      winRate:    (result.metrics.winRate * 100).toFixed(1) + '%',
    });

    return result;
  }

  // ─── Strategy management ──────────────────────────────────────────────────

  private buildStrategies(configs: StrategyConfig[]): Map<string, BaseStrategy> {
    const map = new Map<string, BaseStrategy>();
    for (const cfg of configs) {
      const Ctor = REGISTRY.get(cfg.name);
      if (!Ctor) {
        logger.warn(`Unknown strategy type: ${cfg.name} — skipped`);
        continue;
      }
      const strategy = new Ctor(cfg);
      strategy.initialize();
      map.set(cfg.id, strategy);
    }
    return map;
  }

  /** Evaluate all strategies for the given candle and return generated signals. */
  private collectSignals(
    candle:     Candle,
    strategies: Map<string, BaseStrategy>,
    aggregator: CandleAggregator,
  ): Signal[] {
    const signals: Signal[] = [];
    const ohlcv = aggregator.getOHLCV(candle.symbol, candle.interval as Interval, 500);
    if (ohlcv.closes.length === 0) return signals;

    const ctx: StrategyContext = {
      symbol:      candle.symbol,
      interval:    candle.interval as Interval,
      candle,
      closes:      ohlcv.closes,
      highs:       ohlcv.highs,
      lows:        ohlcv.lows,
      opens:       ohlcv.opens,
      volumes:     ohlcv.volumes,
      times:       ohlcv.times,
      candleCount: aggregator.getCandleCount(candle.symbol, candle.interval as Interval),
    };

    for (const [, strategy] of strategies) {
      if (!strategy.isEnabled) continue;
      if (!strategy.state.config.symbols.includes(candle.symbol)) continue;
      if (!strategy.state.config.intervals.includes(candle.interval)) continue;

      try {
        const signal = strategy.generateSignal(ctx);
        if (signal) signals.push(signal);
      } catch (err) {
        logger.error(`Strategy threw during backtest`, {
          strategyId: strategy.id,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return signals;
  }

  // ─── Exit processing ──────────────────────────────────────────────────────

  private processExits(
    candle:        Candle,
    openPositions: Map<string, SimPosition>,
    config:        BacktestConfig,
  ): Array<{ position: SimPosition; exitPrice: number; reason: ExitReason; exitSlippage: number }> {
    const closed: Array<{ position: SimPosition; exitPrice: number; reason: ExitReason; exitSlippage: number }> = [];
    const high  = parseFloat(candle.high);
    const low   = parseFloat(candle.low);
    const slip  = config.slippagePct / 100;

    for (const [id, pos] of openPositions) {
      if (pos.symbol !== candle.symbol) continue;

      let exitPrice:    number | null = null;
      let reason:       ExitReason | null = null;

      if (pos.side === 'LONG') {
        // Liquidation check (highest priority)
        if (low <= pos.liqPrice) {
          exitPrice = pos.liqPrice * (1 - slip);
          reason    = 'LIQUIDATION';
        } else {
          const slHit = low  <= pos.stopLoss;
          const tpHit = high >= pos.takeProfit;
          if (slHit && tpHit) {
            // Both hit: assume worst case (SL first — pessimistic)
            exitPrice = pos.stopLoss  * (1 - slip);
            reason    = 'SL';
          } else if (slHit) {
            exitPrice = pos.stopLoss  * (1 - slip);
            reason    = 'SL';
          } else if (tpHit) {
            exitPrice = pos.takeProfit * (1 - slip);
            reason    = 'TP';
          }
        }
      } else {
        // SHORT
        if (high >= pos.liqPrice) {
          exitPrice = pos.liqPrice * (1 + slip);
          reason    = 'LIQUIDATION';
        } else {
          const slHit = high >= pos.stopLoss;
          const tpHit = low  <= pos.takeProfit;
          if (slHit && tpHit) {
            exitPrice = pos.stopLoss  * (1 + slip);
            reason    = 'SL';
          } else if (slHit) {
            exitPrice = pos.stopLoss  * (1 + slip);
            reason    = 'SL';
          } else if (tpHit) {
            exitPrice = pos.takeProfit * (1 + slip);
            reason    = 'TP';
          }
        }
      }

      if (exitPrice !== null && reason !== null) {
        const rawExit = reason === 'SL' || reason === 'LIQUIDATION'
          ? (pos.side === 'LONG' ? pos.stopLoss : pos.stopLoss)
          : (pos.side === 'LONG' ? pos.takeProfit : pos.takeProfit);
        const exitSlippage = Math.abs(exitPrice - rawExit) * pos.qty;
        openPositions.delete(id);
        closed.push({ position: pos, exitPrice, reason, exitSlippage });
      }
    }

    return closed;
  }

  // ─── Funding ──────────────────────────────────────────────────────────────

  private applyFunding(
    candle:        Candle,
    openPositions: Map<string, SimPosition>,
    fundingData?:  Map<string, Array<{ timestamp: number; rate: number }>>,
    syntheticRate = DEFAULT_FUNDING_RATE,
  ): void {
    const currentPeriod = Math.floor(candle.closeTime / FUNDING_INTERVAL_MS);

    for (const pos of openPositions.values()) {
      if (pos.symbol !== candle.symbol) continue;
      if (currentPeriod <= pos.lastFundingPeriod) continue;

      // One or more 8h funding periods elapsed since last check
      const periodsElapsed = currentPeriod - pos.lastFundingPeriod;

      for (let p = 1; p <= periodsElapsed; p++) {
        const fundingTimestamp = (pos.lastFundingPeriod + p) * FUNDING_INTERVAL_MS;

        // Look up historical rate, or fall back to synthetic
        const rate = this.getFundingRate(
          pos.symbol, fundingTimestamp, fundingData, syntheticRate,
        );

        const price      = parseFloat(candle.close);
        const notional   = pos.qty * price;
        // LONG pays when rate > 0; SHORT receives when rate > 0
        const payment    = notional * rate * (pos.side === 'LONG' ? -1 : 1);
        pos.fundingPaid += payment;
      }

      pos.lastFundingPeriod = currentPeriod;
    }
  }

  private getFundingRate(
    symbol:        string,
    timestamp:     number,
    fundingData?:  Map<string, Array<{ timestamp: number; rate: number }>>,
    syntheticRate  = DEFAULT_FUNDING_RATE,
  ): number {
    if (!fundingData) return syntheticRate;
    const data = fundingData.get(symbol);
    if (!data || data.length === 0) return syntheticRate;

    // Find the entry whose timestamp is closest and ≤ the funding timestamp
    let best: { timestamp: number; rate: number } | undefined;
    for (const entry of data) {
      if (entry.timestamp <= timestamp) {
        if (!best || entry.timestamp > best.timestamp) best = entry;
      }
    }
    return best?.rate ?? syntheticRate;
  }

  // ─── Entry computation ────────────────────────────────────────────────────

  private computeEntry(
    signal:       Signal,
    capital:      number,
    lockedMargin: number,
    equity:       number,
    sizing:       BacktestPositionSizing,
    config:       BacktestConfig,
  ): {
    actualEntry:   number;
    qty:           number;
    margin:        number;
    entryFee:      number;
    entrySlippage: number;
    liqPrice:      number;
  } | null {
    const signalPrice = parseFloat(signal.entryPrice);
    const slippage    = config.slippagePct / 100;
    const direction   = signal.direction as 'LONG' | 'SHORT';

    // Apply slippage to entry: longs get a worse (higher) fill; shorts get lower
    const actualEntry = direction === 'LONG'
      ? signalPrice * (1 + slippage)
      : signalPrice * (1 - slippage);
    const entrySlippage = Math.abs(actualEntry - signalPrice);

    const availableMargin = Math.max(0, capital - lockedMargin);

    let qty: number;

    if (sizing.mode === 'FIXED_FRACTIONAL') {
      const result = PositionSizer.calculate({
        equity:            equity,
        availableMargin:   availableMargin,
        entryPrice:        actualEntry,
        stopLoss:          parseFloat(signal.stopLoss),
        leverage:          signal.leverage,
        direction,
        riskPercent:       sizing.riskPercent,
        maxNotionalUsdt:   sizing.maxPositionSizeUsdt,
        maxEquityPct:      sizing.maxPositionSizePct,
      });
      if (!result.valid || result.quantity.lte(0)) return null;
      qty = result.quantity.toNumber();

    } else if (sizing.mode === 'FIXED_NOTIONAL') {
      const notional = (sizing.fixedNotionalUsdt ?? 100) * signal.leverage;
      qty = notional / actualEntry;

    } else {
      // FIXED_PCT
      const notional = equity * ((sizing.fixedPct ?? 10) / 100) * signal.leverage;
      qty = notional / actualEntry;
    }

    if (qty <= 0) return null;

    const notional = qty * actualEntry;
    const margin   = notional / signal.leverage;

    // Reject if not enough available margin
    if (margin > availableMargin * 1.001) return null; // 0.1% tolerance

    const entryFee = notional * config.takerFee;
    if (capital - entryFee < 0) return null;

    // Liquidation price
    const liqPrice = direction === 'LONG'
      ? actualEntry * (1 - (1 - MAINTENANCE_MARGIN_RATE) / signal.leverage)
      : actualEntry * (1 + (1 - MAINTENANCE_MARGIN_RATE) / signal.leverage);

    return { actualEntry, qty, margin, entryFee, entrySlippage: entrySlippage * qty, liqPrice };
  }

  // ─── Trade record construction ────────────────────────────────────────────

  private buildClosedTrade(
    position:     SimPosition,
    exitPrice:    number,
    reason:       ExitReason,
    exitSlippage: number,
    closeTime:    number,
    config:       BacktestConfig,
  ): BacktestTrade {
    const grossPnl = position.side === 'LONG'
      ? (exitPrice - position.entryPrice) * position.qty
      : (position.entryPrice - exitPrice) * position.qty;

    const exitFee  = position.qty * exitPrice * config.takerFee;
    const fees     = position.entryFee + exitFee;
    const slippage = position.entrySlippage + exitSlippage;
    const netPnl   = grossPnl - fees + position.fundingPaid;

    return {
      id:               position.id,
      symbol:           position.symbol,
      side:             position.side,
      entryPrice:       position.entryPrice,
      exitPrice,
      qty:              position.qty,
      leverage:         position.leverage,
      margin:           position.margin,
      stopLoss:         position.stopLoss,
      takeProfit:       position.takeProfit,
      grossPnl,
      fees,
      fundingPaid:      position.fundingPaid,
      slippage,
      netPnl,
      pnl:              grossPnl,
      exitReason:       reason,
      openTime:         position.openTime,
      closeTime,
      holdDurationMs:   closeTime - position.openTime,
      strategyId:       position.strategyId,
      signalId:         position.signalId,
    };
  }

  // ─── Risk gate ────────────────────────────────────────────────────────────

  private canEnter(
    _signal:       Signal,
    risk:          RiskState,
    cfg:           BacktestRiskConfig,
    openPositions: Map<string, SimPosition>,
    capital:       number,
    equity:        number,
  ): boolean {
    if (risk.isHalted) return false;
    if (openPositions.size >= cfg.maxPositions) return false;
    if (cfg.maxDailyTrades > 0 && risk.dailyTrades >= cfg.maxDailyTrades) return false;
    if (risk.dailyPnl <= -Math.abs(cfg.maxDailyLossUsdt)) return false;
    if (equity > 0 && risk.dailyPnl / equity * 100 <= -Math.abs(cfg.maxDailyLossPct)) return false;
    if (capital <= 0) return false;
    return true;
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * Compute unrealized PnL across ALL open positions using the last-known
   * close price for each symbol.  Required for correct equity / drawdown when
   * multiple symbols are traded simultaneously.
   */
  private computeAllUnrealizedPnl(
    openPositions: Map<string, SimPosition>,
    lastPrices:    Map<string, number>,
  ): number {
    let total = 0;
    for (const pos of openPositions.values()) {
      const price = lastPrices.get(pos.symbol) ?? pos.entryPrice;
      total += pos.side === 'LONG'
        ? (price - pos.entryPrice) * pos.qty
        : (pos.entryPrice - price) * pos.qty;
    }
    return total;
  }

  private maybeRollDay(
    timestamp: number,
    risk:      RiskState,
  ): void {
    const dayStart = dayStartMs(timestamp);
    if (dayStart <= risk.currentDayStart) return;

    risk.currentDayStart = dayStart;
    risk.dailyPnl        = 0;
    risk.dailyTrades     = 0;

    // Re-evaluate halt from daily limits (new day clears them)
    if (risk.isHalted && risk.haltReason?.includes('daily')) {
      risk.isHalted   = false;
      risk.haltReason = undefined;
    }
  }

  // ─── Metrics ──────────────────────────────────────────────────────────────

  private computeMetrics(
    runId:           string,
    config:          BacktestConfig,
    trades:          BacktestTrade[],
    equityCurve:     Array<{ timestamp: number; equity: number; drawdown: number }>,
    finalCapital:    number,
    cancelledByRisk: number,
    liquidations:    number,
  ): BacktestResult {
    const winners = trades.filter(t => t.netPnl > 0);
    const losers  = trades.filter(t => t.netPnl <= 0);

    const totalPnl         = trades.reduce((s, t) => s + t.grossPnl, 0);
    const totalFees        = trades.reduce((s, t) => s + t.fees,     0);
    const totalFunding     = trades.reduce((s, t) => s + t.fundingPaid, 0);
    const totalSlippage    = trades.reduce((s, t) => s + t.slippage, 0);
    const netPnl           = trades.reduce((s, t) => s + t.netPnl,   0);
    const totalReturn      = (finalCapital - config.initialCapital) / config.initialCapital * 100;

    const avgWin  = winners.length
      ? winners.reduce((s, t) => s + t.netPnl, 0) / winners.length : 0;
    const avgLoss = losers.length
      ? Math.abs(losers.reduce((s, t) => s + t.netPnl, 0) / losers.length) : 0;
    const winRate = trades.length ? winners.length / trades.length : 0;

    // ── Drawdown ──────────────────────────────────────────────────────────────
    let peakEquity   = config.initialCapital;
    let maxDrawdown  = 0;
    let maxDrawdownUsdt = 0;
    for (const { equity } of equityCurve) {
      if (equity > peakEquity) peakEquity = equity;
      const dd     = (peakEquity - equity) / peakEquity * 100;
      const ddUsdt = peakEquity - equity;
      if (dd     > maxDrawdown)     maxDrawdown     = dd;
      if (ddUsdt > maxDrawdownUsdt) maxDrawdownUsdt = ddUsdt;
    }

    // ── Daily returns for Sharpe / Sortino / Volatility ───────────────────────
    const dailyEquity = this.aggregateDailyEquity(equityCurve);
    const dailyReturns = dailyEquity.slice(1).map(
      (eq, i) => ((eq - dailyEquity[i]!) / dailyEquity[i]!),
    );
    const annFactor      = Math.sqrt(365);
    const avgDailyReturn = dailyReturns.reduce((s, r) => s + r, 0) / (dailyReturns.length || 1);
    const stdDaily       = Math.sqrt(
      dailyReturns.reduce((s, r) => s + (r - avgDailyReturn) ** 2, 0) / (dailyReturns.length || 1),
    );
    const downReturns    = dailyReturns.filter(r => r < 0);
    const downDev        = Math.sqrt(
      downReturns.reduce((s, r) => s + r * r, 0) / (downReturns.length || 1),
    );

    const sharpeRatio  = stdDaily  > 0 ? (avgDailyReturn / stdDaily)  * annFactor : 0;
    const sortinoRatio = downDev   > 0 ? (avgDailyReturn / downDev)   * annFactor : 0;
    const annVol       = stdDaily  * annFactor * 100;

    // ── CAGR ──────────────────────────────────────────────────────────────────
    const durationYears = (config.endTime - config.startTime) / (365.25 * 24 * 3_600_000);
    const cagr          = durationYears > 0
      ? (Math.pow(finalCapital / config.initialCapital, 1 / durationYears) - 1) * 100
      : 0;

    const calmarRatio = maxDrawdown > 0 ? cagr / maxDrawdown : 0;

    // ── Expectancy ────────────────────────────────────────────────────────────
    const expectancy = winRate * avgWin - (1 - winRate) * avgLoss;

    // ── Consecutive win/loss streaks ──────────────────────────────────────────
    let maxConsecWins   = 0;
    let maxConsecLosses = 0;
    let consWins = 0, consLosses = 0;
    for (const t of trades) {
      if (t.netPnl > 0) {
        consWins++;
        consLosses = 0;
        if (consWins > maxConsecWins) maxConsecWins = consWins;
      } else {
        consLosses++;
        consWins = 0;
        if (consLosses > maxConsecLosses) maxConsecLosses = consLosses;
      }
    }

    const avgHold = trades.length
      ? trades.reduce((s, t) => s + t.holdDurationMs, 0) / trades.length : 0;

    return {
      runId,
      config,
      trades,
      metrics: {
        totalTrades:            trades.length,
        winningTrades:          winners.length,
        losingTrades:           losers.length,
        winRate,
        totalPnl,
        totalFees,
        totalFundingPaid:       totalFunding,
        totalSlippage,
        netPnl,
        totalReturn,
        maxDrawdown,
        maxDrawdownUsdt,
        sharpeRatio,
        sortinoRatio,
        calmarRatio,
        profitFactor:           avgLoss > 0 ? avgWin / avgLoss : 0,
        expectancy,
        averageWin:             avgWin,
        averageLoss:            -avgLoss,
        largestWin:             winners.length ? Math.max(...winners.map(t => t.netPnl)) : 0,
        largestLoss:            losers.length  ? Math.min(...losers.map(t => t.netPnl))  : 0,
        averageHoldDurationMs:  avgHold,
        maxConsecutiveWins:     maxConsecWins,
        maxConsecutiveLosses:   maxConsecLosses,
        liquidations,
        cancelledByRisk,
        finalCapital,
        cagr,
        annualizedVolatility:   annVol,
      },
      equityCurve,
    };
  }

  /** Collapse per-candle equity into one data point per UTC day (last candle of each day). */
  private aggregateDailyEquity(
    equityCurve: Array<{ timestamp: number; equity: number }>,
  ): number[] {
    if (equityCurve.length === 0) return [];
    const dailyMap = new Map<number, number>();
    for (const { timestamp, equity } of equityCurve) {
      const day = dayStartMs(timestamp);
      dailyMap.set(day, equity); // overwrites with each candle — last of day wins
    }
    return [...dailyMap.values()];
  }
}
