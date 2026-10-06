import { createHash, randomUUID } from 'node:crypto';

import { createClient, type RedisClientType } from 'redis';

const REDIS_CONNECT_TIMEOUT_MS = 1_000;
const REDIS_COMMAND_TIMEOUT_MS = 1_000;
const REDIS_RETRY_DELAY_MS = 5_000;
const REDIS_KEY_PREFIX = 'procharting:v1:admission:';
const NAME_PATTERN = /^[a-z0-9-]{1,64}$/u;
const MAX_IDENTITY_LENGTH = 256;
const MAX_LIMIT = 100_000;
const MAX_DURATION_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_MEMORY_MAX_KEYS = 5_000;

const ACQUIRE_SCRIPT = `
local rate_count = tonumber(ARGV[1])
local cursor = 2
local rate_maximums = {}
local rate_windows = {}
for index = 1, rate_count do
  rate_maximums[index] = tonumber(ARGV[cursor])
  rate_windows[index] = tonumber(ARGV[cursor + 1])
  cursor = cursor + 2
end

local concurrency_count = tonumber(ARGV[cursor])
cursor = cursor + 1
local concurrency_maximums = {}
for index = 1, concurrency_count do
  concurrency_maximums[index] = tonumber(ARGV[cursor])
  cursor = cursor + 1
end

local lease_ttl = tonumber(ARGV[cursor])
local lease_id = ARGV[cursor + 1]
local redis_time = redis.call('TIME')
local now = redis_time[1] * 1000 + math.floor(redis_time[2] / 1000)
local lease_expires_at = now + lease_ttl

for index = 1, rate_count do
  local key = KEYS[index]
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - rate_windows[index])
  if redis.call('ZCARD', key) >= rate_maximums[index] then
    return 0
  end
end

for index = 1, concurrency_count do
  local key = KEYS[rate_count + index]
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
  if redis.call('ZCARD', key) >= concurrency_maximums[index] then
    return 0
  end
end

for index = 1, rate_count do
  redis.call('ZADD', KEYS[index], now, lease_id)
  redis.call('PEXPIRE', KEYS[index], rate_windows[index])
end

for index = 1, concurrency_count do
  local key = KEYS[rate_count + index]
  redis.call('ZADD', key, lease_expires_at, lease_id)
  redis.call('PEXPIRE', key, lease_ttl)
end

return 1
`;

const RELEASE_SCRIPT = `
for index, key in ipairs(KEYS) do
  redis.call('ZREM', key, ARGV[1])
  if redis.call('ZCARD', key) == 0 then
    redis.call('DEL', key)
  end
end
return 1
`;

// Only a lease that is still a member is extended: once an acquire has pruned it as expired,
// its slot may already belong to someone else and must not be taken back.
const RENEW_SCRIPT = `
local lease_ttl = tonumber(ARGV[2])
local redis_time = redis.call('TIME')
local now = redis_time[1] * 1000 + math.floor(redis_time[2] / 1000)
for index, key in ipairs(KEYS) do
  if redis.call('ZSCORE', key, ARGV[1]) then
    redis.call('ZADD', key, now + lease_ttl, ARGV[1])
    redis.call('PEXPIRE', key, lease_ttl)
  end
end
return 1
`;

export interface DistributedAdmissionRedisClient {
  eval(script: string, options: { arguments: string[]; keys: string[] }): Promise<unknown>;
}

export interface AdmissionRateLimit {
  identity: string;
  limit: number;
  scope: string;
  windowMs: number;
}

export interface AdmissionConcurrencyLimit {
  identity: string;
  limit: number;
  scope: string;
}

export interface AdmissionRequest {
  concurrency: AdmissionConcurrencyLimit[];
  group: string;
  leaseTtlMs: number;
  rates: AdmissionRateLimit[];
}

/**
 * `renew` extends the concurrency lease by another `leaseTtlMs` from now. A holder that keeps
 * renewing can use a short TTL, so a lease whose process died without releasing (a deploy
 * removing the old app slot, a crash) frees its slot within one TTL. A failed renewal never
 * throws, and a failed renewal command does not mark Redis unavailable: the lease simply lapses,
 * which admits one more caller rather than cutting this one or anyone else. A renewal that has
 * to reconnect and cannot sets the same connect backoff as any other caller.
 */
export type AdmissionResult =
  | { status: 'acquired'; release: () => Promise<void>; renew: () => Promise<void> }
  | { status: 'denied' | 'unavailable' };

interface DistributedAdmissionOptions {
  createLeaseId?: () => string;
  getRedisUrl?: () => string;
  isKubernetesRuntime?: () => boolean;
  maxMemoryKeys?: number;
  now?: () => number;
  onRedisError?: () => void;
  redisCommandTimeoutMs?: number;
  resolveRedisClient?: () => Promise<DistributedAdmissionRedisClient | null>;
}

