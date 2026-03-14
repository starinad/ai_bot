import WebSocket from 'ws';
import { createLogger } from '../utils/logger.js';
import { eventBus } from '../events/EventBus.js';
import { EVENT_TYPES } from '../events/event.constants.js';
import { sleep } from '../utils/time.js';
import {
  WS_PING_INTERVAL_MS,
  WS_PONG_TIMEOUT_MS,
  WS_RECONNECT_BASE_DELAY_MS,
  WS_RECONNECT_MAX_DELAY_MS,
  WS_RECONNECT_MAX_ATTEMPTS,
} from './binance.constants.js';

const logger = createLogger('BinanceWsClient');

export type MessageHandler = (data: unknown) => void;

type WsReadyState = 'CONNECTING' | 'OPEN' | 'CLOSING' | 'CLOSED';

interface StreamConfig {
  /** Original stream name or combined-stream path as used in the Map key. */
  key:               string;
  handler:           MessageHandler;
  reconnectAttempts: number;
  ws?:               WebSocket;
  pingTimer?:        ReturnType<typeof setInterval>;
  pongTimer?:        ReturnType<typeof setTimeout>;
  /** True only when the caller explicitly unsubscribed — suppresses reconnect. */
  closed: boolean;
}

// ─── BinanceWsClient ──────────────────────────────────────────────────────────

export class BinanceWsClient {
  private readonly baseUrl: string;
  private readonly streams = new Map<string, StreamConfig>();

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  /**
   * Subscribe to a single Binance stream (e.g. `'btcusdt@aggTrade'`).
   * Returns an unsubscribe function.
   */
  subscribe(streamName: string, handler: MessageHandler): () => void {
    if (this.streams.has(streamName)) {
      logger.warn(`Already subscribed to stream: ${streamName}`);
      return () => this.unsubscribe(streamName);
    }

    const config: StreamConfig = {
      key:               streamName,
      handler,
      reconnectAttempts: 0,
      closed:            false,
    };

    this.streams.set(streamName, config);
    this.connect(streamName);

    return () => this.unsubscribe(streamName);
  }

  /**
   * Subscribe to multiple streams over a single combined connection.
   * Each received message is forwarded to `handler` with the raw stream
   * payload already unwrapped (the `{stream, data}` envelope is stripped).
   */
  subscribeMultiple(streams: string[], handler: MessageHandler): () => void {
    // The combined-stream path is used as both the WS path and the Map key.
    const key = `stream?streams=${streams.join('/')}`;
    return this.subscribe(key, handler);
  }

  unsubscribe(key: string): void {
    const config = this.streams.get(key);
    if (!config) return;

    config.closed = true;
    this.clearTimers(config);
    config.ws?.close();
    this.streams.delete(key);
    logger.info(`Unsubscribed from stream: ${key}`);
  }

  closeAll(): void {
    for (const key of [...this.streams.keys()]) {
      this.unsubscribe(key);
    }
  }

  /** Number of active stream connections. */
  get streamCount(): number { return this.streams.size; }

  readyState(key: string): WsReadyState | 'NOT_FOUND' {
    const config = this.streams.get(key);
    if (!config?.ws) return 'NOT_FOUND';
    const states: WsReadyState[] = ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'];
    return states[config.ws.readyState] ?? 'NOT_FOUND';
  }

  isConnected(key: string): boolean {
    return this.readyState(key) === 'OPEN';
  }

  // ─── Internal ─────────────────────────────────────────────────────────────

  private buildUrl(key: string): string {
    // Combined-stream paths already start with 'stream?streams='; all other
    // keys are individual stream names wrapped into the combined format.
    if (key.startsWith('stream?streams=')) {
      return `${this.baseUrl}/${key}`;
    }
    return `${this.baseUrl}/stream?streams=${key}`;
  }

  private connect(key: string): void {
    const config = this.streams.get(key);
    if (!config || config.closed) return;

    const url = this.buildUrl(key);
    logger.debug(`WS connecting: ${key}`);

    const ws = new WebSocket(url);
    config.ws = ws;

    ws.on('open', () => {
      logger.info(`WS connected: ${key}`);
      config.reconnectAttempts = 0;

      eventBus.publish(EVENT_TYPES.WS_RECONNECTED, { stream: key }, 'BinanceWsClient');

      // Periodic ping to keep the connection alive
      config.pingTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.ping();

        // Expect a pong back within WS_PONG_TIMEOUT_MS
        config.pongTimer = setTimeout(() => {
          logger.warn(`WS pong timeout — forcing reconnect: ${key}`);
          ws.terminate();
        }, WS_PONG_TIMEOUT_MS);
      }, WS_PING_INTERVAL_MS);
    });

    ws.on('pong', () => {
      if (config.pongTimer) {
        clearTimeout(config.pongTimer);
        config.pongTimer = undefined;
      }
    });

    ws.on('message', (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(raw.toString()) as unknown;
        // Binance combined streams wrap each message: { stream: '...', data: {...} }
        // Individual streams wrapped through /stream?streams= also use this format.
        const payload = (parsed as { data?: unknown }).data ?? parsed;
        config.handler(payload);
      } catch (err) {
        logger.error(`WS parse error on ${key}`, { err });
      }
    });

    ws.on('error', (err: Error) => {
      logger.error(`WS error: ${key}`, { message: err.message });
    });

    ws.on('close', (code: number, reason: Buffer) => {
      this.clearTimers(config);
      if (config.closed) return;   // intentional close — do not reconnect

      logger.warn(`WS closed: ${key}`, { code, reason: reason.toString() });
      this.scheduleReconnect(key);
    });
  }

  private scheduleReconnect(key: string): void {
    const config = this.streams.get(key);
    if (!config || config.closed) return;

    config.reconnectAttempts++;

    if (config.reconnectAttempts > WS_RECONNECT_MAX_ATTEMPTS) {
      logger.error(`WS max reconnect attempts reached: ${key}`, {
        attempts: config.reconnectAttempts,
      });
      eventBus.publish(
        EVENT_TYPES.ERROR_EVENT,
        {
          severity:  'HIGH',
          code:      'WS_MAX_RECONNECT',
          message:   `WebSocket stream ${key} gave up after ${WS_RECONNECT_MAX_ATTEMPTS} reconnect attempts`,
          component: 'BinanceWsClient',
        },
        'BinanceWsClient',
      );
      return;
    }

    // Exponential backoff: 1 s, 2 s, 4 s … capped at WS_RECONNECT_MAX_DELAY_MS
    const delay = Math.min(
      WS_RECONNECT_BASE_DELAY_MS * Math.pow(2, config.reconnectAttempts - 1),
      WS_RECONNECT_MAX_DELAY_MS,
    );

    logger.info(`WS reconnecting in ${delay}ms (attempt ${config.reconnectAttempts}): ${key}`);

    eventBus.publish(
      EVENT_TYPES.WS_RECONNECTING,
      { stream: key, attempt: config.reconnectAttempts },
      'BinanceWsClient',
    );

    void sleep(delay).then(() => this.connect(key));
  }

  private clearTimers(config: StreamConfig): void {
    if (config.pingTimer) { clearInterval(config.pingTimer); config.pingTimer = undefined; }
    if (config.pongTimer) { clearTimeout(config.pongTimer);  config.pongTimer = undefined; }
  }
}
