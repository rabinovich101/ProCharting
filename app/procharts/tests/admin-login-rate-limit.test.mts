import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createServer } from 'node:net';
import test from 'node:test';

import {
  adminLoginRateLimiter,
  createAdminLoginAttemptKey,
  createAdminLoginRateLimiter,
  type AdminLoginRateLimitRedisClient,
} from '../lib/admin-login-rate-limit.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { shortCircuit: true, url: 'data:text/javascript,export {};' };
    }
    if (specifier === 'next/server') {
      return nextResolve('next/server.js', context);
    }
    if (
      /^\.{1,2}\//u.test(specifier) &&
      !/\.[a-z]+$/iu.test(specifier) &&
      /\.tsx?$/u.test(context.parentURL ?? '')
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const memoryLimiter = (maxMemoryEntries = 1_000) =>
  createAdminLoginRateLimiter({
    getRedisUrl: () => '',
    isKubernetesRuntime: () => false,
    maxMemoryEntries,
  });

test('attempt keys use the deployment-selected header and never expose raw identity data', () => {
  const originalHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-real-ip';
  const untrustedHeaders = new Headers({
    'cf-connecting-ip': '198.51.100.8',
    'x-forwarded-for': '198.51.100.9, 10.0.0.1',
  });
  const differentUntrustedHeaders = new Headers({
    'cf-connecting-ip': '192.0.2.8',
    'x-forwarded-for': '192.0.2.9',
  });
  const trustedHeaders = new Headers({
    'cf-connecting-ip': '198.51.100.8',
    'x-forwarded-for': '198.51.100.9',
    'x-real-ip': '203.0.113.10',
  });

  try {
    const unknownAddressKey = createAdminLoginAttemptKey(untrustedHeaders);
    assert.equal(
      unknownAddressKey,
      createAdminLoginAttemptKey(differentUntrustedHeaders),
      'spoofable forwarding headers must not affect the limiter key',
    );
    assert.notEqual(
      unknownAddressKey,
      createAdminLoginAttemptKey(trustedHeaders),
      "ingress-nginx's sanitized client address must partition attempts",
    );
    assert.equal(
      unknownAddressKey,
      createAdminLoginAttemptKey(new Headers({ 'x-real-ip': 'not-an-ip' })),
      'invalid direct x-real-ip values must fall back to the shared unknown bucket',
    );
    assert.match(unknownAddressKey, /^procharting:v1:admin-login:[a-f0-9]{64}$/u);
    assert.equal(unknownAddressKey.includes('203.0.113.10'), false);

    process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'cf-connecting-ip';
    assert.notEqual(
      unknownAddressKey,
      createAdminLoginAttemptKey(trustedHeaders),
      'the supported VM must retain its Cloudflare-owned client bucket',
    );
  } finally {
    if (originalHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalHeader;
  }
});

test('attempt keys have fixed cardinality per client regardless of attacker-controlled usernames', () => {
  const originalHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-real-ip';
  const headers = new Headers({ 'x-real-ip': '203.0.113.10' });
  try {
    const key = createAdminLoginAttemptKey(headers);
    const inventedUsernames = ['admin', 'wrong', 'a'.repeat(20_000)];

    assert.ok(inventedUsernames.every(() => createAdminLoginAttemptKey(headers) === key));
  } finally {
    if (originalHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalHeader;
  }
});

test('memory fallback enforces and clears the lockout window', async () => {
  const limiter = memoryLimiter();
  const key = 'memory-test-key';
  const now = Date.UTC(2026, 7, 26);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    assert.equal(await limiter.check(key, now), 'allowed');
    assert.equal(await limiter.recordFailure(key, now), 'ok');
  }
  assert.equal(await limiter.check(key, now), 'allowed');
  assert.equal(await limiter.recordFailure(key, now), 'ok');
  assert.equal(await limiter.check(key, now), 'locked');
  assert.equal(await limiter.check(key, now + 16 * 60 * 1000), 'allowed');

  assert.equal(await limiter.recordFailure(key, now + 16 * 60 * 1000), 'ok');
  assert.equal(await limiter.clear(key), 'ok');
  assert.equal(await limiter.check(key, now + 16 * 60 * 1000), 'allowed');
});

test('memory fallback evicts old attacker-controlled keys at its configured bound', async () => {
  const limiter = memoryLimiter(2);
  const now = Date.UTC(2026, 7, 26);

  await limiter.recordFailure('oldest', now);
  await limiter.recordFailure('second', now);
  await limiter.recordFailure('third', now);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    await limiter.recordFailure('oldest', now);
  }
  assert.equal(
    await limiter.check('oldest', now),
    'allowed',
    'the evicted first attempt must not survive outside the bounded map',
  );
  await limiter.recordFailure('oldest', now);
  assert.equal(await limiter.check('oldest', now), 'locked');
});

test('Kubernetes fails closed instead of silently using replica-local memory without Redis', async () => {
  const limiter = createAdminLoginRateLimiter({
    getRedisUrl: () => '',
    isKubernetesRuntime: () => true,
  });

  assert.equal(await limiter.check('key'), 'unavailable');
  assert.equal(await limiter.recordFailure('key'), 'unavailable');
  assert.equal(await limiter.clear('key'), 'unavailable');
});

test('configured Redis failures fail closed for reads, increments, and successful-login clears', async () => {
  const missingClientLimiter = createAdminLoginRateLimiter({
    getRedisUrl: () => 'redis://configured',
    resolveRedisClient: async () => null,
  });
  assert.equal(await missingClientLimiter.check('key'), 'unavailable');
  assert.equal(await missingClientLimiter.recordFailure('key'), 'unavailable');
  assert.equal(await missingClientLimiter.clear('key'), 'unavailable');

  const failingClient: AdminLoginRateLimitRedisClient = {
    async del() {
      throw new Error('redis unavailable');
    },
    async eval() {
      throw new Error('redis unavailable');
    },
    async get() {
      throw new Error('redis unavailable');
    },
  };
  let handledErrors = 0;
  const failingCommandLimiter = createAdminLoginRateLimiter({
    getRedisUrl: () => 'redis://configured',
    onRedisError: () => {
      handledErrors += 1;
    },
    resolveRedisClient: async () => failingClient,
  });
  assert.equal(await failingCommandLimiter.check('key'), 'unavailable');
  assert.equal(await failingCommandLimiter.recordFailure('key'), 'unavailable');
  assert.equal(await failingCommandLimiter.clear('key'), 'unavailable');
  assert.equal(handledErrors, 3);
});

test('the default Redis client bounds a peer that stalls during its handshake', async () => {
  const sockets = new Set<import('node:net').Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    // Deliberately accept TCP without answering the Redis handshake.
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const redisUrl = `redis://127.0.0.1:${address.port}`;
  const originalRedisUrl = process.env.REDIS_URL;

  try {
    process.env.REDIS_URL = redisUrl;
    const limiter = createAdminLoginRateLimiter({ isKubernetesRuntime: () => true });
    const startedAt = Date.now();
    assert.equal(await limiter.check('key'), 'unavailable');
    assert.ok(Date.now() - startedAt < 3_000, 'the stalled handshake must fail closed promptly');
  } finally {
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('a peer that drops the connection during the handshake backs off instead of reconnecting per call', async () => {
  let acceptedConnections = 0;
  const server = createServer((socket) => {
    acceptedConnections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const originalRedisUrl = process.env.REDIS_URL;

  try {
    process.env.REDIS_URL = `redis://127.0.0.1:${address.port}`;
    // A separate module instance: the stalled-handshake test leaves the shared one backing off.
    const isolated = (await import(
      `${new URL('../lib/admin-login-rate-limit.ts', import.meta.url).href}?test=dropped-handshake`
    )) as typeof import('../lib/admin-login-rate-limit.ts');
    let redisErrors = 0;
    const limiter = isolated.createAdminLoginRateLimiter({
      // The default handler sets the backoff itself, which would hide whether the failed
      // connect set it.
      onRedisError: () => {
        redisErrors += 1;
      },
    });

    assert.equal(await limiter.check('key'), 'unavailable');
    assert.equal(await limiter.check('key'), 'unavailable');
    assert.equal(acceptedConnections, 1, 'the backoff must not reconnect');
    assert.equal(redisErrors, 0, 'a failed connect is not a command error');
  } finally {
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('stalled Redis commands fail closed within their deadline', async () => {
  const never = new Promise<never>(() => {});
  const withinTestDeadline = async <Value,>(operation: Promise<Value>): Promise<Value> => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error('operation exceeded its test deadline')),
            250,
          );
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  };
  const stalledClient: AdminLoginRateLimitRedisClient = {
    async del() {
      return never;
    },
    async eval() {
      return never;
    },
    async get() {
      return never;
    },
  };
  let handledErrors = 0;
  const limiter = createAdminLoginRateLimiter({
    getRedisUrl: () => 'redis://configured',
    onRedisError: () => {
      handledErrors += 1;
    },
    redisCommandTimeoutMs: 10,
    resolveRedisClient: async () => stalledClient,
  });

  assert.equal(await withinTestDeadline(limiter.check('key')), 'unavailable');
  assert.equal(await withinTestDeadline(limiter.recordFailure('key')), 'unavailable');
  assert.equal(await withinTestDeadline(limiter.clear('key')), 'unavailable');
  assert.equal(handledErrors, 3);
});

test('Redis failure increments are atomic, shared across limiter instances, and cleared on success', async () => {
  const counts = new Map<string, number>();
  const evalScripts: string[] = [];
  const redisClient: AdminLoginRateLimitRedisClient = {
    async del(key) {
      return counts.delete(key) ? 1 : 0;
    },
    async eval(script, options) {
      evalScripts.push(script);
      assert.deepEqual(options.arguments, ['600000', '900000', '5']);
      assert.equal(options.keys.length, 1);
      const key = options.keys[0];
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count;
    },
    async get(key) {
      const count = counts.get(key);
      return count === undefined ? null : String(count);
    },
  };
  const options = {
    getRedisUrl: () => 'redis://configured',
    resolveRedisClient: async () => redisClient,
  };
  const firstReplica = createAdminLoginRateLimiter(options);
  const secondReplica = createAdminLoginRateLimiter(options);
  const key = 'shared-key';

  assert.equal(await secondReplica.check(key), 'allowed');
  assert.deepEqual(
    await Promise.all(Array.from({ length: 5 }, () => firstReplica.recordFailure(key))),
    ['ok', 'ok', 'ok', 'ok', 'ok'],
  );
  assert.equal(await secondReplica.check(key), 'locked');
  assert.equal(evalScripts.length, 5);
  assert.ok(evalScripts.every((script) => script.includes('redis.call("INCR"')));
  assert.ok(evalScripts.every((script) => script.includes('redis.call("PEXPIRE"')));

  assert.equal(await secondReplica.clear(key), 'ok');
  assert.equal(await firstReplica.check(key), 'allowed');
});

test('malformed shared Redis state fails closed', async () => {
  const redisClient: AdminLoginRateLimitRedisClient = {
    async del() {
      return 0;
    },
    async eval() {
      return 'not-a-count';
    },
    async get() {
      return 'not-a-count';
    },
  };
  const limiter = createAdminLoginRateLimiter({
    getRedisUrl: () => 'redis://configured',
    resolveRedisClient: async () => redisClient,
  });

  assert.equal(await limiter.check('key'), 'unavailable');
  assert.equal(await limiter.recordFailure('key'), 'unavailable');
});

test('the login route never issues a session when a shared limiter operation is unavailable', async () => {
  const previousEnv = new Map(
    [
      'PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY',
      'PROCHARTS_ADMIN_PASSWORD',
      'PROCHARTS_ADMIN_USERNAME',
    ].map((key) => [key, process.env[key]]),
  );
  const originalCheck = adminLoginRateLimiter.check;
  const originalClear = adminLoginRateLimiter.clear;
  const originalRecordFailure = adminLoginRateLimiter.recordFailure;

  try {
    process.env.PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY = '1';
    process.env.PROCHARTS_ADMIN_PASSWORD = 'test-password';
    process.env.PROCHARTS_ADMIN_USERNAME = 'test-admin';
    const { POST } = await import('../app/admin/login/route.ts');

    const loginRequest = (password: string) =>
      new Request('https://procharts.example/admin/login', {
        body: new URLSearchParams({
          next: '/admin/users',
          password,
          username: 'test-admin',
        }),
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-real-ip': '203.0.113.10',
        },
        method: 'POST',
      });
    const expectRateLimitedWithoutSession = async (password: string) => {
      const response = await POST(loginRequest(password) as never);
      assert.equal(response.status, 303);
      assert.equal(
        new URL(response.headers.get('location') ?? '').searchParams.get('error'),
        'rate',
      );
      assert.equal(response.headers.has('set-cookie'), false);
    };

    adminLoginRateLimiter.check = async () => 'unavailable';
    await expectRateLimitedWithoutSession('test-password');

    adminLoginRateLimiter.check = async () => 'allowed';
    adminLoginRateLimiter.recordFailure = async () => 'unavailable';
    await expectRateLimitedWithoutSession('wrong-password');

    adminLoginRateLimiter.recordFailure = originalRecordFailure;
    adminLoginRateLimiter.clear = async () => 'unavailable';
    await expectRateLimitedWithoutSession('test-password');
  } finally {
    adminLoginRateLimiter.check = originalCheck;
    adminLoginRateLimiter.clear = originalClear;
    adminLoginRateLimiter.recordFailure = originalRecordFailure;
    for (const [key, value] of previousEnv) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});
