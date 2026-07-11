import { createClient, type RedisClientType } from 'redis';

const CACHE_KEY_PREFIX = 'procharting:v1:';
const RETRY_AFTER_FAILURE_MS = 30_000;

export interface RedisJsonClient {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    options: { expiration: { type: 'PX'; value: number } },
  ): Promise<unknown>;
}

let client: RedisClientType | null = null;
let connection: Promise<RedisClientType | null> | null = null;
let unavailableUntil = 0;

const getRedisUrl = () => process.env.REDIS_URL?.trim() ?? '';

const connectRedis = async (url: string): Promise<RedisClientType | null> => {
  let nextClient: RedisClientType | null = null;

  try {
    nextClient = createClient({
      socket: {
        connectTimeout: 1_000,
        reconnectStrategy: false,
      },
      url,
    });
    nextClient.on('error', () => {});
    await nextClient.connect();
    client = nextClient;
    return nextClient;
  } catch {
    nextClient?.destroy();
    unavailableUntil = Date.now() + RETRY_AFTER_FAILURE_MS;
    return null;
  }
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

export const createRedisJsonCache = (resolveClient: () => Promise<RedisJsonClient | null>) => ({
  get: async <Value>(key: string): Promise<Value | null> => {
    try {
      const cached = await resolveClient();
      const serialized = await cached?.get(`${CACHE_KEY_PREFIX}${key}`);
      return serialized === null || serialized === undefined
        ? null
        : (JSON.parse(serialized) as Value);
    } catch {
      return null;
    }
  },
  set: async (key: string, value: unknown, ttlMs: number): Promise<void> => {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      return;
    }

    try {
      const cached = await resolveClient();
      if (!cached) {
        return;
      }

      await cached.set(`${CACHE_KEY_PREFIX}${key}`, JSON.stringify(value), {
        expiration: { type: 'PX', value: Math.ceil(ttlMs) },
      });
    } catch {
      // Redis is optional. Upstream API responses remain available without it.
    }
  },
});

export const redisJsonCache = createRedisJsonCache(getRedisClient);
