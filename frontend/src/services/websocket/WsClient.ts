import { WsEvent, Account, Position, MarkPrice, Candle, Signal, TradeRecord } from '../../types/index.js';
import { useAccountStore } from '../../store/accountStore.js';
import { useRiskStore } from '../../store/riskStore.js';
import { useSystemStore } from '../../store/systemStore.js';
import { useMarketStore } from '../../store/marketStore.js';
import { useTradesStore } from '../../store/tradesStore.js';
import { useLogsStore } from '../../store/logsStore.js';
import { useBacktestStore } from '../../store/backtestStore.js';
import { useSignalsStore } from '../../store/signalsStore.js';

const RECONNECT_DELAYS = [1000, 2000, 5000, 10000, 30000];
const HEARTBEAT_INTERVAL = 30_000;

export class WsClient {
  private ws: WebSocket | null = null;
  private reconnectAttempt = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  connect(): void {
    this.closed = false;
    this.open();
  }

  disconnect(): void {
    this.closed = true;
    this.cleanup();
    this.ws?.close();
  }

  private open(): void {
    this.ws = new WebSocket(this.url);
    useSystemStore.getState().setWsReconnecting(this.reconnectAttempt > 0);

    this.ws.onopen = () => {
      this.reconnectAttempt = 0;
      useSystemStore.getState().setWsConnected(true);
      useSystemStore.getState().setWsReconnecting(false);
      this.startHeartbeat();
    };

    this.ws.onmessage = (evt: MessageEvent<string>) => {
      try {
        const event = JSON.parse(evt.data) as WsEvent;
        useSystemStore.getState().setLastEventAt(Date.now());
        this.dispatch(event);
      } catch {
        // ignore malformed messages
      }
    };

    this.ws.onclose = () => {
      this.cleanup();
      useSystemStore.getState().setWsConnected(false);
      if (!this.closed) this.scheduleReconnect();
    };

    this.ws.onerror = () => {
      // onclose will fire after onerror
    };
  }

  private dispatch(event: WsEvent): void {
    const { setAccount, updatePosition, removePosition } = useAccountStore.getState();
    const { setMetrics, setMode, addAlert } = useRiskStore.getState();
    const { updateMarkPrice, updateCandle } = useMarketStore.getState();
    useSystemStore.getState(); // access store for side effects (wsConnected state managed in onopen/onclose)
    const { prependTrade } = useTradesStore.getState();
    const { addEntry } = useLogsStore.getState();
    const { setProgress, setRunning } = useBacktestStore.getState();
    const { addSignal, updateSignal } = useSignalsStore.getState();

    switch (event.type) {
      case 'portfolio:account:updated':
        setAccount(event.payload as Account);
        break;
      case 'portfolio:position:opened':
      case 'portfolio:position:updated':
        updatePosition(event.payload as Position);
        break;
      case 'portfolio:position:closed':
        removePosition((event.payload as Position).id);
        break;
      case 'portfolio:trade:recorded':
        prependTrade(event.payload as TradeRecord);
        break;
      case 'market:markprice:updated':
        updateMarkPrice(event.payload as MarkPrice);
        break;
      case 'market:candle:updated':
      case 'market:candle:closed':
        updateCandle(event.payload as Candle);
        break;
      case 'signal:generated':
        addSignal(event.payload as Signal);
        break;
      case 'signal:rejected': {
        const p = event.payload as { signal: Signal; reason: string };
        addSignal({ ...p.signal, status: 'REJECTED' });
        break;
      }
      case 'risk:approval': {
        const p = event.payload as { signalId: string; status: 'APPROVED' | 'REJECTED'; reasons: string[] };
        updateSignal(p.signalId, { status: p.status });
        break;
      }
      case 'risk:emergency:halt':
        setMode('HALTED');
        addAlert('Emergency halt: ' + (event.payload as { reason: string }).reason, 'critical');
        break;
      case 'risk:warning':
        addAlert('Risk warning: ' + (event.payload as { metric: string }).metric, 'warning');
        break;
      case 'risk:limit:breached':
        addAlert('Risk limit: ' + (event.payload as { limitType: string }).limitType, 'critical');
        break;
      case 'risk:parameters:updated':
        if (useRiskStore.getState().metrics) {
          const m = useRiskStore.getState().metrics!;
          setMetrics({ ...m, parameters: { ...m.parameters, ...(event.payload as object) } });
        }
        break;
      case 'system:started':
        setMode((event.payload as { mode: string }).mode as 'LIVE' | 'PAPER' | 'HALTED');
        break;
      case 'system:halted':
        setMode('HALTED');
        addAlert('System halted: ' + (event.payload as { reason: string }).reason, 'critical');
        break;
      case 'system:resumed':
        setMode('PAPER');
        break;
      case 'system:error': {
        const e = event.payload as { severity: string; component: string; message: string };
        addEntry({
          id: event.correlationId,
          level: e.severity === 'CRITICAL' || e.severity === 'ERROR' ? 'error' : 'warn',
          message: e.message,
          component: e.component,
          timestamp: event.timestamp,
        });
        break;
      }
      case 'backtest:started':
        setRunning((event.payload as { runId: string }).runId);
        break;
      case 'backtest:progress':
        setProgress((event.payload as { percentComplete: number }).percentComplete);
        break;
      case 'backtest:completed':
        setRunning(null);
        addEntry({
          id: event.correlationId,
          level: 'info',
          message: 'Backtest completed: ' + (event.payload as { runId: string }).runId,
          component: 'BacktestEngine',
          timestamp: event.timestamp,
        });
        break;
      case 'backtest:failed':
        setRunning(null);
        addAlert('Backtest failed: ' + (event.payload as { error: string }).error, 'critical');
        break;
    }

    // Forward to log store (skip high-frequency market data events)
    const NOISY = new Set(['market:markprice:updated', 'market:candle:updated', 'portfolio:pnl:updated']);
    if (!NOISY.has(event.type)) {
      addEntry({
        id: event.correlationId,
        level: 'debug',
        message: event.type,
        component: event.source,
        timestamp: event.timestamp,
        meta: event.payload as Record<string, unknown>,
      });
    }
  }

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, HEARTBEAT_INTERVAL);
  }

  private cleanup(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    const delay = RECONNECT_DELAYS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS.length - 1)] ?? 30000;
    this.reconnectAttempt++;
    useSystemStore.getState().setWsReconnecting(true);
    setTimeout(() => this.open(), delay);
  }
}
