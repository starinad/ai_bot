/**
 * EventBus — Core event-driven messaging backbone.
 *
 * Architecture:
 *   publish()
 *     → middleware pipeline (validation, logging, …)
 *     → CRITICAL: synchronous dispatch
 *     → else: enqueue at priority tier (CRITICAL/HIGH/NORMAL/LOW)
 *
 *   EventQueue drains in priority order
 *     → for each event → dispatchToHandlers()
 *       → HandlerRegistry.getMatching() — exact + wildcard
 *       → per-handler: circuit breaker check → filter → timeout race
 *         → success: recordSuccess, update metrics
 *         → failure: recordFailure → maybe open circuit → DeadLetterQueue
 *
 *   DeadLetterQueue: periodic retry with exponential backoff.
 *
 * Thread model: Node.js is single-threaded.  "Async" here means deferred
 * via the event loop (nextTick / setImmediate / setTimeout), not threads.
 */

import { v4 as uuidv4 }   from 'uuid';
import { EventType, EventPriority, getPriority } from './event.constants.js';
import { TradingEvent, PayloadOf }              from './event.types.js';
import { EventQueue }                           from './EventQueue.js';
import { HandlerRegistry, AsyncHandler, SubscribeOptions }    from './HandlerRegistry.js';
import { DeadLetterQueue }                                     from './DeadLetterQueue.js';
import { EventMetrics }                                        from './EventMetrics.js';
import { MiddlewarePipeline, loggingMiddleware, validationMiddleware } from './EventMiddleware.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('EventBus');

// ─── Configuration ────────────────────────────────────────────────────────────

export interface EventBusConfig {
  /** Audit log ring-buffer capacity. */
  auditLogSize?: number;
  /** How often (ms) to check the DLQ for retry-eligible entries. */
  dlqRetryIntervalMs?: number;
  /** Disable built-in validation middleware (for tests). */
  skipValidation?: boolean;
  /** Disable built-in logging middleware (for tests). */
  skipLogging?: boolean;
}

const DEFAULTS: Required<EventBusConfig> = {
  auditLogSize:      10_000,
  dlqRetryIntervalMs: 15_000,
  skipValidation:    false,
  skipLogging:       false,
};

// ─── EventBus ────────────────────────────────────────────────────────────────

export class EventBus {
  private readonly queue:    EventQueue;
  private readonly registry: HandlerRegistry;
  private readonly dlq:      DeadLetterQueue;
  private readonly metrics:  EventMetrics;
  private readonly pipeline: MiddlewarePipeline;

  // In-memory rolling audit log
  private readonly auditLog: TradingEvent[]  = [];
  private readonly auditLogSize: number;

