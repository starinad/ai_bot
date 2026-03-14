import { createLogger } from '../utils/logger.js';
import { eventBus } from '../events/EventBus.js';
import { EVENT_TYPES } from '../events/event.constants.js';
import {
  REQUEST_WEIGHT_LIMIT_PER_MINUTE,
  ORDER_COUNT_LIMIT_10S,
  ORDER_COUNT_LIMIT_1MIN,
  RATE_LIMIT_WARNING_THRESHOLD,
} from './binance.constants.js';

const logger = createLogger('RateLimiter');

interface WeightEntry {
  weight: number;
  timestamp: number;
}

export class RateLimiter {
  private weightBucket: WeightEntry[] = [];
  private orderCount10s: number[] = [];
  private orderCount1m: number[] = [];

  async consumeWeight(weight: number): Promise<void> {
    this.cleanBuckets();
    const currentWeight = this.currentWeight();

    if (currentWeight + weight > REQUEST_WEIGHT_LIMIT_PER_MINUTE) {
      const waitMs = this.msUntilWeightAvailable(weight);
      logger.warn(`Rate limit: waiting ${waitMs}ms for weight budget`, { weight, currentWeight });
      await this.sleep(waitMs);
    }

    const warnThreshold = REQUEST_WEIGHT_LIMIT_PER_MINUTE * RATE_LIMIT_WARNING_THRESHOLD;
    if (currentWeight + weight > warnThreshold) {
      eventBus.publish(
        EVENT_TYPES.API_RATE_LIMIT_WARNING,
        {
          usedWeight: currentWeight + weight,
          limit: REQUEST_WEIGHT_LIMIT_PER_MINUTE,
          resetMs: this.msUntilReset(),
        },
        'RateLimiter',
      );
    }

    this.weightBucket.push({ weight, timestamp: Date.now() });
  }

  async consumeOrderSlot(): Promise<void> {
    this.cleanBuckets();

    const now = Date.now();
    const count10s = this.orderCount10s.filter(t => now - t < 10_000).length;
    const count1m = this.orderCount1m.filter(t => now - t < 60_000).length;

    if (count10s >= ORDER_COUNT_LIMIT_10S) {
      const oldest10s = this.orderCount10s[0];
      const waitMs = 10_000 - (now - oldest10s) + 100;
      logger.warn(`Order rate limit (10s): waiting ${waitMs}ms`);
      await this.sleep(waitMs);
    }

    if (count1m >= ORDER_COUNT_LIMIT_1MIN) {
      const oldest1m = this.orderCount1m[0];
      const waitMs = 60_000 - (now - oldest1m) + 100;
      logger.warn(`Order rate limit (1m): waiting ${waitMs}ms`);
      await this.sleep(waitMs);
    }

    const ts = Date.now();
    this.orderCount10s.push(ts);
    this.orderCount1m.push(ts);
  }

  currentWeight(): number {
    this.cleanBuckets();
    return this.weightBucket.reduce((sum, e) => sum + e.weight, 0);
  }

  updateFromHeaders(headers: Record<string, string>): void {
    const used = headers['x-mbx-used-weight-1m'];
    if (used) {
      const usedWeight = parseInt(used, 10);
      if (!isNaN(usedWeight)) {
        logger.debug(`Binance reports used weight: ${usedWeight}/${REQUEST_WEIGHT_LIMIT_PER_MINUTE}`);
      }
    }
  }

  private cleanBuckets(): void {
    const now = Date.now();
    const oneMinAgo = now - 60_000;
    const tenSecAgo = now - 10_000;
    this.weightBucket = this.weightBucket.filter(e => e.timestamp > oneMinAgo);
    this.orderCount10s = this.orderCount10s.filter(t => t > tenSecAgo);
    this.orderCount1m = this.orderCount1m.filter(t => t > oneMinAgo);
  }

  private msUntilWeightAvailable(needed: number): number {
    const sorted = [...this.weightBucket].sort((a, b) => a.timestamp - b.timestamp);
    let total = this.currentWeight();
    for (const entry of sorted) {
      if (total + needed <= REQUEST_WEIGHT_LIMIT_PER_MINUTE) break;
      const expiresAt = entry.timestamp + 60_000;
      total -= entry.weight;
      return Math.max(0, expiresAt - Date.now() + 100);
    }
    return 0;
  }

  private msUntilReset(): number {
    if (this.weightBucket.length === 0) return 0;
    const oldest = Math.min(...this.weightBucket.map(e => e.timestamp));
    return Math.max(0, oldest + 60_000 - Date.now());
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
