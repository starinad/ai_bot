// ─── EMA ────────────────────────────────────────────────────────────────────

export function ema(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const result: number[] = [];
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  result.push(prev);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    result.push(prev);
  }
  return result;
}

export function emaLast(values: number[], period: number): number | undefined {
  const arr = ema(values, period);
  return arr.length > 0 ? arr[arr.length - 1] : undefined;
}

// ─── SMA ────────────────────────────────────────────────────────────────────

export function sma(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const result: number[] = [];
  for (let i = period - 1; i < values.length; i++) {
    const slice = values.slice(i - period + 1, i + 1);
    result.push(slice.reduce((a, b) => a + b, 0) / period);
  }
  return result;
}

export function smaLast(values: number[], period: number): number | undefined {
  const arr = sma(values, period);
  return arr.length > 0 ? arr[arr.length - 1] : undefined;
}

// ─── ATR ────────────────────────────────────────────────────────────────────

export function atr(highs: number[], lows: number[], closes: number[], period: number): number[] {
  if (highs.length < period + 1) return [];
  const trs: number[] = [];
  for (let i = 1; i < highs.length; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
    trs.push(tr);
  }
  const result: number[] = [];
  let prev = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  result.push(prev);
  for (let i = period; i < trs.length; i++) {
    prev = (prev * (period - 1) + trs[i]) / period;
    result.push(prev);
  }
  return result;
}

export function atrLast(highs: number[], lows: number[], closes: number[], period: number): number | undefined {
  const arr = atr(highs, lows, closes, period);
  return arr.length > 0 ? arr[arr.length - 1] : undefined;
}

// ─── RSI ────────────────────────────────────────────────────────────────────

export function rsi(values: number[], period: number): number[] {
  if (values.length < period + 1) return [];
  const result: number[] = [];
  let avgGain = 0, avgLoss = 0;

  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;

  const firstRsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  result.push(firstRsi);

  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rsiVal = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    result.push(rsiVal);
  }
  return result;
}

export function rsiLast(values: number[], period: number): number | undefined {
  const arr = rsi(values, period);
  return arr.length > 0 ? arr[arr.length - 1] : undefined;
}

// ─── Bollinger Bands ─────────────────────────────────────────────────────────

export interface BollingerBands {
  upper: number;
  middle: number;
  lower: number;
  width: number;
  percentB: number;
}

export function bollingerBands(values: number[], period = 20, stdDevMult = 2): BollingerBands | undefined {
  if (values.length < period) return undefined;
  const slice = values.slice(-period);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / period;
  const stdDev = Math.sqrt(variance);
  const upper = mean + stdDevMult * stdDev;
  const lower = mean - stdDevMult * stdDev;
  const lastPrice = values[values.length - 1];
  const width = upper - lower;
  const percentB = width === 0 ? 0.5 : (lastPrice - lower) / width;
  return { upper, middle: mean, lower, width, percentB };
}

// ─── MACD ────────────────────────────────────────────────────────────────────

export interface MACDResult {
  macd: number;
  signal: number;
  histogram: number;
}

/**
 * Full MACD line, signal line, and histogram arrays.
 * All three arrays are aligned (same length); index 0 is the oldest bar for
 * which a complete signal value exists.
 */
export function macd(
  values:       number[],
  fastPeriod  = 12,
  slowPeriod  = 26,
  signalPeriod = 9,
): { macdLine: number[]; signalLine: number[]; histogram: number[] } {
  const fastEma = ema(values, fastPeriod);
  const slowEma = ema(values, slowPeriod);
  if (fastEma.length === 0 || slowEma.length === 0) {
    return { macdLine: [], signalLine: [], histogram: [] };
  }
  const offset   = fastEma.length - slowEma.length;
  const macdLine = slowEma.map((s, i) => fastEma[i + offset]! - s);
  const signalLine = ema(macdLine, signalPeriod);
  if (signalLine.length === 0) {
    return { macdLine: [], signalLine: [], histogram: [] };
  }
  const sigOffset = macdLine.length - signalLine.length;
  const histogram = signalLine.map((sig, i) => macdLine[i + sigOffset]! - sig);
  return { macdLine: macdLine.slice(sigOffset), signalLine, histogram };
}

export function macdLast(
  values: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): MACDResult | undefined {
  const fastEma = ema(values, fastPeriod);
  const slowEma = ema(values, slowPeriod);
  if (fastEma.length === 0 || slowEma.length === 0) return undefined;

  const offset = fastEma.length - slowEma.length;
  const macdLine = slowEma.map((s, i) => fastEma[i + offset] - s);
  const signalLine = ema(macdLine, signalPeriod);
  if (signalLine.length === 0) return undefined;

  const macdVal = macdLine[macdLine.length - 1];
  const signalVal = signalLine[signalLine.length - 1];
  return { macd: macdVal, signal: signalVal, histogram: macdVal - signalVal };
}