  // Request-reply pending awaits
  private readonly pendingReplies = new Map<
    string, // correlationId
    { resolve: (event: TradingEvent) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private dlqRetryTimer?: ReturnType<typeof setInterval>;

  constructor(config: EventBusConfig = {}) {
    const cfg = { ...DEFAULTS, ...config };
    this.auditLogSize = cfg.auditLogSize;

    this.metrics  = new EventMetrics();
    this.registry = new HandlerRegistry(this.metrics);
    this.dlq      = new DeadLetterQueue();
    this.queue    = new EventQueue();
    this.pipeline = new MiddlewarePipeline();

    // Built-in middleware (order matters)
    if (!cfg.skipValidation) this.pipeline.use(validationMiddleware());
    if (!cfg.skipLogging)    this.pipeline.use(loggingMiddleware());

    // Wire queue drain → handler dispatch
    this.queue.onDrain((entry) => this.dispatchToHandlers(entry.event));

    // DLQ retry loop
    this.dlqRetryTimer = setInterval(
      () => void this.retryDeadLetters(),
      cfg.dlqRetryIntervalMs,
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Publish
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Publish an event.  The event envelope is constructed here; callers only
   * supply the type, payload, and source component name.
   *
   * CRITICAL-priority events bypass the queue and are dispatched synchronously
   * so that an EMERGENCY_HALT is never delayed by a backlogged queue.
   */
  publish<T extends TradingEvent['type']>(
    type:          T,
    payload:       PayloadOf<T>,
    source:        string,
    correlationId?: string,
  ): void {
    const event = this.buildEnvelope(type, payload, source, correlationId);
    const priority = getPriority(type as EventType);

    this.audit(event);
    this.metrics.recordPublish(type as EventType);

    // Run middleware pipeline; if it short-circuits (no next() call) the event is dropped.
    this.runPipeline(event)
      .then((passed) => {
        if (!passed) {
          this.metrics.recordDropped(type as EventType);
          return;
        }
        if (priority === EventPriority.CRITICAL) {
          // Synchronous delivery — immediately dispatch on the current call stack
          logger.warn(`[CRITICAL] ${type}`, { source, correlationId: event.correlationId });
          void this.dispatchToHandlers(event);
        } else {
          const enqueued = this.queue.enqueue(event, priority);
          if (!enqueued) {
            this.metrics.recordDropped(type as EventType);
            logger.warn(`Queue full — event dropped: ${type}`, { priority });
          }
        }
      })
      .catch((err: Error) => {
        logger.error(`Middleware rejected event: ${type}`, { error: err.message });
      });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Subscribe / Unsubscribe
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Subscribe to an event type or a wildcard pattern.
   *
   * Patterns:
   *   `'market:*'`  — all market events
   *   `'order:*'`   — all order lifecycle events
   *   `'*'`         — every event (use sparingly)
   *   `'risk:approval'` — exact type
   *
   * Returns an unsubscribe function.
   */
  subscribe<T extends TradingEvent>(
    pattern:        T['type'] | string,
    handler:        AsyncHandler<T>,
    subscriberName?: string,
  ): () => void;

  subscribe<T extends TradingEvent>(
    pattern:        T['type'] | string,
    handler:        AsyncHandler<T>,
    options?:       SubscribeOptions,
  ): () => void;

  subscribe<T extends TradingEvent>(
    pattern:  T['type'] | string,
    handler:  AsyncHandler<T>,
    nameOrOpts?: string | SubscribeOptions,
  ): () => void {
    const options: SubscribeOptions =
      typeof nameOrOpts === 'string'
        ? { name: nameOrOpts }
        : nameOrOpts ?? {};

    const id = this.registry.register(pattern, handler, options, false);
    return () => this.registry.unregister(id);
  }

  /**
   * Subscribe to the next matching event, then auto-unsubscribe.
   * Resolves with the event; rejects if `timeoutMs` elapses.
   */
  once<T extends TradingEvent>(
    pattern:   T['type'] | string,
    timeoutMs = 30_000,
    filter?:   (event: T) => boolean,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let id: string;
      const timer = setTimeout(() => {
        this.registry.unregister(id);
        reject(new Error(`EventBus.once timed out waiting for "${pattern}" (${timeoutMs}ms)`));
      }, timeoutMs);

      id = this.registry.register<T>(
        pattern,
        (event: T) => {
          if (filter && !filter(event)) return;
          clearTimeout(timer);
          this.registry.unregister(id);
          resolve(event);
        },
        { name: `once:${pattern}` },
        true, // once flag (informational only — we self-unsubscribe above)
      );
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Request / Reply
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Publish a request event and wait for a correlated reply event.
   * The reply is matched via `correlationId`.
   *
   * Example:
   *   const approval = await bus.request(
   *     EVENT_TYPES.STRATEGY_SIGNAL, signal, 'TradingEngine',
   *     EVENT_TYPES.RISK_APPROVAL,
   *   );
   */
  async request<TReq extends TradingEvent['type'], TRep extends TradingEvent>(
    requestType:  TReq,
    payload:      PayloadOf<TReq>,
    source:       string,
    replyType:    TRep['type'],
    timeoutMs:    number = 10_000,
  ): Promise<TRep> {
    const correlationId = uuidv4();

    const reply = new Promise<TRep>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(correlationId);
        reject(new Error(
          `EventBus.request timed out: no "${replyType}" received within ${timeoutMs}ms`,
        ));
      }, timeoutMs);

      // Register a one-shot subscription matched on correlationId
      const unsub = this.subscribe<TRep>(
        replyType,
        (event: TRep) => {
          if (event.correlationId !== correlationId) return;
          clearTimeout(timer);
          unsub();
          this.pendingReplies.delete(correlationId);
          resolve(event);
        },
        { name: `reply:${replyType}:${correlationId.slice(0, 8)}` },
      );

      this.pendingReplies.set(correlationId, {
        resolve: (e) => resolve(e as TRep),
        timer,
      });
    });

    this.publish(requestType, payload, source, correlationId);
    return reply;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Middleware
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Attach additional publish-time middleware.
   * Called in the order attached, before the event enters the queue.
   */
  use(fn: import('./EventMiddleware.js').EventMiddlewareFn): this {
    this.pipeline.use(fn);
    return this;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Dead Letter Queue
  // ═══════════════════════════════════════════════════════════════════════════

  getDeadLetterQueue(): DeadLetterQueue { return this.dlq; }

  /** Manually trigger a single DLQ entry for re-delivery. */
  replayDeadLetter(entryId: string): boolean {
    const event = this.dlq.replay(entryId);
    if (!event) return false;
    logger.info(`Replaying DLQ entry: ${entryId}`, { type: event.type });
    void this.dispatchToHandlers(event);
    return true;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Observability
  // ═══════════════════════════════════════════════════════════════════════════

  getMetrics() {
    return this.metrics.snapshot(this.queue.metrics(), this.registry.size);
  }

  getAuditLog(limit = 100): TradingEvent[] {
    return this.auditLog.slice(-limit);
  }

  getAuditLogByType(type: EventType, limit = 50): TradingEvent[] {
    return this.auditLog
      .filter(e => e.type === type)
      .slice(-limit);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Lifecycle
  // ═══════════════════════════════════════════════════════════════════════════

  destroy(): void {
    if (this.dlqRetryTimer) clearInterval(this.dlqRetryTimer);
    // Cancel all pending request-reply timeouts
    for (const { timer } of this.pendingReplies.values()) clearTimeout(timer);
    this.pendingReplies.clear();
    logger.info('EventBus destroyed');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Internal
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Dispatch one event to all matching handlers in priority order.
   * Each handler is isolated: a failure in one does not prevent others.
   */
  private async dispatchToHandlers(event: TradingEvent): Promise<void> {
    const handlers = this.registry.getMatching(event.type);
    if (handlers.length === 0) return;

    await Promise.allSettled(
      handlers.map(reg => this.deliverToHandler(reg, event)),
    );
  }

  /** Deliver one event to one handler, enforcing circuit breaker and timeout. */
  private async deliverToHandler(
    reg:   import('./HandlerRegistry.js').HandlerRegistration,
    event: TradingEvent,
  ): Promise<void> {
    // Circuit breaker gate
    if (!this.registry.canDeliver(reg.id)) {
      logger.debug(`Handler circuit OPEN, skipping: ${reg.name}`, { type: event.type });
      return;
    }

    // Optional filter predicate
    if (reg.filter && !reg.filter(event)) return;

    const start = Date.now();
    try {
      if (reg.timeoutMs > 0) {
        await this.withTimeout(reg.handler(event), reg.timeoutMs, reg.name);
      } else {
        await reg.handler(event);
      }

      const latency = Date.now() - start;
      this.registry.recordSuccess(reg.id);
      this.metrics.recordDelivery(event.type as EventType, latency, reg.id);
    } catch (err) {
      const error    = err instanceof Error ? err : new Error(String(err));
      const newState = this.registry.recordFailure(reg.id);
      this.metrics.recordError(event.type as EventType, reg.id, error.message);

      logger.error(`Handler error [${newState}]: ${reg.name}`, {
        type:          event.type,
        correlationId: event.correlationId,
        error:         error.message,
      });

      // Only DLQ on first failure (CLOSED→OPEN transition or HALF_OPEN failure)
      if (newState === 'OPEN') {
        this.metrics.recordDeadLetter(event.type as EventType);
        this.dlq.push(event, reg.id, reg.name, error);
      }
    }
  }

  /** Race a promise against a timeout.  Rejects with a timeout error. */
  private withTimeout(
    promise: void | Promise<void>,
    ms:      number,
    label:   string,
  ): Promise<void> {
    if (!promise) return Promise.resolve();
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Handler timeout after ${ms}ms: ${label}`)), ms),
    );
    return Promise.race([promise, timeout]);
  }

  /** Retry DLQ entries that are due for another attempt. */
  private async retryDeadLetters(): Promise<void> {
    const due = this.dlq.getDueForRetry();
    if (due.length === 0) return;

    logger.info(`DLQ retry: ${due.length} event(s) due`);

    for (const entry of due) {
      const handlers = this.registry.getMatching(entry.event.type);
      const target   = handlers.find(h => h.id === entry.handlerId);

      if (!target) {
        // Handler was unregistered — resolve as no longer relevant
        this.dlq.resolve(entry.id);
        continue;
      }

      try {
        await target.handler(entry.event);
        this.dlq.resolve(entry.id);
        logger.info(`DLQ entry resolved: ${entry.id}`, { type: entry.event.type });
      } catch {
        if (entry.retryCount >= 3) {
          this.dlq.markExhausted(entry.id);
          logger.warn(`DLQ entry exhausted: ${entry.id}`, { type: entry.event.type });
        }
      }
    }
  }

  /** Run the middleware pipeline. Returns true if chain completed, false if dropped. */
  private runPipeline(event: TradingEvent): Promise<boolean> {
    return this.pipeline.run(event);
  }

  private buildEnvelope<T extends TradingEvent['type']>(
    type:           T,
    payload:        PayloadOf<T>,
    source:         string,
    correlationId?: string,
  ): TradingEvent {
    return {
      type,
      timestamp:     Date.now(),
      source,
      correlationId: correlationId ?? uuidv4(),
      payload,
    } as TradingEvent;
  }

  private audit(event: TradingEvent): void {
    this.auditLog.push(event);
    if (this.auditLog.length > this.auditLogSize) this.auditLog.shift();
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────
export const eventBus = new EventBus();
