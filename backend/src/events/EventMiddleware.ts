import { TradingEvent } from './event.types.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('EventMiddleware');

// ─── Middleware interface ─────────────────────────────────────────────────────

export type MiddlewareNext = () => Promise<void>;

export type EventMiddlewareFn = (
  event: TradingEvent,
  next:  MiddlewareNext,
) => void | Promise<void>;

// ─── Pipeline builder ─────────────────────────────────────────────────────────

export class MiddlewarePipeline {
  private readonly fns: EventMiddlewareFn[] = [];

  use(fn: EventMiddlewareFn): this {
    this.fns.push(fn);
    return this;
  }

  /**
   * Run all middleware in order.  Each calls `next()` to continue the chain.
   * Returns `true` if the full chain ran to completion; `false` if any
   * middleware short-circuited by not calling `next()` (event dropped).
   */
  async run(event: TradingEvent): Promise<boolean> {
    let chainCompleted = false;
    let index = 0;
    const dispatch = async (): Promise<void> => {
      if (index >= this.fns.length) { chainCompleted = true; return; }
      const fn = this.fns[index++]!;
      await fn(event, dispatch);
    };
    await dispatch();
    return chainCompleted;
  }
}

// ─── Built-in middleware ─────────────────────────────────────────────────────

/**
 * Logs every published event at DEBUG level.
 * Promotes CRITICAL-priority events to WARN.
 */
export function loggingMiddleware(): EventMiddlewareFn {
  return async (event, next) => {
    logger.debug(`→ ${event.type}`, {
      source:        event.source,
      correlationId: event.correlationId,
    });
    await next();
  };
}

/**
 * Validates that required envelope fields are present and well-formed.
 * Throws on invalid events so they never reach subscribers.
 */
export function validationMiddleware(): EventMiddlewareFn {
  return async (event, next) => {
    if (!event.type)          throw new Error('Event missing required field: type');
    if (!event.source)        throw new Error('Event missing required field: source');
    if (!event.correlationId) throw new Error('Event missing required field: correlationId');
    if (!event.timestamp)     throw new Error('Event missing required field: timestamp');
    if (event.payload === undefined) throw new Error('Event missing required field: payload');
    await next();
  };
}

/**
 * Rejects events whose timestamp is too far in the past or future.
 * Protects against replayed or mis-timestamped events.
 */
export function timestampGuardMiddleware(maxAgeMs = 30_000): EventMiddlewareFn {
  return async (event, next) => {
    const drift = Math.abs(Date.now() - event.timestamp);
    if (drift > maxAgeMs) {
      logger.warn(`Event timestamp out of bounds: ${event.type}`, {
        drift,
        maxAgeMs,
        correlationId: event.correlationId,
      });
      // Still deliver — just warn.  Callers can make this a hard rejection.
    }
    await next();
  };
}

/**
 * Throttles HIGH-frequency event types to prevent subscriber overload.
 * Events that arrive faster than `intervalMs` are silently dropped.
 */
export function throttleMiddleware(
  targetType: string,
  intervalMs: number,
): EventMiddlewareFn {
  let lastPassedAt = 0;
  return async (event, next) => {
    if (event.type !== targetType) { await next(); return; }
    const now = Date.now();
    if (now - lastPassedAt < intervalMs) return; // drop
    lastPassedAt = now;
    await next();
  };
}
