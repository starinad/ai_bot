import { v4 as uuidv4 } from 'uuid';
import { TradingEvent } from './event.types.js';
import { EventPriority } from './event.constants.js';
import { EventMetrics } from './EventMetrics.js';

// ─── Types ───────────────────────────────────────────────────────────────────

export type AsyncHandler<T extends TradingEvent = TradingEvent> =
  (event: T) => void | Promise<void>;

export interface SubscribeOptions {
  /** Human-readable name for debugging and metrics. */
  name?: string;
  /**
   * Execution priority among handlers on the same event type.
   * Lower value = called first.  Defaults to EventPriority.NORMAL.
   */
  priority?: EventPriority;
  /**
   * Maximum ms a handler may run before it is considered hung.
   * The promise is raced against this timeout; the event goes to the DLQ.
   * 0 = no timeout.  Defaults to 5000.
   */
  timeoutMs?: number;
  /**
   * Optional predicate — the handler is skipped when this returns false.
   * Useful for symbol-scoped subscriptions without separate event types.
   */
  filter?: (event: TradingEvent) => boolean;
}

// ─── Circuit Breaker ─────────────────────────────────────────────────────────

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

interface CircuitBreaker {
  state:         CircuitState;
  failures:      number;
  lastFailureAt: number;
  nextAttemptAt: number;
}

const CB_FAILURE_THRESHOLD = 5;
const CB_COOLDOWN_MS       = 30_000;

function makeCircuitBreaker(): CircuitBreaker {
  return { state: 'CLOSED', failures: 0, lastFailureAt: 0, nextAttemptAt: 0 };
}

// ─── Registration record ─────────────────────────────────────────────────────

export interface HandlerRegistration {
  id:         string;
  /** Exact event type string or a glob: `'market:*'` / `'*'` */
  pattern:    string;
  handler:    AsyncHandler;
  name:       string;
  priority:   EventPriority;
  timeoutMs:  number;
  filter?:    (event: TradingEvent) => boolean;
  circuit:    CircuitBreaker;
  once:       boolean;
}

// ─── HandlerRegistry ─────────────────────────────────────────────────────────

export class HandlerRegistry {
  /** All active registrations, keyed by handler ID. */
  private readonly registrations = new Map<string, HandlerRegistration>();

  constructor(private readonly metrics: EventMetrics) {}

  // ─── Subscribe / Unsubscribe ──────────────────────────────────────────────

  register<T extends TradingEvent>(
    pattern: string,
    handler: AsyncHandler<T>,
    options: SubscribeOptions = {},
    once = false,
  ): string {
    const id = uuidv4();
    const name = options.name ?? `handler:${pattern}:${id.slice(0, 8)}`;

    const registration: HandlerRegistration = {
      id,
      pattern,
      handler: handler as AsyncHandler,
      name,
      priority:  options.priority  ?? EventPriority.NORMAL,
      timeoutMs: options.timeoutMs ?? 5_000,
      filter:    options.filter,
      circuit:   makeCircuitBreaker(),
      once,
    };

    this.registrations.set(id, registration);
    this.metrics.registerHandler(id, name, pattern);
    return id;
  }

  unregister(handlerId: string): void {
    this.registrations.delete(handlerId);
    this.metrics.unregisterHandler(handlerId);
  }

  get size(): number { return this.registrations.size; }

  // ─── Matching ─────────────────────────────────────────────────────────────

  /**
   * Return all registrations that match the given event type string,
   * sorted by handler priority (lowest value first = highest priority).
   */
  getMatching(eventType: string): HandlerRegistration[] {
    const matches: HandlerRegistration[] = [];

    for (const reg of this.registrations.values()) {
      if (this.patternMatches(reg.pattern, eventType)) {
        matches.push(reg);
      }
    }

    // Sort: lower EventPriority number = higher urgency = called first
    matches.sort((a, b) => a.priority - b.priority);
    return matches;
  }

  // ─── Circuit breaker management ───────────────────────────────────────────

  /** Called after a successful delivery. */
  recordSuccess(handlerId: string): void {
    const reg = this.registrations.get(handlerId);
    if (!reg) return;

    const cb = reg.circuit;
    cb.failures = 0;

    if (cb.state !== 'CLOSED') {
      cb.state = 'CLOSED';
      this.metrics.updateCircuitState(handlerId, 'CLOSED');
    }
  }

  /** Called when a handler throws or times out.  Returns the new circuit state. */
  recordFailure(handlerId: string): CircuitState {
    const reg = this.registrations.get(handlerId);
    if (!reg) return 'CLOSED';

    const cb = reg.circuit;
    cb.failures++;
    cb.lastFailureAt = Date.now();

    if (cb.state === 'HALF_OPEN' || cb.failures >= CB_FAILURE_THRESHOLD) {
      cb.state         = 'OPEN';
      cb.nextAttemptAt = Date.now() + CB_COOLDOWN_MS;
      this.metrics.updateCircuitState(handlerId, 'OPEN');
    }

    return cb.state;
  }

  /**
   * Checks whether a registration is currently allowed to process an event,
   * advancing OPEN → HALF_OPEN automatically when the cooldown expires.
   */
  canDeliver(handlerId: string): boolean {
    const reg = this.registrations.get(handlerId);
    if (!reg) return false;

    const cb = reg.circuit;
    if (cb.state === 'CLOSED') return true;

    if (cb.state === 'OPEN' && Date.now() >= cb.nextAttemptAt) {
      cb.state = 'HALF_OPEN';
      this.metrics.updateCircuitState(handlerId, 'HALF_OPEN');
    }

    // HALF_OPEN: allow one probe through to test recovery
    return cb.state === 'HALF_OPEN';
  }

  // ─── Pattern matching ─────────────────────────────────────────────────────
  // Supported patterns:
  //   '*'          — matches everything
  //   'market:*'   — matches any event whose type starts with 'market:'
  //   'order:*'    — matches 'order:filled', 'order:cancelled', …
  //   'signal:*'   — matches 'signal:generated', 'signal:rejected'
  //   exact string — matches only that type

  private patternMatches(pattern: string, eventType: string): boolean {
    if (pattern === '*') return true;
    if (pattern === eventType) return true;
    if (pattern.endsWith(':*')) {
      const prefix = pattern.slice(0, -1); // 'market:' (includes colon)
      return eventType.startsWith(prefix);
    }
    return false;
  }
}
