import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import test from 'node:test';

import { createRedisJsonCache, type RedisJsonClient } from '../lib/redis-cache.ts';

const redisCacheModuleUrl = new URL('../lib/redis-cache.ts', import.meta.url);

/** A separate module instance, so each test starts with no shared client and no backoff. */
const importIsolatedRedisCache = async (label: string) =>
  (await import(
    `${redisCacheModuleUrl.href}?test=${label}`
  )) as typeof import('../lib/redis-cache.ts');

const withinTestDeadline = async <Value,>(
  operation: Promise<Value>,
  timeoutMs: number,
): Promise<Value> => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error('operation exceeded its test deadline')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};

/**
 * A TCP peer standing in for Redis. `silent` accepts and never answers, like a paused
 * container. `answer` replies `+OK` to every command until the first GET or SET, then goes
 * silent. `drop` closes each connection as soon as it is accepted.
 */
const startFakeRedisPeer = async (behavior: 'answer' | 'drop' | 'silent') => {
  const sockets = new Set<Socket>();
  let acceptedConnections = 0;
  let receivedCacheCommand = false;
  const server = createServer((socket) => {
    acceptedConnections += 1;
    if (behavior === 'drop') {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    let stalled = behavior === 'silent';
    socket.on('data', (chunk) => {
      if (stalled) return;
      const lines = chunk.toString('latin1').split('\r\n');
      if (lines.includes('GET') || lines.includes('SET')) {
        receivedCacheCommand = true;
        stalled = true;
        return;
      }
      for (const line of lines) {
        // Every RESP command starts with one array header line.
        if (line.startsWith('*')) socket.write('+OK\r\n');
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  return {
    acceptedConnections: () => acceptedConnections,
    openSockets: () => sockets.size,
    receivedCacheCommand: () => receivedCacheCommand,
    url: `redis://127.0.0.1:${address.port}`,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

const withRedisUrl = async (url: string, run: () => Promise<void>) => {
  const originalRedisUrl = process.env.REDIS_URL;
  process.env.REDIS_URL = url;
  try {
    await run();
  } finally {
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
  }
};

const elapsedMs = async <Value,>(operation: () => Promise<Value>) => {
  const startedAt = performance.now();
  const value = await withinTestDeadline(operation(), 3_000);
  return { elapsed: performance.now() - startedAt, value };
};

test('values round-trip as prefixed JSON and every failure is a miss', async () => {
  const values = new Map<string, string>();
  const writes: Array<{ key: string; ttl: number; value: string }> = [];

  const client: RedisJsonClient = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value, options) => {
      values.set(key, value);
      writes.push({ key, ttl: options.expiration.value, value });
    },
  };

  const cache = createRedisJsonCache(async () => client);

  await cache.set('ticker:BTCUSDT', { price: 64_100 }, 1_500.1);
  assert.deepEqual(writes, [
    {
      key: 'procharting:v1:ticker:BTCUSDT',
      ttl: 1_501,
      value: '{"price":64100}',
    },
  ]);
  assert.deepEqual(await cache.get<{ price: number }>('ticker:BTCUSDT'), { price: 64_100 });

  values.set('procharting:v1:invalid', '{');
  assert.equal(await cache.get('invalid'), null);

  const unavailableCache = createRedisJsonCache(async () => null);
  await unavailableCache.set('unused', { value: true }, 1_000);
  assert.equal(await unavailableCache.get('unused'), null);

  const failingCache = createRedisJsonCache(async () => {
    throw new Error('Redis is unavailable');
  });
  assert.equal(await failingCache.get('ticker:BTCUSDT'), null);
});

test('a GET or SET that outlives its deadline is a miss and reports the timeout', async () => {
  const never = new Promise<never>(() => {});
  let timeouts = 0;
  const cache = createRedisJsonCache(async () => ({ get: () => never, set: () => never }), {
    commandTimeoutMs: 10,
    onCommandTimeout: () => {
      timeouts += 1;
    },
  });

  assert.equal(await withinTestDeadline(cache.get('ticker:BTCUSDT'), 250), null);
  await withinTestDeadline(cache.set('ticker:BTCUSDT', { price: 64_100 }, 1_000), 250);
  assert.equal(timeouts, 2);
});

test('a corrupt value or a caller abort is a miss without reporting a timeout', async () => {
  let timeouts = 0;
  const onCommandTimeout = () => {
    timeouts += 1;
  };

  const corrupt = createRedisJsonCache(
    async () => ({ get: async () => '{', set: async () => 'OK' }),
    { onCommandTimeout },
  );
  assert.equal(await corrupt.get('invalid'), null);

  const waitForAbort = (signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  const abortable: RedisJsonClient = {
    get: async () => null,
    set: async () => 'OK',
    withAbortSignal: (signal) => ({
      get: () => waitForAbort(signal),
      set: () => waitForAbort(signal),
    }),
  };
  const aborted = createRedisJsonCache(async () => abortable, { onCommandTimeout });
  assert.equal(
    await withinTestDeadline(aborted.get('ticker:BTCUSDT', AbortSignal.timeout(5)), 250),
    null,
  );
  await withinTestDeadline(
    aborted.set('ticker:BTCUSDT', { price: 64_100 }, 1_000, AbortSignal.timeout(5)),
    250,
  );
  assert.equal(timeouts, 0);
});

test('a peer that never answers the handshake costs one deadline, then the cache backs off', async () => {
  const peer = await startFakeRedisPeer('silent');
  try {
    await withRedisUrl(peer.url, async () => {
      const { redisJsonCache } = await importIsolatedRedisCache('stalled-handshake');

      const first = await elapsedMs(() => redisJsonCache.get('ticker:BTCUSDT'));
      assert.equal(first.value, null);
      assert.ok(first.elapsed < 2_000, `the stalled handshake took ${first.elapsed} ms`);
      assert.equal(
        peer.receivedCacheCommand(),
        false,
        'no command may be sent before the handshake',
      );

      const second = await elapsedMs(() => redisJsonCache.get('ticker:BTCUSDT'));
      const write = await elapsedMs(() =>
        redisJsonCache.set('ticker:BTCUSDT', { price: 1 }, 1_000),
      );
      assert.equal(second.value, null);
      assert.ok(second.elapsed < 100, `the backed-off read took ${second.elapsed} ms`);
      assert.ok(write.elapsed < 100, `the backed-off write took ${write.elapsed} ms`);
      assert.equal(peer.acceptedConnections(), 1, 'the backoff must not reconnect');
    });
  } finally {
    await peer.close();
  }
});

test('a peer that stops answering after the handshake costs one deadline, then the cache drops it and backs off', async () => {
  const peer = await startFakeRedisPeer('answer');
  try {
    await withRedisUrl(peer.url, async () => {
      const { redisJsonCache } = await importIsolatedRedisCache('stalled-command');

      const first = await elapsedMs(() => redisJsonCache.get('ticker:BTCUSDT'));
      assert.equal(first.value, null);
      assert.ok(first.elapsed < 2_000, `the stalled GET took ${first.elapsed} ms`);
      assert.equal(
        peer.receivedCacheCommand(),
        true,
        'the handshake must complete and the GET stall',
      );

      const second = await elapsedMs(() => redisJsonCache.get('ticker:BTCUSDT'));
      const write = await elapsedMs(() =>
        redisJsonCache.set('ticker:BTCUSDT', { price: 1 }, 1_000),
      );
      assert.equal(second.value, null);
      assert.ok(second.elapsed < 100, `the backed-off read took ${second.elapsed} ms`);
      assert.ok(write.elapsed < 100, `the backed-off write took ${write.elapsed} ms`);
      assert.equal(peer.acceptedConnections(), 1, 'the backoff must not reconnect');

      const closeDeadline = Date.now() + 1_000;
      while (peer.openSockets() > 0 && Date.now() < closeDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(peer.openSockets(), 0, 'the stalled client must be destroyed');
    });
  } finally {
    await peer.close();
  }
});

test('a peer that drops the connection during the handshake backs off instead of reconnecting per call', async () => {
  const peer = await startFakeRedisPeer('drop');
  try {
    await withRedisUrl(peer.url, async () => {
      const { redisJsonCache } = await importIsolatedRedisCache('dropped-handshake');

      assert.equal(await withinTestDeadline(redisJsonCache.get('ticker:BTCUSDT'), 3_000), null);
      assert.equal(await withinTestDeadline(redisJsonCache.get('ticker:BTCUSDT'), 3_000), null);
      await withinTestDeadline(redisJsonCache.set('ticker:BTCUSDT', { price: 1 }, 1_000), 3_000);
      assert.equal(peer.acceptedConnections(), 1, 'the backoff must not reconnect');
    });
  } finally {
    await peer.close();
  }
});
