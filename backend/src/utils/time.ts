import { Interval } from '../core/types/index.js';

export function now(): number {
  return Date.now();
}

export function intervalToMs(interval: Interval): number {
  const map: Record<Interval, number> = {
    '1m':  60_000,
    '3m':  180_000,
    '5m':  300_000,
    '15m': 900_000,
    '30m': 1_800_000,
    '1h':  3_600_000,
    '2h':  7_200_000,
    '4h':  14_400_000,
    '6h':  21_600_000,
    '8h':  28_800_000,
    '12h': 43_200_000,
    '1d':  86_400_000,
    '3d':  259_200_000,
    '1w':  604_800_000,
    '1M':  2_592_000_000,
  };
  return map[interval];
}

export function candleOpenTime(timestamp: number, interval: Interval): number {
  const ms = intervalToMs(interval);
  return Math.floor(timestamp / ms) * ms;
}

export function candleCloseTime(timestamp: number, interval: Interval): number {
  return candleOpenTime(timestamp, interval) + intervalToMs(interval) - 1;
}

export function dayStartMs(timestamp: number): number {
  const d = new Date(timestamp);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

export function formatDuration(ms: number): string {
  if (ms < 1_000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)}m`;
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)}h`;
  return `${(ms / 86_400_000).toFixed(1)}d`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
