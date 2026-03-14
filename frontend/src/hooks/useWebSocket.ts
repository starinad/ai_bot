import { useEffect, useRef } from 'react';
import { WsClient } from '../services/websocket/WsClient.js';

let wsClientInstance: WsClient | null = null;

export function useWebSocket(token: string | null): void {
  const initialized = useRef(false);

  useEffect(() => {
    if (!token || initialized.current) return;
    initialized.current = true;

    const wsUrl = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws?token=${token}`;
    wsClientInstance = new WsClient(wsUrl);
    wsClientInstance.connect();

    return () => {
      wsClientInstance?.disconnect();
      wsClientInstance = null;
      initialized.current = false;
    };
  }, [token]);
}
