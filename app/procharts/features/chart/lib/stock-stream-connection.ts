// Match the stream endpoint's admission Retry-After. Native EventSource cannot
// expose the status or headers when an HTTP rejection permanently closes it.
export const STOCK_STREAM_REJECTION_RETRY_MS = 60_000;
export const STOCK_STREAM_SUBSCRIPTION_DELAY_MS = 500;

export function connectStockStream({
  url,
  onMessage,
  onError,
  retryState,
}: {
  url: string;
  onMessage: (event: MessageEvent<string>) => void;
  onError: () => void;
  // Keep this state with the workspace so subscription edits retain cooldowns.
  retryState: { retryAfter: number };
}): { close: () => void } {
  let disposed = false;
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  const connect = () => {
    timer = undefined;
    if (disposed) return;
    const current = new EventSource(url);
    source = current;
    current.onmessage = (event) => {
      if (disposed || source !== current) return;
      failures = 0;
      onMessage(event);
    };
    current.onerror = () => {
      if (disposed || source !== current) return;
      const rejected = current.readyState === EventSource.CLOSED;
      // Own retries in one place: cancel the browser's native reconnect before
      // scheduling ours, including after the server's normal stream deadline.
      current.close();
      source = null;
      const delay = rejected
        ? STOCK_STREAM_REJECTION_RETRY_MS
        : Math.min(1_000 * 2 ** Math.min(failures, 6), STOCK_STREAM_REJECTION_RETRY_MS);
      failures += 1;
      const retryDelay = delay + Math.floor(Math.random() * delay * 0.1);
      if (rejected) retryState.retryAfter = Date.now() + retryDelay;
      timer = setTimeout(connect, retryDelay);
      onError();
    };
  };

  // Rapid pane/symbol/timeframe edits dispose this timer before opening a
  // socket, so only a settled subscription set consumes an admission slot.
  timer = setTimeout(
    connect,
    Math.max(STOCK_STREAM_SUBSCRIPTION_DELAY_MS, retryState.retryAfter - Date.now()),
  );
  return {
    close: () => {
      disposed = true;
      clearTimeout(timer);
      source?.close();
      source = null;
    },
  };
}
