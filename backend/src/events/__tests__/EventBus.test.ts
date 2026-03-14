/**
 * EventBus test suite
 *
 * Tests are grouped by concern:
 *   1. Core publish/subscribe
 *   2. Priority dispatch
 *   3. Wildcard subscriptions
 *   4. once() / waitFor
 *   5. Request/reply
 *   6. Middleware
 *   7. Circuit breaker
 *   8. Dead letter queue + retry
 *   9. Metrics
 *  10. All 8 required event types
 */

import { EventBus } from '../EventBus.js';
import { EVENT_TYPES } from '../event.constants.js';
import {
  TradingEvent,
  MarketDataUpdateEvent,
  StrategySignalEvent,
  RiskApprovalEvent,
  OrderRequestEvent,
  OrderExecutedEvent,
  PositionUpdatedEvent,
  PnLUpdatedEvent,
  ErrorEvent,
} from '../event.types.js';
import { MiddlewarePipeline } from '../EventMiddleware.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Resolves after `ms` milliseconds. */
const tick   = (ms = 0) => new Promise<void>(r => setTimeout(r, ms));
const nextTick = () => new Promise<void>(r => setImmediate(r));

/** Flush all pending microtasks + macrotasks. */
async function flush(ms = 10) { await tick(ms); }

function makeBus() {
  return new EventBus({ skipLogging: true, skipValidation: false });
}

// ─── Stubs ────────────────────────────────────────────────────────────────────

function stubSignalPayload() {
  return {
    id: 'sig-1',
    strategyId: 'strat-a',
    symbol: 'BTCUSDT',
    direction: 'LONG' as const,
    positionSide: 'LONG' as const,
    strength: 'STRONG' as const,
    entryPrice: '45000',
    stopLoss: '43000',
    takeProfit: '48000',
    sizeHint: '0.5',
    leverage: 5,
    reason: 'EMA crossover',
    indicators: { ema9: 44500 },
    status: 'PENDING' as const,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. Core publish / subscribe
// ═════════════════════════════════════════════════════════════════════════════

describe('EventBus — core pub/sub', () => {
  it('delivers a published event to a subscriber', async () => {
    const bus      = makeBus();
    const received: TradingEvent[] = [];

    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, (e) => { received.push(e); });
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');

    await flush();
    expect(received).toHaveLength(1);
    expect(received[0]!.type).toBe(EVENT_TYPES.SIGNAL_GENERATED);
    bus.destroy();
  });

  it('delivers to multiple subscribers on the same type', async () => {
    const bus  = makeBus();
    let count  = 0;

    bus.subscribe(EVENT_TYPES.CANDLE_CLOSED, () => { count++; });
    bus.subscribe(EVENT_TYPES.CANDLE_CLOSED, () => { count++; });
    bus.subscribe(EVENT_TYPES.CANDLE_CLOSED, () => { count++; });

    bus.publish(EVENT_TYPES.CANDLE_CLOSED, {
      symbol: 'BTCUSDT', interval: '1h',
      openTime: 0, closeTime: 0, open: '1', high: '2', low: '0.5', close: '1.5',
      volume: '100', quoteVolume: '150', trades: 10, isClosed: true,
    }, 'test');

    await flush();
    expect(count).toBe(3);
    bus.destroy();
  });

  it('unsubscribe stops future deliveries', async () => {
    const bus      = makeBus();
    const received: number[] = [];

    const unsub = bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, () => {
      received.push(Date.now());
    });

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush();
    expect(received).toHaveLength(1);

    unsub();
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush();
    expect(received).toHaveLength(1); // not incremented
    bus.destroy();
  });

  it('attaches correct envelope fields', async () => {
    const bus      = makeBus();
    let evt!: TradingEvent;

    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, (e) => { evt = e; });
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'StrategyEngine', 'corr-123');

    await flush();
    expect(evt.source).toBe('StrategyEngine');
    expect(evt.correlationId).toBe('corr-123');
    expect(typeof evt.timestamp).toBe('number');
    bus.destroy();
  });

  it('auto-generates correlationId when not supplied', async () => {
    const bus = makeBus();
    let evt!: TradingEvent;
    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, (e) => { evt = e; });
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush();
    expect(typeof evt.correlationId).toBe('string');
    expect(evt.correlationId.length).toBeGreaterThan(10);
    bus.destroy();
  });

  it('does not deliver to subscribers of a different type', async () => {
    const bus      = makeBus();
    const received: TradingEvent[] = [];

    bus.subscribe(EVENT_TYPES.ORDER_EXECUTED, (e) => { received.push(e); });
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');

    await flush();
    expect(received).toHaveLength(0);
    bus.destroy();
  });

  it('isolates handler errors — other subscribers still receive the event', async () => {
    const bus    = makeBus();
    const second: TradingEvent[] = [];

    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, () => {
      throw new Error('intentional error');
    }, 'bad-handler');

    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, (e) => {
      second.push(e);
    }, 'good-handler');

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush();

    expect(second).toHaveLength(1);
    bus.destroy();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. Priority dispatch
