import { createHash } from 'node:crypto';
import { createClient, type RedisClientType } from 'redis';

import { trustedClientAddress } from './trusted-client-address.ts';

const MAX_FAILED_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const LOCKOUT_MS = 15 * 60 * 1000;
const DEFAULT_MEMORY_MAX_ENTRIES = 1_000;
const REDIS_CONNECT_TIMEOUT_MS = 1_000;
const REDIS_COMMAND_TIMEOUT_MS = 1_000;
const REDIS_RETRY_DELAY_MS = 5_000;
const REDIS_KEY_PREFIX = 'procharting:v1:admin-login:';

const RECORD_FAILED_ATTEMPT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
if count >= tonumber(ARGV[3]) then
  redis.call("PEXPIRE", KEYS[1], ARGV[2])
end
return count
`;

interface LoginAttemptState {
  count: number;
  lockedUntil: number;
  resetAt: number;
}

export interface AdminLoginRateLimitRedisClient {
  del(key: string): Promise<unknown>;
  eval(script: string, options: { arguments: string[]; keys: string[] }): Promise<unknown>;
  get(key: string): Promise<string | null>;
}

export type AdminLoginRateLimitCheck = 'allowed' | 'locked' | 'unavailable';
export type AdminLoginRateLimitMutation = 'ok' | 'unavailable';

interface AdminLoginRateLimiterOptions {
  getRedisUrl?: () => string;
  isKubernetesRuntime?: () => boolean;
  maxMemoryEntries?: number;
  onRedisError?: () => void;
  redisCommandTimeoutMs?: number;
  resolveRedisClient?: () => Promise<AdminLoginRateLimitRedisClient | null>;
}

let redisClient: RedisClientType | null = null;
let redisConnection: Promise<RedisClientType | null> | null = null;
let redisConnectionUrl = '';
let redisUnavailableUntil = 0;

const destroyRedisClient = () => {
  try {
    redisClient?.destroy();
  } catch {
    // A failed command may already have closed the socket.
  }
  redisClient = null;
  redisConnection = null;
  redisConnectionUrl = '';
};

const markRedisUnavailable = () => {
  destroyRedisClient();
  redisUnavailableUntil = Date.now() + REDIS_RETRY_DELAY_MS;
};

const withRedisOperationDeadline = async <Value>(
  operation: Promise<Value>,
  timeoutMs: number,
): Promise<Value> => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Redis operation timed out.')), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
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
    redisClient = nextClient;
    redisConnectionUrl = url;
    return nextClient;
  } catch {
    redisUnavailableUntil = Date.now() + REDIS_RETRY_DELAY_MS;
    try {
      nextClient?.destroy();
    } catch {
      // A failed connect may already have closed the socket, and `destroy()` then throws.
    }
    return null;
  }
};

const resolveRedisClient = async (): Promise<AdminLoginRateLimitRedisClient | null> => {
  const url = process.env.REDIS_URL?.trim() ?? '';
  if (!url || redisUnavailableUntil > Date.now()) {
    return null;
  }

  if (redisClient?.isReady && redisConnectionUrl === url) {
    return redisClient;
  }

  if (redisConnectionUrl && redisConnectionUrl !== url) {
    destroyRedisClient();
  }

  if (!redisConnection) {
    redisConnection = connectRedis(url).finally(() => {
      redisConnection = null;
    });
  }

  return redisConnection;
};

export const createAdminLoginAttemptKey = (headers: Headers): string => {
  // One bounded bucket per trusted client address prevents an attacker from
  // allocating a new Redis key for every invented username. This deployment
  // has one admin identity, so username cardinality adds no legitimate value.
  const digest = createHash('sha256').update(trustedClientAddress(headers)).digest('hex');

  return `${REDIS_KEY_PREFIX}${digest}`;
};

export const createAdminLoginRateLimiter = (options: AdminLoginRateLimiterOptions = {}) => {
  const getRedisUrl = options.getRedisUrl ?? (() => process.env.REDIS_URL?.trim() ?? '');
  const isKubernetesRuntime =
    options.isKubernetesRuntime ?? (() => Boolean(process.env.KUBERNETES_SERVICE_HOST?.trim()));
  const requestedMaxMemoryEntries = options.maxMemoryEntries;
  const maxMemoryEntries =
    requestedMaxMemoryEntries !== undefined &&
    Number.isSafeInteger(requestedMaxMemoryEntries) &&
    requestedMaxMemoryEntries > 0
      ? requestedMaxMemoryEntries
      : DEFAULT_MEMORY_MAX_ENTRIES;
  const redisCommandTimeoutMs = options.redisCommandTimeoutMs ?? REDIS_COMMAND_TIMEOUT_MS;
  if (!Number.isSafeInteger(redisCommandTimeoutMs) || redisCommandTimeoutMs < 1) {
    throw new Error('Redis command timeout must be a positive integer.');
  }
  const onRedisError = options.onRedisError ?? markRedisUnavailable;
  const getRedisClient = options.resolveRedisClient ?? resolveRedisClient;
  const memoryAttempts = new Map<string, LoginAttemptState>();

  const useRedis = (): boolean => Boolean(getRedisUrl());

  const pruneMemoryAttempts = (now: number) => {
    for (const [key, state] of memoryAttempts) {
      if (state.resetAt <= now && state.lockedUntil <= now) {
        memoryAttempts.delete(key);
      }
    }
  };

  const setMemoryAttempt = (key: string, state: LoginAttemptState) => {
    memoryAttempts.delete(key);
    memoryAttempts.set(key, state);
    while (memoryAttempts.size > maxMemoryEntries) {
      const oldestKey = memoryAttempts.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      memoryAttempts.delete(oldestKey);
    }
  };

  const runRedis = async <Value>(
    operation: (client: AdminLoginRateLimitRedisClient) => Promise<Value>,
  ): Promise<{ status: 'ok'; value: Value } | { status: 'unavailable' }> => {
    try {
      const client = await getRedisClient();
      if (!client) {
        return { status: 'unavailable' };
      }
      return {
        status: 'ok',
        value: await withRedisOperationDeadline(operation(client), redisCommandTimeoutMs),
      };
    } catch {
      onRedisError();
      return { status: 'unavailable' };
    }
  };

  return {
    check: async (key: string, now = Date.now()): Promise<AdminLoginRateLimitCheck> => {
      if (useRedis()) {
        const result = await runRedis((client) => client.get(key));
        if (result.status === 'unavailable') {
          return 'unavailable';
        }
        if (result.value === null) {
          return 'allowed';
        }

        const parsedCount = Number(result.value);
        if (!Number.isSafeInteger(parsedCount) || parsedCount < 1) {
          return 'unavailable';
        }
        return parsedCount >= MAX_FAILED_ATTEMPTS ? 'locked' : 'allowed';
      }

      if (isKubernetesRuntime()) {
        return 'unavailable';
      }

      pruneMemoryAttempts(now);
      const state = memoryAttempts.get(key);
      return state && state.lockedUntil > now ? 'locked' : 'allowed';
    },

    clear: async (key: string): Promise<AdminLoginRateLimitMutation> => {
      if (useRedis()) {
        const result = await runRedis((client) => client.del(key));
        return result.status === 'unavailable' ? 'unavailable' : 'ok';
      }

      if (isKubernetesRuntime()) {
        return 'unavailable';
      }

      memoryAttempts.delete(key);
      return 'ok';
    },

    recordFailure: async (key: string, now = Date.now()): Promise<AdminLoginRateLimitMutation> => {
      if (useRedis()) {
        const result = await runRedis((client) =>
          client.eval(RECORD_FAILED_ATTEMPT_SCRIPT, {
            arguments: [String(ATTEMPT_WINDOW_MS), String(LOCKOUT_MS), String(MAX_FAILED_ATTEMPTS)],
            keys: [key],
          }),
        );
        if (result.status === 'unavailable') {
          return 'unavailable';
        }
        const parsedCount = typeof result.value === 'number' ? result.value : Number(result.value);
        return Number.isSafeInteger(parsedCount) && parsedCount >= 1 ? 'ok' : 'unavailable';
      }

      if (isKubernetesRuntime()) {
        return 'unavailable';
      }

      pruneMemoryAttempts(now);
      const current = memoryAttempts.get(key);
      const state =
        current && current.resetAt > now
          ? current
          : {
              count: 0,
              lockedUntil: 0,
              resetAt: now + ATTEMPT_WINDOW_MS,
            };

      state.count += 1;
      if (state.count >= MAX_FAILED_ATTEMPTS) {
        state.lockedUntil = now + LOCKOUT_MS;
        state.resetAt = state.lockedUntil;
      }
      setMemoryAttempt(key, state);
      return 'ok';
    },
  };
};

export const adminLoginRateLimiter = createAdminLoginRateLimiter();
