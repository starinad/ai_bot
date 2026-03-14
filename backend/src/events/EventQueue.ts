import { EventPriority } from './event.constants.js';
import { TradingEvent } from './event.types.js';
import { QueueMetrics } from './EventMetrics.js';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface QueueEntry {
  event:     TradingEvent;
  priority:  EventPriority;
  enqueuedAt: number;
}

type DrainCallback = (entry: QueueEntry) => Promise<void>;

// ─── Capacity limits per priority bucket ─────────────────────────────────────
const CAPACITY: Record<EventPriority, number> = {
  [EventPriority.CRITICAL]: 64,
  [EventPriority.HIGH]:     512,
  [EventPriority.NORMAL]:   2_048,
  [EventPriority.LOW]:      4_096,
};

// ─── EventQueue ──────────────────────────────────────────────────────────────
// Priority-ordered FIFO queue.  Higher-priority buckets are always drained
// before lower-priority ones.  Each bucket is capacity-bounded — overflow
// entries are dropped and counted.

export class EventQueue {
  private readonly buckets: Map<EventPriority, QueueEntry[]> = new Map([
    [EventPriority.CRITICAL, []],
    [EventPriority.HIGH,     []],
    [EventPriority.NORMAL,   []],
    [EventPriority.LOW,      []],
  ]);

  private processing = false;
  private droppedCount = 0;
  private drainCallback: DrainCallback | null = null;

  // ─── Public API ────────────────────────────────────────────────────────────

  onDrain(callback: DrainCallback): void {
    this.drainCallback = callback;
  }

  /**
   * Enqueue an event at the given priority.
   * Returns `false` if the bucket is full and the event was dropped.
   */
  enqueue(event: TradingEvent, priority: EventPriority): boolean {
    const bucket = this.buckets.get(priority)!;
    const cap    = CAPACITY[priority];

    if (bucket.length >= cap) {
      this.droppedCount++;
      return false;
    }

    bucket.push({ event, priority, enqueuedAt: Date.now() });
    this.scheduleDrain(priority);
    return true;
  }

  /** Dequeue the highest-priority pending entry. */
  dequeue(): QueueEntry | undefined {
    for (const priority of [
      EventPriority.CRITICAL,
      EventPriority.HIGH,
      EventPriority.NORMAL,
      EventPriority.LOW,
    ]) {
      const bucket = this.buckets.get(priority)!;
      if (bucket.length > 0) return bucket.shift();
    }
    return undefined;
  }

  get size(): number {
    let total = 0;
    for (const b of this.buckets.values()) total += b.length;
    return total;
  }

  get isEmpty(): boolean {
    return this.size === 0;
  }

  metrics(): QueueMetrics {
    return {
      critical: this.buckets.get(EventPriority.CRITICAL)!.length,
      high:     this.buckets.get(EventPriority.HIGH)!.length,
      normal:   this.buckets.get(EventPriority.NORMAL)!.length,
      low:      this.buckets.get(EventPriority.LOW)!.length,
      total:    this.size,
    };
  }

  get dropped(): number { return this.droppedCount; }

  // ─── Private ───────────────────────────────────────────────────────────────

  /**
   * Schedule a drain pass using the appropriate deferral mechanism for the
   * given priority tier.
   */
  private scheduleDrain(priority: EventPriority): void {
    if (this.processing) return; // A drain pass is already in flight

    switch (priority) {
      case EventPriority.CRITICAL:
        // CRITICAL events are never put into the queue — this path is defensive
        void this.drain();
        break;
      case EventPriority.HIGH:
        process.nextTick(() => void this.drain());
        break;
      case EventPriority.NORMAL:
        setImmediate(() => void this.drain());
        break;
      case EventPriority.LOW:
        setTimeout(() => void this.drain(), 0);
        break;
    }
  }

  /**
   * Drain all queued entries in priority order, one at a time.
   * Re-schedules itself if new entries arrive while draining.
   */
  private async drain(): Promise<void> {
    if (this.processing || !this.drainCallback) return;
    this.processing = true;

    try {
      while (!this.isEmpty) {
        const entry = this.dequeue();
        if (!entry) break;
        await this.drainCallback(entry);
      }
    } finally {
      this.processing = false;
      // If something was enqueued while we were draining, schedule another pass
      if (!this.isEmpty) {
        setImmediate(() => void this.drain());
      }
    }
  }
}
