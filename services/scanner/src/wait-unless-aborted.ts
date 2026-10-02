/**
 * Waits for work other callers may share, and stops waiting when this caller's signal aborts.
 *
 * The work itself is never cancelled: a client that gave up must not take the base-row reload
 * or a custom-extreme read away from the scans still waiting on it. Rejects with the signal's
 * reason. The handler attached here also covers a rejection that lands after the caller left.
 */
export const waitUnlessAborted = <T>(sharedWork: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return sharedWork;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const stopWaiting = (): void => reject(signal.reason);
    signal.addEventListener('abort', stopWaiting, { once: true });
    sharedWork
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', stopWaiting));
  });
};
