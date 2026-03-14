import { useEffect, useRef } from 'react';

export function usePolling(callback: () => void | Promise<void>, intervalMs: number, immediate = true): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    const run = () => { void callbackRef.current(); };
    if (immediate) run();
    const id = setInterval(run, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, immediate]);
}
