import { EventType } from './event.constants.js';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface EventTypeMetrics {
  publishCount:    number;
  deliveryCount:   number;
  errorCount:      number;
  deadLetterCount: number;
  droppedCount:    number;
  /** Min observed handler latency in ms. */
  minLatencyMs:    number;
  /** Max observed handler latency in ms. */
  maxLatencyMs:    number;
  /** Exponential moving average of handler latency. */
  avgLatencyMs:    number;
  /** p95 approximated from a rolling window sample. */
  p95LatencyMs:    number;
  lastPublishedAt: number;
  lastDeliveredAt: number;
}

export interface HandlerMetrics {
  name:             string;
  eventType:        string;
  deliveryCount:    number;
  errorCount:       number;
  avgLatencyMs:     number;
  circuitState:     'CLOSED' | 'OPEN' | 'HALF_OPEN';
  lastErrorMessage: string;
  lastErrorAt:      number;
}

export interface QueueMetrics {
  critical: number;
  high:     number;
  normal:   number;
  low:      number;
  total:    number;
}

export interface BusMetrics {
  publishCount:     number;
  deliveryCount:    number;
  errorCount:       number;
  deadLetterCount:  number;
  droppedCount:     number;
  subscriberCount:  number;
  uptime:           number;
  queue:            QueueMetrics;
  byEventType:      Record<string, EventTypeMetrics>;
  byHandler:        HandlerMetrics[];
}

// ─── Rolling latency window ───────────────────────────────────────────────────

const LATENCY_WINDOW = 128; // samples kept per event type

class LatencyWindow {
  private readonly samples: number[] = [];

  record(ms: number): void {
    this.samples.push(ms);
    if (this.samples.length > LATENCY_WINDOW) this.samples.shift();
  }

  min(): number { return this.samples.length ? Math.min(...this.samples) : 0; }
  max(): number { return this.samples.length ? Math.max(...this.samples) : 0; }
  avg(): number {
    if (!this.samples.length) return 0;
    return this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
  }
  p95(): number {
    if (!this.samples.length) return 0;
    const sorted = [...this.samples].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  }
}

// ─── EventMetrics ────────────────────────────────────────────────────────────

export class EventMetrics {
  private readonly startedAt = Date.now();
  private readonly typeMetrics = new Map<EventType, EventTypeMetrics>();
  private readonly typeWindows  = new Map<EventType, LatencyWindow>();
  private readonly handlerMetrics = new Map<string, HandlerMetrics>(); // handlerId -> metrics

  // Global counters
  private globalPublish   = 0;
  private globalDelivery  = 0;
  private globalError     = 0;
  private globalDead      = 0;
  private globalDropped   = 0;

  // ─── Record events ─────────────────────────────────────────────────────────

  recordPublish(type: EventType): void {
    this.globalPublish++;
    const m = this.getOrCreate(type);
    m.publishCount++;
    m.lastPublishedAt = Date.now();
  }

  recordDelivery(type: EventType, latencyMs: number, handlerId: string): void {
    this.globalDelivery++;
    const m  = this.getOrCreate(type);
    const lw = this.getOrCreateWindow(type);
    m.deliveryCount++;
    m.lastDeliveredAt = Date.now();
    lw.record(latencyMs);
    m.minLatencyMs  = lw.min();
    m.maxLatencyMs  = lw.max();
    m.avgLatencyMs  = lw.avg();
    m.p95LatencyMs  = lw.p95();

    const hm = this.handlerMetrics.get(handlerId);
    if (hm) {
      hm.deliveryCount++;
      // EMA of latency (α = 0.2)
      hm.avgLatencyMs = hm.avgLatencyMs === 0
        ? latencyMs
        : 0.8 * hm.avgLatencyMs + 0.2 * latencyMs;
    }
  }

  recordError(type: EventType, handlerId: string, message: string): void {
    this.globalError++;
    const m = this.getOrCreate(type);
    m.errorCount++;

    const hm = this.handlerMetrics.get(handlerId);
    if (hm) {
      hm.errorCount++;
      hm.lastErrorMessage = message;
      hm.lastErrorAt      = Date.now();
    }
  }

  recordDeadLetter(type: EventType): void {
    this.globalDead++;
    const m = this.getOrCreate(type);
    m.deadLetterCount++;
  }

  recordDropped(type: EventType): void {
    this.globalDropped++;
    const m = this.getOrCreate(type);
    m.droppedCount++;
  }

  // ─── Handler registry ──────────────────────────────────────────────────────

  registerHandler(id: string, name: string, eventType: string): void {
    this.handlerMetrics.set(id, {
      name,
      eventType,
      deliveryCount: 0,
      errorCount:    0,
      avgLatencyMs:  0,
      circuitState:  'CLOSED',
      lastErrorMessage: '',
      lastErrorAt:   0,
    });
  }

  unregisterHandler(id: string): void {
    this.handlerMetrics.delete(id);
  }

  updateCircuitState(id: string, state: 'CLOSED' | 'OPEN' | 'HALF_OPEN'): void {
    const hm = this.handlerMetrics.get(id);
    if (hm) hm.circuitState = state;
  }

  // ─── Query ─────────────────────────────────────────────────────────────────

  snapshot(queueMetrics: QueueMetrics, subscriberCount: number): BusMetrics {
    const byEventType: Record<string, EventTypeMetrics> = {};
    for (const [type, m] of this.typeMetrics.entries()) {
      byEventType[type] = { ...m };
    }

    return {
      publishCount:    this.globalPublish,
      deliveryCount:   this.globalDelivery,
      errorCount:      this.globalError,
      deadLetterCount: this.globalDead,
      droppedCount:    this.globalDropped,
      subscriberCount,
      uptime:          Date.now() - this.startedAt,
      queue:           queueMetrics,
      byEventType,
      byHandler:       [...this.handlerMetrics.values()],
    };
  }

  // ─── Private helpers ───────────────────────────────────────────────────────

  private getOrCreate(type: EventType): EventTypeMetrics {
    let m = this.typeMetrics.get(type);
    if (!m) {
      m = {
        publishCount: 0, deliveryCount: 0, errorCount: 0,
        deadLetterCount: 0, droppedCount: 0,
        minLatencyMs: 0, maxLatencyMs: 0, avgLatencyMs: 0, p95LatencyMs: 0,
        lastPublishedAt: 0, lastDeliveredAt: 0,
      };
      this.typeMetrics.set(type, m);
    }
    return m;
  }

  private getOrCreateWindow(type: EventType): LatencyWindow {
    let w = this.typeWindows.get(type);
    if (!w) { w = new LatencyWindow(); this.typeWindows.set(type, w); }
    return w;
  }
}
