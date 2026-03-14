/**
 * StrategyOptimizer — exhaustive grid search over strategy parameter spaces.
 *
 * Capabilities:
 *  - Grid search: Cartesian product of all supplied parameter arrays
 *  - Parameter sweep: vary one parameter while holding others fixed
 *  - Multi-strategy head-to-head: compare different strategy types with their
 *    own parameter grids in a single optimisation pass
 *  - Configurable objective function (Sharpe, net PnL, Calmar, etc.)
 *  - Bounded concurrency so the process doesn't OOM on large grids
 *  - Walk-forward validation: optional in-sample / out-of-sample split
 *  - Outputs ranked OptimizationResult[] sorted by objective value
 */

import { v4 as uuidv4 }           from 'uuid';
import { createLogger }            from '../utils/logger.js';
import { BacktestEngine }          from './BacktestEngine.js';
import {
  BacktestConfig,
  BacktestMetrics,
  BacktestResult,
} from './BacktestEngine.js';
import { StrategyConfig }          from '../core/types/strategy.types.js';
import { Candle }                  from '../core/types/index.js';

const logger = createLogger('StrategyOptimizer');

// ─── Public types ─────────────────────────────────────────────────────────────

/**
 * Numeric parameter grid for one strategy.
 * Each key is a parameter name; the value is an array of candidate values.
 *
 * @example
 * { fastPeriod: [5, 8, 13], slowPeriod: [21, 34, 55] }
 */
export type ParameterGrid = Record<string, (number | string | boolean)[]>;

/** Which metric to optimise for. */
export type ObjectiveMetric =
  | 'sharpeRatio'
  | 'sortinoRatio'
  | 'calmarRatio'
  | 'netPnl'
  | 'totalReturn'
  | 'profitFactor'
  | 'winRate'
  | 'expectancy'
  | 'maxDrawdown';   // Minimised when direction = 'minimize'

/**
 * Per-strategy optimisation target: which strategy name to instantiate,
 * its fixed non-grid parameters, and the grid of values to search.
 */
export interface StrategyOptimizationTarget {
  /** Must match a key in the BacktestEngine REGISTRY (e.g. 'EMACrossover'). */
  strategyName: string;
  /**
   * Base StrategyConfig fields (id/name/description/version/symbols/intervals
   * etc.).  The `parameters` field will be merged with each grid combination.
   */
  baseConfig: Omit<StrategyConfig, 'parameters'> & { parameters?: Record<string, number | string | boolean> };
  /** Parameter grid — arrays of values to try for each parameter key. */
  parameterGrid: ParameterGrid;
}

export interface OptimizationConfig {
  /** Backtest configuration shared across all runs (fees, slippage, capital…). */
  baseBacktestConfig: Omit<BacktestConfig, 'strategyConfigs'>;

  /** One or more strategy targets.  Multiple entries = multi-strategy search. */
  strategies: StrategyOptimizationTarget[];

  /**
   * The metric to rank results by.
   * Default: 'sharpeRatio'
   */
  objective?: ObjectiveMetric;

  /**
   * Whether to maximise or minimise the objective.
   * 'minimize' is useful for 'maxDrawdown'.
   * Default: 'maximize'
   */
  direction?: 'maximize' | 'minimize';

  /**
   * Maximum number of BacktestEngine runs in flight at once.
   * Default: 4
   */
  maxConcurrency?: number;

  /**
   * How many top results to return per strategy.
   * 0 = return all.  Default: 10
   */
  topN?: number;

  /**
   * Walk-forward validation split.
   * If provided the optimizer runs grid search on the in-sample window
   * [baseBacktestConfig.startTime .. splitTimestamp) and then validates the
   * top-N in-sample results on the out-of-sample window
   * [splitTimestamp .. baseBacktestConfig.endTime].
   */
  walkForwardSplit?: {
    splitTimestamp: number;
    /** How many top in-sample results to validate out-of-sample. Default: 5 */
    validateTopN?: number;
  };

  /**
   * Minimum trades threshold — results with fewer trades are discarded.
   * Prevents overfitting to configurations that happen to win on 1–2 trades.
   * Default: 10
   */
  minTrades?: number;
}

