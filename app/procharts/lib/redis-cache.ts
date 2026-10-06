import { createClient, type RedisClientType } from 'redis';

const CACHE_KEY_PREFIX = 'procharting:v1:';
const REDIS_CONNECT_TIMEOUT_MS = 1_000;
const REDIS_COMMAND_TIMEOUT_MS = 1_000;
const RETRY_AFTER_FAILURE_MS = 30_000;

export interface RedisJsonClient {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    options: { expiration: { type: 'PX'; value: number } },
  ): Promise<unknown>;
  withAbortSignal?(abortSignal: AbortSignal): RedisJsonClient;
}

interface RedisJsonCacheOptions {
  commandTimeoutMs?: number;
  onCommandTimeout?: () => void;
}

class RedisOperationTimeoutError extends Error {
  constructor() {
    super('Redis operation timed out.');
  }
}

let client: RedisClientType | null = null;
let connection: Promise<RedisClientType | null> | null = null;
let unavailableUntil = 0;

const getRedisUrl = () => process.env.REDIS_URL?.trim() ?? '';

const withRedisOperationDeadline = async <Value>(
  operation: Promise<Value>,
  timeoutMs: number,
): Promise<Value> => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new RedisOperationTimeoutError()), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};

const destroyRedisClient = (staleClient: RedisClientType | null) => {
  try {
    staleClient?.destroy();
  } catch {
    // A client whose connect already failed is closed, and `destroy()` throws on it.
  }
};

const connectRedis = async (url: string): Promise<RedisClientType | null> => {
  let nextClient: RedisClientType | null = null;

  try {
    nextClient = createClient({
      socket: {
        connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
        reconnectStrategy: false,
      },
      url,
    });
    nextClient.on('error', () => {});
    // `socket.connectTimeout` covers the TCP connection. This outer deadline also
    // bounds RESP/TLS/authentication handshakes after a peer accepts the socket.
    await withRedisOperationDeadline(nextClient.connect(), REDIS_CONNECT_TIMEOUT_MS);
    client = nextClient;
    return nextClient;
  } catch {
    unavailableUntil = Date.now() + RETRY_AFTER_FAILURE_MS;
    destroyRedisClient(nextClient);
    return null;
  }
};

/**
 * A command outlived its deadline: drop the stalled client and serve misses until the
 * backoff ends.
 */
const markRedisUnavailable = () => {
  unavailableUntil = Date.now() + RETRY_AFTER_FAILURE_MS;
  destroyRedisClient(client);
  client = null;
};

const getRedisClient = async (): Promise<RedisJsonClient | null> => {
  const url = getRedisUrl();
  if (!url || unavailableUntil > Date.now()) {
    return null;
  }

  if (client?.isReady) {
    return client;
  }

  if (!connection) {
    connection = connectRedis(url).finally(() => {
      connection = null;
    });
  }

  return connection;
};

export const createRedisJsonCache = (
  resolveClient: () => Promise<RedisJsonClient | null>,
  {
    commandTimeoutMs = REDIS_COMMAND_TIMEOUT_MS,
    onCommandTimeout = markRedisUnavailable,
  }: RedisJsonCacheOptions = {},
) => {
  // Only a stalled command backs off. A corrupt value or a caller's abort says
  // nothing about whether Redis is up.
  const reportTimeout = (error: unknown) => {
    if (error instanceof RedisOperationTimeoutError) onCommandTimeout();
  };

  return {
    get: async <Value>(key: string, signal?: AbortSignal): Promise<Value | null> => {
      try {
        const cached = await resolveClient();
        const commandClient = signal ? (cached?.withAbortSignal?.(signal) ?? cached) : cached;
        if (!commandClient) {
          return null;
        }

        const serialized = await withRedisOperationDeadline(
          commandClient.get(`${CACHE_KEY_PREFIX}${key}`),
          commandTimeoutMs,
        );
        return serialized === null ? null : (JSON.parse(serialized) as Value);
      } catch (error) {
        reportTimeout(error);
        return null;
      }
    },
    set: async (
      key: string,
      value: unknown,
      ttlMs: number,
      signal?: AbortSignal,
    ): Promise<void> => {
      if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
        return;
      }

      try {
        const cached = await resolveClient();
        if (!cached) {
          return;
        }

        const commandClient = signal ? (cached.withAbortSignal?.(signal) ?? cached) : cached;
        await withRedisOperationDeadline(
          commandClient.set(`${CACHE_KEY_PREFIX}${key}`, JSON.stringify(value), {
            expiration: { type: 'PX', value: Math.ceil(ttlMs) },
          }),
          commandTimeoutMs,
        );
      } catch (error) {
        // Redis is optional. Upstream API responses remain available without it.
        reportTimeout(error);
      }
    },
  };
};

export const redisJsonCache = createRedisJsonCache(getRedisClient);

/**
 * Insert into an in-process L1 cache while keeping it bounded.
 *
 * The route-local `Map` caches in front of Redis had no size limit, and several are keyed
 * by something the caller controls — the crypto quotes key is the whole requested symbol
 * list — so the key space, and with it the process's memory, grew without end. A `Map`
 * iterates in insertion order, so deleting before setting makes the first key the least
 * recently written, which is the one to drop. This is the same eviction
 * `writeTechnicalsMemoryCache` in lib/scannerProviders.ts already uses.
 */
export const setBoundedCacheEntry = <K, V>(
  cache: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number,
) => {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
};
