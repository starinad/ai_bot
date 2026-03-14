import { TradingEvent } from './event.types.js';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface DeadLetterEntry {
  id:            string;
  event:         TradingEvent;
  handlerId:     string;
  handlerName:   string;
  errorMessage:  string;
  errorStack?:   string;
  failedAt:      number;
  retryCount:    number;
  nextRetryAt:   number;
  resolved:      boolean;
}

// ─── Config ───────────────────────────────────────────────────────────────────

const MAX_ENTRIES    = 1_000;
const MAX_RETRIES    = 3;
/** Exponential backoff base: 2^n * BASE_DELAY_MS */
const BASE_DELAY_MS  = 1_000;

// ─── DeadLetterQueue ─────────────────────────────────────────────────────────
// Stores events that failed all delivery attempts.  Supports manual inspection
// and scheduled retry with exponential backoff.

export class DeadLetterQueue {
  private readonly entries = new Map<string, DeadLetterEntry>();
  private entrySeq = 0;

  // ─── Write ─────────────────────────────────────────────────────────────────

  /**
   * Add a failed delivery to the DLQ.
   * Returns the entry ID.
   */
  push(
    event:       TradingEvent,
    handlerId:   string,
    handlerName: string,
    error:       Error,
  ): string {
    // Evict oldest entry when at capacity
    if (this.entries.size >= MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }

    const id = `dlq-${Date.now()}-${++this.entrySeq}`;
    this.entries.set(id, {
      id,
      event,
      handlerId,
      handlerName,
      errorMessage: error.message,
      errorStack:   error.stack,
      failedAt:     Date.now(),
      retryCount:   0,
      nextRetryAt:  Date.now() + BASE_DELAY_MS,
      resolved:     false,
    });

    return id;
  }

  // ─── Retry ─────────────────────────────────────────────────────────────────

  /**
   * Returns entries that are due for a retry attempt and have not exceeded
   * the maximum retry count.  Updates `nextRetryAt` and `retryCount` optimistically.
   */
  getDueForRetry(): DeadLetterEntry[] {
    const now = Date.now();
    const due: DeadLetterEntry[] = [];

    for (const entry of this.entries.values()) {
      if (entry.resolved) continue;
      if (entry.retryCount >= MAX_RETRIES) continue;
      if (entry.nextRetryAt > now) continue;

      // Advance retry state (caller will attempt delivery)
      entry.retryCount++;
      entry.nextRetryAt = now + BASE_DELAY_MS * Math.pow(2, entry.retryCount);
      due.push(entry);
    }

    return due;
  }

  /** Mark an entry as successfully retried and resolved. */
  resolve(id: string): void {
    const entry = this.entries.get(id);
    if (entry) entry.resolved = true;
  }

  /** Mark an entry as permanently failed (exceeded max retries). */
  markExhausted(id: string): void {
    // Leave in DLQ for inspection but do not retry again
    const entry = this.entries.get(id);
    if (entry) entry.retryCount = MAX_RETRIES;
  }

  // ─── Query ─────────────────────────────────────────────────────────────────

  getAll(): DeadLetterEntry[] {
    return [...this.entries.values()];
  }

  getPending(): DeadLetterEntry[] {
    return [...this.entries.values()].filter(e => !e.resolved && e.retryCount < MAX_RETRIES);
  }

  getExhausted(): DeadLetterEntry[] {
    return [...this.entries.values()].filter(e => !e.resolved && e.retryCount >= MAX_RETRIES);
  }

  getById(id: string): DeadLetterEntry | undefined {
    return this.entries.get(id);
  }

  /** Manually replay a DLQ entry — resets retry state.  Returns the event. */
  replay(id: string): TradingEvent | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    entry.retryCount  = 0;
    entry.resolved    = false;
    entry.nextRetryAt = Date.now();
    return entry.event;
  }

  get size(): number { return this.entries.size; }

  get pendingCount(): number {
    return [...this.entries.values()].filter(e => !e.resolved).length;
  }
}