/** A single optimisation result for one parameter combination + strategy. */
export interface OptimizationResult {
  /** Unique run identifier. */
  runId: string;
  /** Strategy name from the REGISTRY. */
  strategyName: string;
  /** The StrategyConfig used for this run. */
  strategyConfig: StrategyConfig;
  /** The concrete parameters tested (superset of grid values). */
  parameters: Record<string, number | string | boolean>;
  /** Full backtest metrics from this run. */
  metrics: BacktestMetrics;
  /** The value of the chosen objective metric. */
  objectiveValue: number;
  /** 1-based rank across all results for this strategy (best = 1). */
  rank: number;
  /** Present when walk-forward validation was performed. */
  outOfSampleMetrics?: BacktestMetrics;
  /** Composite score combining in-sample and out-of-sample objectives. */
  validatedScore?: number;
}

/** Aggregated output from a full optimisation run. */
export interface OptimizationReport {
  optimizationId: string;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  objective: ObjectiveMetric;
  direction: 'maximize' | 'minimize';
  totalCombinations: number;
  runsCompleted: number;
  runsFailed: number;
  runsFiltered: number;   // Below minTrades threshold
  /** Best results per strategy, sorted by rank. */
  resultsByStrategy: Record<string, OptimizationResult[]>;
  /** Overall best result across all strategies. */
  bestOverall: OptimizationResult | null;
  /** Sensitivity analysis: how much each parameter affects the objective. */
  parameterSensitivity: Record<string, Record<string, ParameterSensitivity>>;
}

