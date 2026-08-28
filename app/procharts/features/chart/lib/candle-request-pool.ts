/**
 * Shares one abortable network request across panes that ask for the same candle series.
 * A pane owns only its lease: cancelling one consumer never cancels another consumer's work.
 */

interface SharedRequest<T> {
  controller: AbortController;
  promise: Promise<T>;
  consumers: number;
  settled: boolean;
}

const createAbortError = () => new DOMException('The operation was aborted.', 'AbortError');

const waitWithSignal = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> => {
  if (signal.aborted) return Promise.reject(createAbortError());

  return new Promise<T>((resolve, reject) => {
    const handleAbort = () => reject(createAbortError());
    signal.addEventListener('abort', handleAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', handleAbort));
  });
};

export class CandleRequestPool<T> {
  private readonly requests = new Map<string, SharedRequest<T>>();

  acquire(
    key: string,
    consumerSignal: AbortSignal,
    load: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (consumerSignal.aborted) return Promise.reject(createAbortError());

    let request = this.requests.get(key);
    if (!request) {
      const controller = new AbortController();
      request = {
        controller,
        promise: load(controller.signal),
        consumers: 0,
        settled: false,
      };
      this.requests.set(key, request);
      const createdRequest = request;
      void createdRequest.promise.then(
        () => this.markSettled(key, createdRequest),
        () => this.markSettled(key, createdRequest),
      );
    }

    request.consumers += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      request!.consumers -= 1;
      if (request!.consumers > 0) return;

      if (!request!.settled) request!.controller.abort();
      if (this.requests.get(key) === request) this.requests.delete(key);
    };

    return waitWithSignal(request.promise, consumerSignal).finally(release);
  }

  abortAll() {
    for (const request of this.requests.values()) request.controller.abort();
    this.requests.clear();
  }

  get size() {
    return this.requests.size;
  }

  private markSettled(key: string, request: SharedRequest<T>) {
    request.settled = true;
    if (request.consumers === 0 && this.requests.get(key) === request) {
      this.requests.delete(key);
    }
  }
}
