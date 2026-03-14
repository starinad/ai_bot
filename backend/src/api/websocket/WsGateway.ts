import { WebSocketServer, WebSocket } from 'ws';
import { IncomingMessage } from 'http';
import jwt from 'jsonwebtoken';
import { eventBus } from '../../events/EventBus.js';
import { EVENT_TYPES } from '../../events/event.constants.js';
import { TradingEvent } from '../../events/event.types.js';
import { createLogger } from '../../utils/logger.js';
import { config } from '../../config/index.js';

const logger = createLogger('WsGateway');

// Events that are forwarded to the dashboard
const DASHBOARD_EVENTS = [
  // Market data
  EVENT_TYPES.CANDLE_UPDATED,
  EVENT_TYPES.MARK_PRICE_UPDATED,

  // Signals
  EVENT_TYPES.SIGNAL_GENERATED,
  EVENT_TYPES.SIGNAL_REJECTED,

  // Risk
  EVENT_TYPES.RISK_CHECK_PASSED,
  EVENT_TYPES.RISK_CHECK_FAILED,
  EVENT_TYPES.RISK_WARNING,
  EVENT_TYPES.RISK_LIMIT_BREACHED,
  EVENT_TYPES.RISK_PARAMETERS_UPDATED,
  EVENT_TYPES.EMERGENCY_HALT,

  // Orders
  EVENT_TYPES.ORDER_SUBMITTED,
  EVENT_TYPES.ORDER_FILLED,
  EVENT_TYPES.ORDER_CANCELLED,
  EVENT_TYPES.ORDER_REJECTED,

  // Positions & portfolio
  EVENT_TYPES.POSITION_OPENED,
  EVENT_TYPES.POSITION_UPDATED,
  EVENT_TYPES.POSITION_CLOSED,
  EVENT_TYPES.PNL_UPDATED,
  EVENT_TYPES.PORTFOLIO_SNAPSHOT,
  EVENT_TYPES.TRADE_RECORDED,
  EVENT_TYPES.FUNDING_RATE_APPLIED,

  // Account
  EVENT_TYPES.ACCOUNT_UPDATED,

  // System
  EVENT_TYPES.SYSTEM_STARTED,
  EVENT_TYPES.SYSTEM_HALTED,
  EVENT_TYPES.SYSTEM_RESUMED,
  EVENT_TYPES.ERROR_EVENT,
] as const;

interface WsClient {
  id: string;
  ws: WebSocket;
  authenticatedAt: number;
  subscriptions: Set<string>;
}

export class WsGateway {
  private wss?: WebSocketServer;
  private readonly clients = new Map<string, WsClient>();
  private readonly unsubscribers: Array<() => void> = [];

  attach(server: import('http').Server): void {
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });

    // Forward internal events to all connected clients
    for (const eventType of DASHBOARD_EVENTS) {
      const unsub = eventBus.subscribe(eventType, (event) => {
        this.broadcast(event);
      }, 'WsGateway');
      this.unsubscribers.push(unsub);
    }

    logger.info('WsGateway attached to HTTP server');
  }

  close(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.wss?.close();
    logger.info('WsGateway closed');
  }

  get clientCount(): number { return this.clients.size; }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const token = url.searchParams.get('token');

    if (!token) {
      ws.close(4001, 'Missing authentication token');
      return;
    }

    try {
      jwt.verify(token, config.JWT_SECRET);
    } catch {
      ws.close(4003, 'Invalid token');
      return;
    }

    const clientId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const client: WsClient = {
      id: clientId,
      ws,
      authenticatedAt: Date.now(),
      subscriptions: new Set(DASHBOARD_EVENTS),
    };

    this.clients.set(clientId, client);
    logger.info(`WS client connected: ${clientId}`, { total: this.clients.size });

    this.send(ws, { type: 'connected', clientId, timestamp: Date.now() });

    ws.on('message', (raw: Buffer) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type: string; events?: string[] };
        if (msg.type === 'subscribe' && msg.events) {
          client.subscriptions = new Set(msg.events);
        }
      } catch { /* ignore malformed messages */ }
    });

    ws.on('close', () => {
      this.clients.delete(clientId);
      logger.info(`WS client disconnected: ${clientId}`, { total: this.clients.size });
    });

    ws.on('error', (err: Error) => {
      logger.warn(`WS client error: ${clientId}`, { message: err.message });
    });
  }

  private broadcast(event: TradingEvent): void {
    if (this.clients.size === 0) return;

    const payload = JSON.stringify(event);
    for (const client of this.clients.values()) {
      if (!client.subscriptions.has(event.type)) continue;
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload);
      }
    }
  }

  private send(ws: WebSocket, data: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }
}