export interface ParameterSensitivity {
  /** Average objective value when this parameter equals this value. */
  meanObjective: number;
  /** Standard deviation of objectives when param = value. */
  stdObjective: number;
  /** Number of runs contributing to this estimate. */
  count: number;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/** Cartesian product of value arrays in a ParameterGrid. */
function cartesianProduct(grid: ParameterGrid): Record<string, number | string | boolean>[] {
  const keys = Object.keys(grid);
  if (keys.length === 0) return [{}];

  const combos: Record<string, number | string | boolean>[] = [{}];

  for (const key of keys) {
    const values = grid[key];
    const expanded: Record<string, number | string | boolean>[] = [];
    for (const combo of combos) {
      for (const value of values) {
        expanded.push({ ...combo, [key]: value });
      }
    }
    combos.length = 0;
    combos.push(...expanded);
  }

  return combos;
}

/** Extract the numeric objective value from metrics. */
function getObjectiveValue(metrics: BacktestMetrics, objective: ObjectiveMetric): number {
  const raw = metrics[objective];
  // maxDrawdown is already a positive %, return as-is (caller handles direction)
  return typeof raw === 'number' && isFinite(raw) ? raw : -Infinity;
}

/** Run up to `limit` promises at a time. */
async function pooled<T>(
  tasks: Array<() => Promise<T>>,
  limit: number,
): Promise<Array<{ result?: T; error?: Error }>> {
  const results: Array<{ result?: T; error?: Error }> = new Array(tasks.length);
  let index = 0;

  async function worker(): Promise<void> {
    while (index < tasks.length) {
      const taskIndex = index++;
      try {
        results[taskIndex] = { result: await tasks[taskIndex]() };
      } catch (err) {
        results[taskIndex] = { error: err instanceof Error ? err : new Error(String(err)) };
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/** Compute sensitivity: for each parameter and each distinct value, compute mean/std of objective. */
function computeSensitivity(
  results: OptimizationResult[],
): Record<string, Record<string, ParameterSensitivity>> {
  // Group by parameter → value → objectiveValues[]
  const buckets = new Map<string, Map<string, number[]>>();

  for (const r of results) {
    for (const [param, value] of Object.entries(r.parameters)) {
      const key = String(value);
      if (!buckets.has(param)) buckets.set(param, new Map());
      const byValue = buckets.get(param)!;
      if (!byValue.has(key)) byValue.set(key, []);
      byValue.get(key)!.push(r.objectiveValue);
    }
  }

  const sensitivity: Record<string, Record<string, ParameterSensitivity>> = {};

  for (const [param, byValue] of buckets) {
    sensitivity[param] = {};
    for (const [valueKey, vals] of byValue) {
      const n = vals.length;
      const mean = vals.reduce((s, v) => s + v, 0) / n;
      const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(n - 1, 1);
      sensitivity[param][valueKey] = {
        meanObjective: mean,
        stdObjective: Math.sqrt(variance),
        count: n,
      };
    }
  }

  return sensitivity;
}

// ─── StrategyOptimizer ────────────────────────────────────────────────────────

export class StrategyOptimizer {
  private readonly engine: BacktestEngine;

  constructor() {
    this.engine = new BacktestEngine();
  }

  // ── Main entry point ──────────────────────────────────────────────────────

  /**
   * Run a full optimisation.
   *
   * @param config  Optimisation configuration.
   * @param historicalCandles  Candle data keyed by symbol.  Must cover the full
   *   date range in baseBacktestConfig (plus any warmup).
   * @param fundingData  Optional per-symbol historical funding rates.
   */
  async optimize(
    config: OptimizationConfig,
    historicalCandles: Map<string, Candle[]>,
    fundingData?: Map<string, Array<{ timestamp: number; rate: number }>>,
  ): Promise<OptimizationReport> {
    const optimizationId = uuidv4();
    const startedAt = Date.now();

    const objective   = config.objective   ?? 'sharpeRatio';
    const direction   = config.direction   ?? 'maximize';
    const concurrency = config.maxConcurrency ?? 4;
    const topN        = config.topN        ?? 10;
    const minTrades   = config.minTrades   ?? 10;

    logger.info('Optimization started', {
      optimizationId,
      strategies: config.strategies.map(s => s.strategyName),
      objective,
      direction,
      concurrency,
    });

    // ── Build all run descriptors ──────────────────────────────────────────

    interface RunDescriptor {
      strategyTarget: StrategyOptimizationTarget;
      parameters: Record<string, number | string | boolean>;
      inSampleConfig: BacktestConfig;
    }

    const descriptors: RunDescriptor[] = [];

    for (const target of config.strategies) {
      const combinations = cartesianProduct(target.parameterGrid);

      for (const params of combinations) {
        const mergedParams = {
          ...(target.baseConfig.parameters ?? {}),
          ...params,
        };

        const strategyConfig: StrategyConfig = {
          ...target.baseConfig,
          name: target.strategyName,
          parameters: mergedParams,
        };

        const backtestConfig: BacktestConfig = {
          ...config.baseBacktestConfig,
          // Use in-sample window if walk-forward is configured
          endTime: config.walkForwardSplit
            ? config.walkForwardSplit.splitTimestamp
            : config.baseBacktestConfig.endTime,
          strategyConfigs: [strategyConfig],
        };

        descriptors.push({
          strategyTarget: target,
          parameters: mergedParams,
          inSampleConfig: backtestConfig,
        });
      }
    }

    const totalCombinations = descriptors.length;
    logger.info(`Total parameter combinations: ${totalCombinations}`);

    // ── Execute in-sample runs ─────────────────────────────────────────────

    const tasks = descriptors.map((desc) => async (): Promise<BacktestResult> =>
      this.engine.run(desc.inSampleConfig, historicalCandles, fundingData),
    );

    const rawResults = await pooled(tasks, concurrency);

    let runsCompleted = 0;
    let runsFailed    = 0;
    let runsFiltered  = 0;

    const allResults: OptimizationResult[] = [];

    for (let i = 0; i < rawResults.length; i++) {
      const { result, error } = rawResults[i];
      if (error || !result) {
        runsFailed++;
        logger.warn('Backtest run failed', {
          strategyName: descriptors[i].strategyTarget.strategyName,
          parameters: descriptors[i].parameters,
          error: error?.message,
        });
        continue;
      }

      runsCompleted++;

      if (result.metrics.totalTrades < minTrades) {
        runsFiltered++;
        continue;
      }

      const objectiveValue = getObjectiveValue(result.metrics, objective);

      allResults.push({
        runId: result.runId,
        strategyName: descriptors[i].strategyTarget.strategyName,
        strategyConfig: result.config.strategyConfigs[0],
        parameters: descriptors[i].parameters,
        metrics: result.metrics,
        objectiveValue,
        rank: 0, // Assigned below
      });
    }

    // ── Walk-forward out-of-sample validation ─────────────────────────────

    if (config.walkForwardSplit) {
      const validateN = config.walkForwardSplit.validateTopN ?? 5;
      await this.runWalkForwardValidation(
        allResults,
        config,
        historicalCandles,
        fundingData,
        objective,
        direction,
        validateN,
        concurrency,
      );
    }

    // ── Rank results per strategy ─────────────────────────────────────────

    const resultsByStrategy: Record<string, OptimizationResult[]> = {};

    for (const r of allResults) {
      if (!resultsByStrategy[r.strategyName]) {
        resultsByStrategy[r.strategyName] = [];
      }
      resultsByStrategy[r.strategyName].push(r);
    }

    for (const strategyName of Object.keys(resultsByStrategy)) {
      const list = resultsByStrategy[strategyName];

      list.sort((a, b) => {
        const scoreA = config.walkForwardSplit ? (a.validatedScore ?? a.objectiveValue) : a.objectiveValue;
        const scoreB = config.walkForwardSplit ? (b.validatedScore ?? b.objectiveValue) : b.objectiveValue;
        return direction === 'maximize' ? scoreB - scoreA : scoreA - scoreB;
      });

      // Assign ranks and truncate to topN
      list.forEach((r, idx) => { r.rank = idx + 1; });
      if (topN > 0) {
        resultsByStrategy[strategyName] = list.slice(0, topN);
      }
    }

    // ── Find best overall ─────────────────────────────────────────────────

    let bestOverall: OptimizationResult | null = null;
    for (const list of Object.values(resultsByStrategy)) {
      if (list.length === 0) continue;
      const candidate = list[0];
      if (!bestOverall) {
        bestOverall = candidate;
        continue;
      }
      const scoreA = config.walkForwardSplit
        ? (bestOverall.validatedScore ?? bestOverall.objectiveValue)
        : bestOverall.objectiveValue;
      const scoreB = config.walkForwardSplit
        ? (candidate.validatedScore ?? candidate.objectiveValue)
        : candidate.objectiveValue;
      if (direction === 'maximize' ? scoreB > scoreA : scoreB < scoreA) {
        bestOverall = candidate;
      }
    }

    // ── Parameter sensitivity ─────────────────────────────────────────────

    const parameterSensitivity = computeSensitivity(allResults);

    // ── Assemble report ───────────────────────────────────────────────────

    const completedAt = Date.now();

    const report: OptimizationReport = {
      optimizationId,
      startedAt,
      completedAt,
      durationMs: completedAt - startedAt,
      objective,
      direction,
      totalCombinations,
      runsCompleted,
      runsFailed,
      runsFiltered,
      resultsByStrategy,
      bestOverall,
      parameterSensitivity,
    };

    logger.info('Optimization completed', {
      optimizationId,
      durationMs: report.durationMs,
      totalCombinations,
      runsCompleted,
      runsFailed,
      runsFiltered,
      bestStrategy: bestOverall?.strategyName,
      bestObjective: bestOverall?.objectiveValue,
    });

    return report;
  }

  // ── Parameter sweep ───────────────────────────────────────────────────────

  /**
   * Vary a single parameter across a range while holding all other parameters
   * fixed at their base values.  Useful for sensitivity curves.
   *
   * @param strategyTarget  Must have baseConfig.parameters set as base values.
   * @param sweepParam  The parameter to sweep.
   * @param sweepValues  Values to test for that parameter.
   */
  async sweep(
    baseBacktestConfig: Omit<BacktestConfig, 'strategyConfigs'>,
    strategyTarget: StrategyOptimizationTarget,
    sweepParam: string,
    sweepValues: (number | string | boolean)[],
    historicalCandles: Map<string, Candle[]>,
    fundingData?: Map<string, Array<{ timestamp: number; rate: number }>>,
    objective: ObjectiveMetric = 'sharpeRatio',
  ): Promise<Array<{ value: number | string | boolean; metrics: BacktestMetrics; objectiveValue: number }>> {
    logger.info(`Parameter sweep: ${strategyTarget.strategyName}.${sweepParam}`, {
      values: sweepValues,
      objective,
    });

    const baseParams = strategyTarget.baseConfig.parameters ?? {};

    const results: Array<{ value: number | string | boolean; metrics: BacktestMetrics; objectiveValue: number }> = [];

    for (const v of sweepValues) {
      const params = { ...baseParams, [sweepParam]: v };
      const strategyConfig: StrategyConfig = {
        ...strategyTarget.baseConfig,
        name: strategyTarget.strategyName,
        parameters: params,
      };
      const backtestConfig: BacktestConfig = {
        ...baseBacktestConfig,
        strategyConfigs: [strategyConfig],
      };

      try {
        const result = await this.engine.run(backtestConfig, historicalCandles, fundingData);
        results.push({
          value: v,
          metrics: result.metrics,
          objectiveValue: getObjectiveValue(result.metrics, objective),
        });
      } catch (err) {
        logger.warn(`Sweep failed for ${sweepParam}=${v}`, { error: (err as Error).message });
      }
    }

    return results;
  }

  // ── Multi-strategy comparison ─────────────────────────────────────────────

  /**
   * Run each strategy in `strategies` with their default (base) parameters
   * and return a ranked comparison.  No grid search is performed.
   *
   * Useful for quickly identifying which strategy family fits a symbol best
   * before committing to a full grid search.
   */
  async compareStrategies(
    baseBacktestConfig: Omit<BacktestConfig, 'strategyConfigs'>,
    strategies: StrategyOptimizationTarget[],
    historicalCandles: Map<string, Candle[]>,
    fundingData?: Map<string, Array<{ timestamp: number; rate: number }>>,
    objective: ObjectiveMetric = 'sharpeRatio',
    direction: 'maximize' | 'minimize' = 'maximize',
  ): Promise<OptimizationResult[]> {
    logger.info('Multi-strategy comparison', {
      strategies: strategies.map(s => s.strategyName),
      objective,
    });

    const results: OptimizationResult[] = [];

    for (const target of strategies) {
      const params = target.baseConfig.parameters ?? {};
      const strategyConfig: StrategyConfig = {
        ...target.baseConfig,
        name: target.strategyName,
        parameters: params,
      };
      const backtestConfig: BacktestConfig = {
        ...baseBacktestConfig,
        strategyConfigs: [strategyConfig],
      };

      try {
        const result = await this.engine.run(backtestConfig, historicalCandles, fundingData);
        results.push({
          runId: result.runId,
          strategyName: target.strategyName,
          strategyConfig,
          parameters: params,
          metrics: result.metrics,
          objectiveValue: getObjectiveValue(result.metrics, objective),
          rank: 0,
        });
      } catch (err) {
        logger.warn(`Strategy comparison failed: ${target.strategyName}`, {
          error: (err as Error).message,
        });
      }
    }

    results.sort((a, b) =>
      direction === 'maximize'
        ? b.objectiveValue - a.objectiveValue
        : a.objectiveValue - b.objectiveValue,
    );

    results.forEach((r, i) => { r.rank = i + 1; });

    return results;
  }

  // ── Private: walk-forward validation ─────────────────────────────────────

  private async runWalkForwardValidation(
    inSampleResults: OptimizationResult[],
    config: OptimizationConfig,
    historicalCandles: Map<string, Candle[]>,
    fundingData: Map<string, Array<{ timestamp: number; rate: number }>> | undefined,
    objective: ObjectiveMetric,
    direction: 'maximize' | 'minimize',
    validateN: number,
    concurrency: number,
  ): Promise<void> {
    const split = config.walkForwardSplit!;

    // Group by strategy and pick top validateN in-sample results to validate
    const byStrategy = new Map<string, OptimizationResult[]>();
    for (const r of inSampleResults) {
      if (!byStrategy.has(r.strategyName)) byStrategy.set(r.strategyName, []);
      byStrategy.get(r.strategyName)!.push(r);
    }

    const toValidate: OptimizationResult[] = [];
    for (const list of byStrategy.values()) {
      list.sort((a, b) =>
        direction === 'maximize'
          ? b.objectiveValue - a.objectiveValue
          : a.objectiveValue - b.objectiveValue,
      );
      toValidate.push(...list.slice(0, validateN));
    }

    logger.info(`Walk-forward: validating ${toValidate.length} candidates out-of-sample`);

    const tasks = toValidate.map((r) => async (): Promise<BacktestResult> => {
      const backtestConfig: BacktestConfig = {
        ...config.baseBacktestConfig,
        startTime: split.splitTimestamp,
        endTime: config.baseBacktestConfig.endTime,
        strategyConfigs: [r.strategyConfig],
      };
      return this.engine.run(backtestConfig, historicalCandles, fundingData);
    });

    const oos = await pooled(tasks, concurrency);

    for (let i = 0; i < toValidate.length; i++) {
      const { result, error } = oos[i];
      if (error || !result) {
        logger.warn('Out-of-sample validation failed', { error: error?.message });
        continue;
      }
      toValidate[i].outOfSampleMetrics = result.metrics;
      const oosObjective = getObjectiveValue(result.metrics, objective);
      const isObjective  = toValidate[i].objectiveValue;
      // Composite: 40% in-sample weight + 60% out-of-sample weight
      toValidate[i].validatedScore = 0.4 * isObjective + 0.6 * oosObjective;
    }
  }
}