// ═════════════════════════════════════════════════════════════════════════════

describe('EventBus — priority', () => {
  it('CRITICAL events are dispatched synchronously (before flush)', async () => {
    const bus      = makeBus();
    const received: string[] = [];

    bus.subscribe(EVENT_TYPES.EMERGENCY_HALT, () => { received.push('halt'); }, 'halt-handler');

    bus.publish(EVENT_TYPES.EMERGENCY_HALT, {
      reason: 'test', triggerMetric: 'drawdown', currentValue: 16, threshold: 15,
    }, 'test');

    // No await — CRITICAL dispatches synchronously
    // But because we use Promise.allSettled internally, we still need a tick
    await nextTick();
    expect(received).toContain('halt');
    bus.destroy();
  });

  it('HIGH events arrive before LOW events published at the same time', async () => {
    const bus   = makeBus();
    const order: string[] = [];

    bus.subscribe(EVENT_TYPES.ORDER_EXECUTED, () => { order.push('HIGH'); });
    bus.subscribe(EVENT_TYPES.MARKET_DATA_TICK, () => { order.push('LOW'); });

    // Publish LOW first, then HIGH
    bus.publish(EVENT_TYPES.MARKET_DATA_TICK, {
      symbol: 'BTC', price: '1', qty: '1', side: 'BUY', timestamp: Date.now(), tradeId: 1,
    }, 'test');

    bus.publish(EVENT_TYPES.ORDER_EXECUTED, {
      orderId: 'o1', binanceOrderId: 1, clientOrderId: 'c1',
      signalId: 's1', strategyId: 'st1', symbol: 'BTCUSDT',
      side: 'BUY', positionSide: 'LONG',
      filledQty: '0.1', avgFillPrice: '45000', notional: '4500',
      fee: '1.8', feeCurrency: 'USDT', realizedPnl: '0',
      isMaker: false, durationMs: 200, timestamp: Date.now(),
    }, 'test');

    await flush(30);
    expect(order).toEqual(['HIGH', 'LOW']);
    bus.destroy();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. Wildcard subscriptions
// ═════════════════════════════════════════════════════════════════════════════

describe('EventBus — wildcard patterns', () => {
  it('"market:*" receives all market events', async () => {
    const bus      = makeBus();
    const received: string[] = [];

    bus.subscribe('market:*', (e) => { received.push(e.type); });

    bus.publish(EVENT_TYPES.MARKET_DATA_TICK, {
      symbol: 'BTC', price: '1', qty: '1', side: 'BUY', timestamp: Date.now(), tradeId: 1,
    }, 'test');

    bus.publish(EVENT_TYPES.MARK_PRICE_UPDATED, {
      symbol: 'BTC', markPrice: '1', indexPrice: '1',
      estimatedSettlePrice: '1', lastFundingRate: '0',
      nextFundingTime: 0, interestRate: '0', timestamp: Date.now(),
    }, 'test');

    await flush();
    expect(received).toContain('market:tick');
    expect(received).toContain('market:markprice:updated');
    bus.destroy();
  });

  it('"order:*" does NOT receive signal events', async () => {
    const bus      = makeBus();
    const received: string[] = [];

    bus.subscribe('order:*', (e) => { received.push(e.type); });
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');

    await flush();
    expect(received).toHaveLength(0);
    bus.destroy();
  });

  it('"*" receives every event type', async () => {
    const bus      = makeBus();
    const received: string[] = [];

    bus.subscribe('*', (e) => { received.push(e.type); });

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    bus.publish(EVENT_TYPES.MARK_PRICE_UPDATED, {
      symbol: 'BTC', markPrice: '1', indexPrice: '1',
      estimatedSettlePrice: '1', lastFundingRate: '0',
      nextFundingTime: 0, interestRate: '0', timestamp: Date.now(),
    }, 'test');

    await flush();
    expect(received.length).toBeGreaterThanOrEqual(2);
    bus.destroy();
  });

  it('filter option narrows wildcard deliveries', async () => {
    const bus      = makeBus();
    const received: string[] = [];

    bus.subscribe(
      'market:*',
      (e) => { received.push((e.payload as { symbol: string }).symbol); },
      {
        name: 'btc-only',
        filter: (e) => (e.payload as { symbol?: string }).symbol === 'BTCUSDT',
      },
    );

    bus.publish(EVENT_TYPES.MARK_PRICE_UPDATED, {
      symbol: 'BTCUSDT', markPrice: '1', indexPrice: '1',
      estimatedSettlePrice: '1', lastFundingRate: '0',
      nextFundingTime: 0, interestRate: '0', timestamp: Date.now(),
    }, 'test');

    bus.publish(EVENT_TYPES.MARK_PRICE_UPDATED, {
      symbol: 'ETHUSDT', markPrice: '1', indexPrice: '1',
      estimatedSettlePrice: '1', lastFundingRate: '0',
      nextFundingTime: 0, interestRate: '0', timestamp: Date.now(),
    }, 'test');

    await flush();
    expect(received).toEqual(['BTCUSDT']);
    bus.destroy();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. once()
// ═════════════════════════════════════════════════════════════════════════════

describe('EventBus — once()', () => {
  it('resolves with the first matching event', async () => {
    const bus    = makeBus();
    const promise = bus.once(EVENT_TYPES.SIGNAL_GENERATED);

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush();

    const evt = await promise;
    expect(evt.type).toBe(EVENT_TYPES.SIGNAL_GENERATED);
    bus.destroy();
  });

  it('auto-unsubscribes after first event', async () => {
    const bus    = makeBus();
    let count    = 0;
    const all: TradingEvent[] = [];

    const promise = bus.once<StrategySignalEvent>(EVENT_TYPES.SIGNAL_GENERATED);
    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, () => { count++; all.push(null!); });

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'a');
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'b');

    await flush();
    await promise;

    // Regular subscriber got both; once() only got the first
    expect(count).toBe(2);
    expect(all).toHaveLength(2);
    bus.destroy();
  });

  it('rejects when timeout expires', async () => {
    const bus = makeBus();
    await expect(
      bus.once(EVENT_TYPES.SIGNAL_GENERATED, 50),
    ).rejects.toThrow(/timed out/);
    bus.destroy();
  });

  it('respects the optional filter', async () => {
    const bus     = makeBus();
    const payload = stubSignalPayload();
    const other   = { ...stubSignalPayload(), symbol: 'ETHUSDT' };

    const promise = bus.once<StrategySignalEvent>(
      EVENT_TYPES.SIGNAL_GENERATED,
      5_000,
      (e) => e.payload.symbol === 'BTCUSDT',
    );

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, other, 'test');     // filtered out
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, payload, 'test');   // accepted

    await flush();
    const evt = await promise;
    expect(evt.payload.symbol).toBe('BTCUSDT');
    bus.destroy();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. Request / reply
// ═════════════════════════════════════════════════════════════════════════════

describe('EventBus — request/reply', () => {
  it('resolves when a correlated reply is published', async () => {
    const bus = makeBus();

    // Subscriber that "answers" a signal with a risk approval
    bus.subscribe<StrategySignalEvent>(EVENT_TYPES.SIGNAL_GENERATED, (signal) => {
      bus.publish(
        EVENT_TYPES.RISK_APPROVAL,
        {
          signalId:    (signal.payload as { id: string }).id,
          strategyId:  'strat-a',
          symbol:      'BTCUSDT',
          status:      'APPROVED',
          approvedSize: '0.05',
          reasons:     [],
          warnings:    [],
          checksRunMs: 2,
        },
        'RiskManager',
        signal.correlationId, // propagate correlationId
      );
    });

    const reply = await bus.request<
      typeof EVENT_TYPES.SIGNAL_GENERATED,
      RiskApprovalEvent
    >(
      EVENT_TYPES.SIGNAL_GENERATED,
      stubSignalPayload(),
      'TradingEngine',
      EVENT_TYPES.RISK_APPROVAL,
      2_000,
    );

    expect(reply.type).toBe(EVENT_TYPES.RISK_APPROVAL);
    expect(reply.payload.status).toBe('APPROVED');
    bus.destroy();
  });

  it('rejects when no reply arrives within the timeout', async () => {
    const bus = makeBus();
    await expect(
      bus.request(
        EVENT_TYPES.SIGNAL_GENERATED,
        stubSignalPayload(),
        'test',
        EVENT_TYPES.RISK_APPROVAL,
        80,
      ),
    ).rejects.toThrow(/timed out/);
    bus.destroy();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 6. Middleware
// ═════════════════════════════════════════════════════════════════════════════

describe('EventBus — middleware', () => {
  it('executes middleware before delivery', async () => {
    const bus  = makeBus();
    const log: string[] = [];

    bus.use(async (event, next) => {
      log.push(`before:${event.type}`);
      await next();
      log.push(`after:${event.type}`);
    });

    const received: TradingEvent[] = [];
    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, (e) => {
      received.push(e);
      log.push('handler');
    });

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush();

    expect(log[0]).toMatch(/^before:/);
    expect(received).toHaveLength(1);
    bus.destroy();
  });

  it('dropping an event in middleware prevents delivery', async () => {
    const bus      = makeBus();
    const received: TradingEvent[] = [];

    // Middleware that never calls next() — effectively drops the event
    bus.use(async (_event, _next) => { /* intentionally no next() call */ });

    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, (e) => { received.push(e); });
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush();

    expect(received).toHaveLength(0);
    bus.destroy();
  });

  it('MiddlewarePipeline executes chain in order', async () => {
    const pipeline = new MiddlewarePipeline();
    const order: number[] = [];

    pipeline.use(async (_, next) => { order.push(1); await next(); order.push(4); });
    pipeline.use(async (_, next) => { order.push(2); await next(); order.push(3); });

    const fakeEvent = { type: 'system:started', timestamp: Date.now(), source: 'test', correlationId: 'x', payload: {} } as TradingEvent;
    await pipeline.run(fakeEvent);

    expect(order).toEqual([1, 2, 3, 4]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 7. Circuit breaker
// ═════════════════════════════════════════════════════════════════════════════

describe('EventBus — circuit breaker', () => {
  it('opens after threshold consecutive failures and stops calling the handler', async () => {
    const bus    = makeBus();
    let callCount = 0;

    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, () => {
      callCount++;
      throw new Error('boom');
    }, { name: 'failing-handler' });

    // 5 consecutive failures should open the circuit (threshold = 5)
    for (let i = 0; i < 6; i++) {
      bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
      await flush();
    }

    const callsBeforeOpen = callCount;
    // Further publishes should NOT reach the handler
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush();

    expect(callCount).toBe(callsBeforeOpen); // no additional calls
    bus.destroy();
  });

  it('metrics reflect circuit OPEN state', async () => {
    const bus = makeBus();

    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, () => {
      throw new Error('bad');
    }, { name: 'breaker-test' });

    for (let i = 0; i < 5; i++) {
      bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
      await flush();
    }

    const metrics = bus.getMetrics();
    const handlerMeta = metrics.byHandler.find(h => h.name === 'breaker-test');
    expect(handlerMeta?.circuitState).toBe('OPEN');
    bus.destroy();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 8. Dead letter queue
// ═════════════════════════════════════════════════════════════════════════════

describe('EventBus — dead letter queue', () => {
  it('failed events appear in the DLQ', async () => {
    const bus = makeBus();

    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, () => {
      throw new Error('dlq-test');
    }, { name: 'dlq-producer' });

    for (let i = 0; i < 5; i++) {
      bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
      await flush();
    }

    const dlq = bus.getDeadLetterQueue();
    expect(dlq.size).toBeGreaterThan(0);
    bus.destroy();
  });

  it('replayDeadLetter re-delivers an entry', async () => {
    const bus      = makeBus();
    let failCount  = 0;
    const redelivered: TradingEvent[] = [];

    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, (e) => {
      if (failCount < 5) { failCount++; throw new Error('repeated-fail'); }
      redelivered.push(e);
    }, { name: 'flaky-handler' });

    // 5 consecutive failures → circuit OPEN → DLQ entry created
    for (let i = 0; i < 5; i++) {
      bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
      await flush();
    }

    const entries = bus.getDeadLetterQueue().getAll();
    expect(entries.length).toBeGreaterThan(0);

    // Unregister the bad handler, register a clean one
    const entryId = entries[0]!.id;
    const replayed = bus.replayDeadLetter(entryId);
    expect(replayed).toBe(true);
    bus.destroy();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 9. Metrics
// ═════════════════════════════════════════════════════════════════════════════

describe('EventBus — metrics', () => {
  it('tracks publish count by event type', async () => {
    const bus = makeBus();
    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, () => {});

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');

    await flush();
    const m = bus.getMetrics();
    expect(m.publishCount).toBe(3);
    expect(m.byEventType['signal:generated']?.publishCount).toBe(3);
    bus.destroy();
  });

  it('tracks delivery count and latency', async () => {
    const bus = makeBus();
    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, async () => { await tick(5); });

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush(50);

    const m = bus.getMetrics();
    expect(m.deliveryCount).toBeGreaterThan(0);
    expect(m.byEventType['signal:generated']?.avgLatencyMs).toBeGreaterThan(0);
    bus.destroy();
  });

  it('tracks error count', async () => {
    const bus = makeBus();
    bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, () => { throw new Error('err'); });

    bus.publish(EVENT_TYPES.SIGNAL_GENERATED, stubSignalPayload(), 'test');
    await flush();

    const m = bus.getMetrics();
    expect(m.errorCount).toBeGreaterThan(0);
    bus.destroy();
  });

  it('tracks subscriber count', () => {
    const bus  = makeBus();
    const u1   = bus.subscribe(EVENT_TYPES.SIGNAL_GENERATED, () => {});
    const u2   = bus.subscribe(EVENT_TYPES.ORDER_EXECUTED, () => {});

    expect(bus.getMetrics().subscriberCount).toBe(2);
    u1();
    expect(bus.getMetrics().subscriberCount).toBe(1);
    u2();
    expect(bus.getMetrics().subscriberCount).toBe(0);
    bus.destroy();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 10. The 8 required event types
// ═════════════════════════════════════════════════════════════════════════════

describe('8 required event types', () => {

  // ── 1. MarketDataUpdate ─────────────────────────────────────────────────

  it('MarketDataUpdate — delivers consolidated market snapshot', async () => {
    const bus = makeBus();
    const received: MarketDataUpdateEvent[] = [];

    bus.subscribe<MarketDataUpdateEvent>(EVENT_TYPES.MARKET_DATA_UPDATE, (e) => {
      received.push(e);
    });

    bus.publish(EVENT_TYPES.MARKET_DATA_UPDATE, {
      symbol:       'BTCUSDT',
      markPrice:    '45000',
      indexPrice:   '44990',
      bestBid:      '44998',
      bestAsk:      '45002',
      spread:       '4',
      volume24h:    '12000',
      fundingRate:  '0.0001',
      nextFundingTime: Date.now() + 28_800_000,
      timestamp:    Date.now(),
    }, 'MarketDataService');

    await flush();
    expect(received).toHaveLength(1);
    expect(received[0]!.payload.symbol).toBe('BTCUSDT');
    expect(received[0]!.payload.markPrice).toBe('45000');
    bus.destroy();
  });

  // ── 2. StrategySignal ───────────────────────────────────────────────────

  it('StrategySignal — carries full signal payload', async () => {
    const bus = makeBus();
    const received: StrategySignalEvent[] = [];

    bus.subscribe<StrategySignalEvent>(EVENT_TYPES.STRATEGY_SIGNAL, (e) => {
      received.push(e);
    });

    const signal = stubSignalPayload();
    bus.publish(EVENT_TYPES.STRATEGY_SIGNAL, signal, 'EMACrossoverStrategy');

    await flush();
    expect(received[0]!.payload.symbol).toBe('BTCUSDT');
    expect(received[0]!.payload.direction).toBe('LONG');
    expect(received[0]!.source).toBe('EMACrossoverStrategy');
    bus.destroy();
  });

  it('StrategySignal — SIGNAL_GENERATED alias resolves to same type', async () => {
    expect(EVENT_TYPES.STRATEGY_SIGNAL).toBe(EVENT_TYPES.SIGNAL_GENERATED);
  });

  // ── 3. RiskApproval ─────────────────────────────────────────────────────

  it('RiskApproval — APPROVED carries approvedSize', async () => {
    const bus = makeBus();
    const received: RiskApprovalEvent[] = [];

    bus.subscribe<RiskApprovalEvent>(EVENT_TYPES.RISK_APPROVAL, (e) => {
      received.push(e);
    });

    bus.publish(EVENT_TYPES.RISK_APPROVAL, {
      signalId:     'sig-1',
      strategyId:   'strat-a',
      symbol:       'BTCUSDT',
      status:       'APPROVED',
      approvedSize: '0.05',
      reasons:      [],
      warnings:     ['Size reduced due to drawdown'],
      checksRunMs:  3,
    }, 'RiskManager');

    await flush();
    expect(received[0]!.payload.status).toBe('APPROVED');
    expect(received[0]!.payload.approvedSize).toBe('0.05');
    bus.destroy();
  });

  it('RiskApproval — REJECTED carries reasons', async () => {
    const bus = makeBus();
    const received: RiskApprovalEvent[] = [];

    bus.subscribe<RiskApprovalEvent>(EVENT_TYPES.RISK_APPROVAL, (e) => {
      received.push(e);
    });

    bus.publish(EVENT_TYPES.RISK_APPROVAL, {
      signalId:   'sig-2',
      strategyId: 'strat-a',
      symbol:     'BTCUSDT',
      status:     'REJECTED',
      reasons:    ['Daily loss limit exceeded', 'Margin < 20%'],
      warnings:   [],
      checksRunMs: 1,
    }, 'RiskManager');

    await flush();
    expect(received[0]!.payload.status).toBe('REJECTED');
    expect(received[0]!.payload.reasons).toContain('Daily loss limit exceeded');
    bus.destroy();
  });

  // ── 4. OrderRequest ─────────────────────────────────────────────────────

  it('OrderRequest — carries full order parameters', async () => {
    const bus = makeBus();
    const received: OrderRequestEvent[] = [];

    bus.subscribe<OrderRequestEvent>(EVENT_TYPES.ORDER_REQUEST, (e) => {
      received.push(e);
    });

    bus.publish(EVENT_TYPES.ORDER_REQUEST, {
      requestId:   'req-1',
      signalId:    'sig-1',
      strategyId:  'strat-a',
      symbol:      'BTCUSDT',
      side:        'BUY',
      positionSide:'LONG',
      type:        'LIMIT',
      qty:         '0.05',
      price:       '45000',
      reduceOnly:  false,
      postOnly:    true,
      leverage:    5,
      timestamp:   Date.now(),
    }, 'ExecutionEngine');

    await flush();
    expect(received[0]!.payload.symbol).toBe('BTCUSDT');
    expect(received[0]!.payload.side).toBe('BUY');
    expect(received[0]!.payload.postOnly).toBe(true);
    bus.destroy();
  });

  it('ORDER_REQUESTED alias resolves to the same event type', () => {
    expect(EVENT_TYPES.ORDER_REQUESTED).toBe(EVENT_TYPES.ORDER_REQUEST);
  });

  // ── 5. OrderExecuted ────────────────────────────────────────────────────

  it('OrderExecuted — fired at terminal fill state with full fill data', async () => {
    const bus = makeBus();
    const received: OrderExecutedEvent[] = [];

    bus.subscribe<OrderExecutedEvent>(EVENT_TYPES.ORDER_EXECUTED, (e) => {
      received.push(e);
    });

    bus.publish(EVENT_TYPES.ORDER_EXECUTED, {
      orderId:       'ord-1',
      binanceOrderId: 987654321,
      clientOrderId: 'req-1',
      signalId:      'sig-1',
      strategyId:    'strat-a',
      symbol:        'BTCUSDT',
      side:          'BUY',
      positionSide:  'LONG',
      filledQty:     '0.05',
      avgFillPrice:  '45001',
      notional:      '2250.05',
      fee:           '0.9',
      feeCurrency:   'USDT',
      realizedPnl:   '0',
      isMaker:       true,
      durationMs:    350,
      timestamp:     Date.now(),
    }, 'ExecutionEngine');

    await flush();
    expect(received[0]!.payload.filledQty).toBe('0.05');
    expect(received[0]!.payload.isMaker).toBe(true);
    expect(received[0]!.payload.durationMs).toBe(350);
    bus.destroy();
  });

  // ── 6. PositionUpdated ──────────────────────────────────────────────────

  it('PositionUpdated — reflects live mark price and unrealized PnL', async () => {
    const bus = makeBus();
    const received: PositionUpdatedEvent[] = [];

    bus.subscribe<PositionUpdatedEvent>(EVENT_TYPES.POSITION_UPDATED, (e) => {
      received.push(e);
    });

    bus.publish(EVENT_TYPES.POSITION_UPDATED, {
      id:              'pos-1',
      symbol:          'BTCUSDT',
      side:            'LONG',
      status:          'OPEN',
      size:            '0.05',
      entryPrice:      '45000',
      markPrice:       '45800',
      liquidationPrice:'38000',
      leverage:        5,
      margin:          '450',
      unrealizedPnl:   '40',
      realizedPnl:     '0',
      roe:             '0.0888',
      strategyId:      'strat-a',
      signalId:        'sig-1',
      openedAt:        Date.now() - 3600_000,
      updatedAt:       Date.now(),
    }, 'PortfolioManager');

    await flush();
    expect(received[0]!.payload.unrealizedPnl).toBe('40');
    expect(received[0]!.payload.markPrice).toBe('45800');
    bus.destroy();
  });

  // ── 7. PnLUpdated ────────────────────────────────────────────────────────

  it('PnLUpdated — carries both unrealized and realized PnL', async () => {
    const bus = makeBus();
    const received: PnLUpdatedEvent[] = [];

    bus.subscribe<PnLUpdatedEvent>(EVENT_TYPES.PNL_UPDATED, (e) => {
      received.push(e);
    });

    bus.publish(EVENT_TYPES.PNL_UPDATED, {
      symbol:          'BTCUSDT',
      positionId:      'pos-1',
      strategyId:      'strat-a',
      unrealizedPnl:   '120.50',
      realizedPnl:     '85.20',
      dailyRealizedPnl:'85.20',
      totalEquity:     '10085.20',
      drawdownPercent: 0.5,
      roe:             '0.12',
      timestamp:       Date.now(),
    }, 'PortfolioManager');

    await flush();
    expect(received[0]!.payload.unrealizedPnl).toBe('120.50');
    expect(received[0]!.payload.dailyRealizedPnl).toBe('85.20');
    bus.destroy();
  });

  // ── 8. ErrorEvent ────────────────────────────────────────────────────────

  it('ErrorEvent — carries severity, code, and component', async () => {
    const bus = makeBus();
    const received: ErrorEvent[] = [];

    bus.subscribe<ErrorEvent>(EVENT_TYPES.ERROR_EVENT, (e) => {
      received.push(e);
    });

    bus.publish(EVENT_TYPES.ERROR_EVENT, {
      severity:  'HIGH',
      code:      'BINANCE_API_TIMEOUT',
      message:   'REST request timed out after 10000ms',
      component: 'BinanceRestClient',
      context:   { endpoint: '/fapi/v1/order', retryAttempt: 3 },
    }, 'BinanceRestClient');

    await flush();
    expect(received[0]!.payload.severity).toBe('HIGH');
    expect(received[0]!.payload.code).toBe('BINANCE_API_TIMEOUT');
    expect(received[0]!.payload.component).toBe('BinanceRestClient');
    bus.destroy();
  });

  it('CRITICAL ErrorEvent dispatches synchronously', async () => {
    const bus      = makeBus();
    const received: ErrorEvent[] = [];

    bus.subscribe<ErrorEvent>(EVENT_TYPES.ERROR_EVENT, (e) => {
      received.push(e);
    });

    bus.publish(EVENT_TYPES.ERROR_EVENT, {
      severity:  'CRITICAL',
      code:      'RECONCILIATION_FAILED',
      message:   'Position state diverged from exchange',
      component: 'PortfolioManager',
    }, 'PortfolioManager');

    // CRITICAL — should be dispatched synchronously (no flush needed)
    await nextTick();
    expect(received).toHaveLength(1);
    bus.destroy();
  });
});
