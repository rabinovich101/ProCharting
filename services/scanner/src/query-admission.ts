import type { Pool } from 'pg';

/** Queues queries before pg starts its pool-acquisition timeout; direct client leases stay separate. */
export const limitPoolQueries = (pool: Pool, concurrency: number): void => {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new Error('Query concurrency must be a positive integer.');
  }
  const pending: Array<(release: () => void) => void> = [];
  let active = 0;
  const dispatch = (): void => {
    while (active < concurrency && pending.length > 0) {
      const start = pending.shift();
      if (!start) return;
      active += 1;
      let released = false;
      start(() => {
        if (released) return;
        released = true;
        active -= 1;
        queueMicrotask(dispatch);
      });
    }
  };
  const enqueue = (start: (release: () => void) => void): void => {
    pending.push(start);
    dispatch();
  };

  // A function proxy retains pg's overloads, including query configs, rowMode and callbacks.
  pool.query = new Proxy(pool.query.bind(pool), {
    apply(query, receiver: unknown, args: unknown[]): unknown {
      const callback = args.length > 1 ? args.at(-1) : undefined;
      if (typeof callback === 'function') {
        enqueue((release) => {
          let callbackInvoked = false;
          const complete = (...result: unknown[]): void => {
            callbackInvoked = true;
            release();
            Reflect.apply(callback, undefined, result);
          };
          try {
            Reflect.apply(query, receiver, [...args.slice(0, -1), complete]);
          } catch (error) {
            release();
            if (callbackInvoked) throw error;
            Reflect.apply(callback, undefined, [error]);
          }
        });
        return undefined;
      }

      return new Promise<unknown>((resolve, reject) => {
        enqueue((release) => {
          let result: unknown;
          try {
            result = Reflect.apply(query, receiver, args);
          } catch (error) {
            release();
            reject(error);
            return;
          }
          Promise.resolve(result).then(
            (value) => {
              release();
              resolve(value);
            },
            (error: unknown) => {
              release();
              reject(error);
            },
          );
        });
      });
    },
  });
};