interface MemoryRateState {
  attempts: number[];
  windowMs: number;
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
      socket: { connectTimeout: REDIS_CONNECT_TIMEOUT_MS, reconnectStrategy: false },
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

const resolveRedisClient = async (): Promise<DistributedAdmissionRedisClient | null> => {
  const url = process.env.REDIS_URL?.trim() ?? '';
  if (!url || redisUnavailableUntil > Date.now()) return null;

  if (redisClient?.isReady && redisConnectionUrl === url) return redisClient;
  if (redisClient && redisConnectionUrl !== url) destroyRedisClient();
  if (redisClient && !redisClient.isReady) destroyRedisClient();

  if (!redisConnection) {
    redisConnection = connectRedis(url).finally(() => {
      redisConnection = null;
    });
  }
  return redisConnection;
};

const validateName = (value: string, label: string) => {
  if (!NAME_PATTERN.test(value)) throw new Error(`${label} must be a lowercase bounded name.`);
};

const validateLimit = (value: number, label: string) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw new Error(`${label} must be a positive bounded integer.`);
  }
};

const validateDuration = (value: number, label: string) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_DURATION_MS) {
    throw new Error(`${label} must be a positive bounded duration.`);
  }
};

const identityDigest = (identity: string): string => {
  if (identity.length === 0 || identity.length > MAX_IDENTITY_LENGTH) {
    throw new Error('Admission identity must be non-empty and bounded.');
  }
  return createHash('sha256').update(identity).digest('hex');
};

const admissionKey = (
  group: string,
  kind: 'concurrency' | 'rate',
  scope: string,
  identity: string,
) => `${REDIS_KEY_PREFIX}${group}:${kind}:${scope}:${identityDigest(identity)}`;

const normalizedRequest = (request: AdmissionRequest) => {
  validateName(request.group, 'Admission group');
  validateDuration(request.leaseTtlMs, 'Admission lease TTL');
  if (request.rates.length + request.concurrency.length === 0) {
    throw new Error('Admission requires at least one limit.');
  }

  const rates = request.rates.map((limit) => {
    validateName(limit.scope, 'Rate scope');
    validateLimit(limit.limit, 'Rate limit');
    validateDuration(limit.windowMs, 'Rate window');
    return { ...limit, key: admissionKey(request.group, 'rate', limit.scope, limit.identity) };
  });
  const concurrency = request.concurrency.map((limit) => {
    validateName(limit.scope, 'Concurrency scope');
    validateLimit(limit.limit, 'Concurrency limit');
    return {
      ...limit,
      key: admissionKey(request.group, 'concurrency', limit.scope, limit.identity),
    };
  });

  const keys = [...rates.map(({ key }) => key), ...concurrency.map(({ key }) => key)];
  if (new Set(keys).size !== keys.length) throw new Error('Admission limit keys must be unique.');
  return { concurrency, rates };
};

export const createDistributedAdmission = (options: DistributedAdmissionOptions = {}) => {
  const getRedisUrl = options.getRedisUrl ?? (() => process.env.REDIS_URL?.trim() ?? '');
  const isKubernetesRuntime =
    options.isKubernetesRuntime ?? (() => Boolean(process.env.KUBERNETES_SERVICE_HOST?.trim()));
  const getRedisClient = options.resolveRedisClient ?? resolveRedisClient;
  const onRedisError = options.onRedisError ?? markRedisUnavailable;
  const now = options.now ?? Date.now;
  const createLeaseId = options.createLeaseId ?? randomUUID;
  const maxMemoryKeys = options.maxMemoryKeys ?? DEFAULT_MEMORY_MAX_KEYS;
  const redisCommandTimeoutMs = options.redisCommandTimeoutMs ?? REDIS_COMMAND_TIMEOUT_MS;
  validateLimit(maxMemoryKeys, 'Memory key limit');
  validateDuration(redisCommandTimeoutMs, 'Redis command timeout');

  const memoryRates = new Map<string, MemoryRateState>();
  const memoryConcurrency = new Map<string, Map<string, number>>();

  const acquireInMemory = (
    request: AdmissionRequest,
    limits: ReturnType<typeof normalizedRequest>,
  ): AdmissionResult => {
    const acquiredAt = now();
    const leaseId = createLeaseId();
    const leaseExpiresAt = acquiredAt + request.leaseTtlMs;

    for (const [key, state] of memoryRates) {
      state.attempts = state.attempts.filter(
        (attemptedAt) => attemptedAt > acquiredAt - state.windowMs,
      );
      if (state.attempts.length === 0) memoryRates.delete(key);
    }
    for (const [key, leases] of memoryConcurrency) {
      for (const [id, expiresAt] of leases) {
        if (expiresAt <= acquiredAt) leases.delete(id);
      }
      if (leases.size === 0) memoryConcurrency.delete(key);
    }

    for (const { key, limit } of limits.rates) {
      if ((memoryRates.get(key)?.attempts.length ?? 0) >= limit) {
        return { status: 'denied' };
      }
    }
    for (const { key, limit } of limits.concurrency) {
      if ((memoryConcurrency.get(key)?.size ?? 0) >= limit) return { status: 'denied' };
    }

    const newKeys = [
      ...limits.rates.filter(({ key }) => !memoryRates.has(key)),
      ...limits.concurrency.filter(({ key }) => !memoryConcurrency.has(key)),
    ].length;
    if (memoryRates.size + memoryConcurrency.size + newKeys > maxMemoryKeys) {
      return { status: 'unavailable' };
    }

    for (const { key, windowMs } of limits.rates) {
      const state = memoryRates.get(key);
      memoryRates.set(key, {
        attempts: [...(state?.attempts ?? []), acquiredAt],
        windowMs,
      });
    }
    for (const { key } of limits.concurrency) {
      const leases = memoryConcurrency.get(key) ?? new Map<string, number>();
      leases.set(leaseId, leaseExpiresAt);
      memoryConcurrency.set(key, leases);
    }

    let released = false;
    return {
      status: 'acquired',
      release: async () => {
        if (released) return;
        released = true;
        for (const { key } of limits.concurrency) {
          const leases = memoryConcurrency.get(key);
          leases?.delete(leaseId);
          if (leases?.size === 0) memoryConcurrency.delete(key);
        }
      },
      renew: async () => {
        if (released) return;
        const renewedUntil = now() + request.leaseTtlMs;
        for (const { key } of limits.concurrency) {
          const leases = memoryConcurrency.get(key);
          if (leases?.has(leaseId)) leases.set(leaseId, renewedUntil);
        }
      },
    };
  };

  return {
    acquire: async (request: AdmissionRequest): Promise<AdmissionResult> => {
      const limits = normalizedRequest(request);
      const redisUrl = getRedisUrl();
      if (!redisUrl) {
        return isKubernetesRuntime() ? { status: 'unavailable' } : acquireInMemory(request, limits);
      }

      const leaseId = createLeaseId();
      const concurrencyKeys = limits.concurrency.map(({ key }) => key);
      const arguments_ = [
        String(limits.rates.length),
        ...limits.rates.flatMap(({ limit, windowMs }) => [String(limit), String(windowMs)]),
        String(limits.concurrency.length),
        ...limits.concurrency.map(({ limit }) => String(limit)),
        String(request.leaseTtlMs),
        leaseId,
      ];

      try {
        const client = await getRedisClient();
        if (!client) return { status: 'unavailable' };
        const result = await withRedisOperationDeadline(
          client.eval(ACQUIRE_SCRIPT, {
            arguments: arguments_,
            keys: [...limits.rates.map(({ key }) => key), ...concurrencyKeys],
          }),
          redisCommandTimeoutMs,
        );
        const acquired = typeof result === 'number' ? result : Number(result);
        if (acquired === 0) return { status: 'denied' };
        if (acquired !== 1) {
          onRedisError();
          return { status: 'unavailable' };
        }

        let released = false;
        return {
          status: 'acquired',
          release: async () => {
            if (released || concurrencyKeys.length === 0) return;
            released = true;
            try {
              const releaseClient = await getRedisClient();
              if (!releaseClient) return;
              await withRedisOperationDeadline(
                releaseClient.eval(RELEASE_SCRIPT, {
                  arguments: [leaseId],
                  keys: concurrencyKeys,
                }),
                redisCommandTimeoutMs,
              );
            } catch {
              // The lease expires even if a crashed connection cannot release it eagerly.
              onRedisError();
            }
          },
          renew: async () => {
            if (released || concurrencyKeys.length === 0) return;
            try {
              const renewClient = await getRedisClient();
              if (!renewClient) return;
              await withRedisOperationDeadline(
                renewClient.eval(RENEW_SCRIPT, {
                  arguments: [leaseId, String(request.leaseTtlMs)],
                  keys: concurrencyKeys,
                }),
                redisCommandTimeoutMs,
              );
            } catch {
              // The lease lapses at its last expiry instead of being extended. This must not
              // trip the process-wide breaker: renewals run every heartbeat whatever the
              // traffic, so one stalled or out-of-memory reply would otherwise turn into 503s
              // for every admission. The next renewal or acquire replaces a dead client, and
              // `connectRedis` backs off if that connect fails.
            }
          },
        };
      } catch {
        onRedisError();
        return { status: 'unavailable' };
      }
    },
  };
};

export const distributedAdmission = createDistributedAdmission();
