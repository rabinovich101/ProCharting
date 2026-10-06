import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';

import { createClient } from 'redis';

import {
  createDistributedAdmission,
  type AdmissionRequest,
  type DistributedAdmissionRedisClient,
} from '../lib/distributed-admission.ts';
import { trustedClientAddress } from '../lib/trusted-client-address.ts';

const request = (): AdmissionRequest => ({
  group: 'test-operation',
  leaseTtlMs: 1_000,
  rates: [{ identity: 'user-123', limit: 2, scope: 'user', windowMs: 1_000 }],
  concurrency: [{ identity: 'user-123', limit: 1, scope: 'user' }],
});

test('the local-development fallback applies concurrency and rate limits atomically', async () => {
  let clock = 0;
  let lease = 0;
  const admission = createDistributedAdmission({
    createLeaseId: () => `lease-${++lease}`,
    getRedisUrl: () => '',
    isKubernetesRuntime: () => false,
    now: () => clock,
  });

  const first = await admission.acquire(request());
  assert.equal(first.status, 'acquired');
  assert.equal((await admission.acquire(request())).status, 'denied');
  if (first.status === 'acquired') await first.release();

  const second = await admission.acquire(request());
  assert.equal(second.status, 'acquired', 'a concurrency refusal must not consume a rate attempt');
  if (second.status === 'acquired') await second.release();
  assert.equal((await admission.acquire(request())).status, 'denied');

  clock = 1_001;
  assert.equal((await admission.acquire(request())).status, 'acquired');
});

test('an expired local lease recovers a concurrency slot after a crashed owner', async () => {
  let clock = 0;
  const admission = createDistributedAdmission({
    createLeaseId: () => `lease-${clock}`,
    getRedisUrl: () => '',
    isKubernetesRuntime: () => false,
    now: () => clock,
  });
  const leaseRequest = request();
  leaseRequest.rates[0]!.limit = 10;

  assert.equal((await admission.acquire(leaseRequest)).status, 'acquired');
  assert.equal((await admission.acquire(leaseRequest)).status, 'denied');
  clock = 1_001;
  assert.equal((await admission.acquire(leaseRequest)).status, 'acquired');
});

test('renewing a local lease keeps its slot past the original expiry', async () => {
  let clock = 0;
  const admission = createDistributedAdmission({
    createLeaseId: () => `lease-${clock}`,
    getRedisUrl: () => '',
    isKubernetesRuntime: () => false,
    now: () => clock,
  });
  const leaseRequest = request();
  leaseRequest.rates[0]!.limit = 10;

  const held = await admission.acquire(leaseRequest);
  assert.equal(held.status, 'acquired');
  clock = 900;
  if (held.status === 'acquired') await held.renew();
  clock = 1_500;
  assert.equal((await admission.acquire(leaseRequest)).status, 'denied', 'renewed to 1,900');
  clock = 1_901;
  const successor = await admission.acquire(leaseRequest);
  assert.equal(successor.status, 'acquired', 'the lease lapses once renewals stop');

  // The lapsed lease was pruned when its successor took the slot. A late renewal from its
  // owner, arriving while the successor still holds the slot, must not take a slot back.
  clock = 1_950;
  if (held.status === 'acquired') await held.renew();
  if (successor.status === 'acquired') await successor.release();
  clock = 1_960;
  assert.equal(
    (await admission.acquire(leaseRequest)).status,
    'acquired',
    'a late renewal must not resurrect a pruned lease',
  );
});

test('Kubernetes fails closed when its shared Redis admission state is absent', async () => {
  const admission = createDistributedAdmission({
    getRedisUrl: () => '',
    isKubernetesRuntime: () => true,
  });
  assert.equal((await admission.acquire(request())).status, 'unavailable');
});

test('Redis admission hashes identities, acquires once, and releases the same lease', async () => {
  const calls: Array<{ arguments: string[]; keys: string[]; script: string }> = [];
  const client: DistributedAdmissionRedisClient = {
    eval: async (script, options) => {
      calls.push({ script, ...options });
      return 1;
    },
  };
  const admission = createDistributedAdmission({
    createLeaseId: () => 'fixed-lease',
    getRedisUrl: () => 'redis://test',
    now: () => 500,
    resolveRedisClient: async () => client,
  });

  const result = await admission.acquire(request());
  assert.equal(result.status, 'acquired');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.keys.length, 2);
  assert.equal(
    calls[0]!.keys.some((key) => key.includes('user-123')),
    false,
  );
  assert.match(calls[0]!.keys[0]!, /^procharting:v1:admission:test-operation:rate:user:/u);
  assert.match(calls[0]!.keys[1]!, /^procharting:v1:admission:test-operation:concurrency:user:/u);
  assert.deepEqual(calls[0]!.arguments.slice(-2), ['1000', 'fixed-lease']);

  if (result.status === 'acquired') {
    await result.release();
    await result.release();
  }
  assert.equal(calls.length, 2, 'release is idempotent');
  assert.deepEqual(calls[1]!.arguments, ['fixed-lease']);
  assert.deepEqual(calls[1]!.keys, [calls[0]!.keys[1]]);
});

test('Redis renewal extends only the concurrency lease it holds, until released', async () => {
  const calls: Array<{ arguments: string[]; keys: string[]; script: string }> = [];
  const client: DistributedAdmissionRedisClient = {
    eval: async (script, options) => {
      calls.push({ script, ...options });
      return 1;
    },
  };
  const admission = createDistributedAdmission({
    createLeaseId: () => 'fixed-lease',
    getRedisUrl: () => 'redis://test',
    resolveRedisClient: async () => client,
  });

  const result = await admission.acquire(request());
  assert.equal(result.status, 'acquired');
  if (result.status !== 'acquired') return;
  await result.renew();
  assert.equal(calls.length, 2);
  assert.match(calls[1]!.script, /ZSCORE/u);
  assert.deepEqual(calls[1]!.arguments, ['fixed-lease', '1000']);
  assert.deepEqual(calls[1]!.keys, [calls[0]!.keys[1]], 'rate windows are never renewed');

  await result.release();
  await result.renew();
  assert.equal(calls.length, 3, 'a released lease is not renewed');

  const rateOnly = await admission.acquire({ ...request(), concurrency: [] });
  assert.equal(rateOnly.status, 'acquired');
  if (rateOnly.status === 'acquired') await rateOnly.renew();
  assert.equal(calls.length, 4, 'a rate-only admission has no lease to renew');
});

test('a failed Redis renewal lets the lease lapse without throwing or tripping the breaker', async () => {
  let evalCalls = 0;
  let failures = 0;
  const admission = createDistributedAdmission({
    getRedisUrl: () => 'redis://test',
    onRedisError: () => {
      failures += 1;
    },
    resolveRedisClient: async () => ({
      eval: async () => {
        evalCalls += 1;
        if (evalCalls === 1) return 1;
        throw new Error('offline');
      },
    }),
  });
  const result = await admission.acquire(request());
  assert.equal(result.status, 'acquired');
  if (result.status === 'acquired') await result.renew();
  assert.equal(evalCalls, 2);
  assert.equal(failures, 0, 'a renewal runs every heartbeat; its failure must not 503 everyone');
});

test('Redis denials and failures have distinct fail-closed outcomes', async () => {
  const denied = createDistributedAdmission({
    getRedisUrl: () => 'redis://test',
    resolveRedisClient: async () => ({ eval: async () => 0 }),
  });
  assert.equal((await denied.acquire(request())).status, 'denied');

  let failures = 0;
  const unavailable = createDistributedAdmission({
    getRedisUrl: () => 'redis://test',
    onRedisError: () => {
      failures += 1;
    },
    resolveRedisClient: async () => ({
      eval: async () => {
        throw new Error('offline');
      },
    }),
  });
  assert.equal((await unavailable.acquire(request())).status, 'unavailable');
  assert.equal(failures, 1);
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
    const admission = createDistributedAdmission({
      getRedisUrl: () => redisUrl,
      isKubernetesRuntime: () => true,
    });
    const startedAt = Date.now();
    assert.equal((await admission.acquire(request())).status, 'unavailable');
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
      `${new URL('../lib/distributed-admission.ts', import.meta.url).href}?test=dropped-handshake`
    )) as typeof import('../lib/distributed-admission.ts');
    let redisErrors = 0;
    const admission = isolated.createDistributedAdmission({
      // The default handler sets the backoff itself, which would hide whether the failed
      // connect set it.
      onRedisError: () => {
        redisErrors += 1;
      },
    });

    assert.equal((await admission.acquire(request())).status, 'unavailable');
    assert.equal((await admission.acquire(request())).status, 'unavailable');
    assert.equal(acceptedConnections, 1, 'the backoff must not reconnect');
    assert.equal(redisErrors, 0, 'a failed connect is not a command error');
  } finally {
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('a renewal whose reconnect fails backs off the renewals that follow it', async () => {
  // Production renews each stream every 20 s, longer than the 5 s backoff, so what this saves
  // is the other streams in the same process renewing within those 5 s.
  // The first connection answers the handshake and the acquire until the test drops it. Every
  // later connection is dropped as soon as it is accepted.
  let acceptedConnections = 0;
  const heldSockets: import('node:net').Socket[] = [];
  const server = createServer((socket) => {
    acceptedConnections += 1;
    if (acceptedConnections > 1) {
      socket.destroy();
      return;
    }
    heldSockets.push(socket);
    socket.on('data', (chunk) => {
      const lines = chunk.toString('latin1').split('\r\n');
      const reply = lines.includes('EVAL') ? ':1\r\n' : '+OK\r\n';
      for (const line of lines) {
        // Every RESP command starts with one array header line. node-redis writes each command
        // in one write, and over loopback each arrives in one read.
        if (line.startsWith('*')) socket.write(reply);
      }
    });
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
    const isolated = (await import(
      `${new URL('../lib/distributed-admission.ts', import.meta.url).href}?test=dropped-renewal`
    )) as typeof import('../lib/distributed-admission.ts');
    // Default options, as in production. A renewal's failure skips `onRedisError`, so only
    // the failed connect itself can set the backoff.
    const admission = isolated.createDistributedAdmission();
    const held = await admission.acquire(request());
    assert.equal(held.status, 'acquired');
    if (held.status !== 'acquired') return;

    for (const socket of heldSockets) socket.destroy();
    // The client notices the closed socket asynchronously. Until it does, a renewal fails on
    // the stale client without reconnecting.
    const reconnectDeadline = Date.now() + 2_000;
    while (acceptedConnections < 2 && Date.now() < reconnectDeadline) {
      await held.renew();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(acceptedConnections, 2, 'a renewal must reconnect once the connection is gone');

    await held.renew();
    await held.renew();
    assert.equal(acceptedConnections, 2, 'the backoff must not reconnect');
  } finally {
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
    for (const socket of heldSockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('stalled Redis acquire and release commands fail closed within their deadline', async () => {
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

  let acquireErrors = 0;
  const stalledAcquire = createDistributedAdmission({
    getRedisUrl: () => 'redis://test',
    onRedisError: () => {
      acquireErrors += 1;
    },
    redisCommandTimeoutMs: 10,
    resolveRedisClient: async () => ({ eval: async () => never }),
  });
  assert.equal((await withinTestDeadline(stalledAcquire.acquire(request()))).status, 'unavailable');
  assert.equal(acquireErrors, 1);

  let evalCalls = 0;
  let releaseErrors = 0;
  const stalledRelease = createDistributedAdmission({
    getRedisUrl: () => 'redis://test',
    onRedisError: () => {
      releaseErrors += 1;
    },
    redisCommandTimeoutMs: 10,
    resolveRedisClient: async () => ({
      eval: async () => {
        evalCalls += 1;
        return evalCalls === 1 ? 1 : never;
      },
    }),
  });
  const acquired = await stalledRelease.acquire(request());
  assert.equal(acquired.status, 'acquired');
  if (acquired.status === 'acquired') {
    await withinTestDeadline(acquired.release());
  }
  assert.equal(releaseErrors, 1);
});

test(
  'the Lua decision is atomic against a real Redis server',
  { skip: !process.env.TEST_REDIS_URL },
  async () => {
    const client = createClient({ url: process.env.TEST_REDIS_URL });
    client.on('error', () => {});
    await client.connect();
    const admission = createDistributedAdmission({
      getRedisUrl: () => process.env.TEST_REDIS_URL!,
      resolveRedisClient: async () => client,
    });
    const integrationRequest = request();
    integrationRequest.group = `integration-${process.pid}`;

    try {
      const competing = await Promise.all([
        admission.acquire(integrationRequest),
        admission.acquire(integrationRequest),
      ]);
      assert.deepEqual(competing.map(({ status }) => status).sort(), ['acquired', 'denied']);
      const acquired = competing.find((result) => result.status === 'acquired');
      if (acquired?.status === 'acquired') await acquired.release();

      const second = await admission.acquire(integrationRequest);
      assert.equal(second.status, 'acquired', 'the concurrency denial did not consume rate');
      if (second.status === 'acquired') await second.release();
      assert.equal((await admission.acquire(integrationRequest)).status, 'denied');
    } finally {
      await client.quit();
    }
  },
);

test(
  'a real Redis keeps a renewed lease and frees an abandoned one within its TTL',
  { skip: !process.env.TEST_REDIS_URL },
  async () => {
    const client = createClient({ url: process.env.TEST_REDIS_URL });
    client.on('error', () => {});
    await client.connect();
    const admission = createDistributedAdmission({
      getRedisUrl: () => process.env.TEST_REDIS_URL!,
      resolveRedisClient: async () => client,
    });
    const leaseRequest = (group: string): AdmissionRequest => ({
      group,
      leaseTtlMs: 300,
      rates: [],
      concurrency: [{ identity: 'user-123', limit: 1, scope: 'user' }],
    });
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    try {
      const renewedGroup = `renewed-${process.pid}`;
      const renewed = await admission.acquire(leaseRequest(renewedGroup));
      assert.equal(renewed.status, 'acquired');
      for (let beat = 0; beat < 4; beat += 1) {
        await pause(150);
        if (renewed.status === 'acquired') await renewed.renew();
      }
      assert.equal(
        (await admission.acquire(leaseRequest(renewedGroup))).status,
        'denied',
        'a lease renewed every half TTL must still hold its slot after twice the TTL',
      );
      if (renewed.status === 'acquired') await renewed.release();

      const abandonedGroup = `abandoned-${process.pid}`;
      const abandoned = await admission.acquire(leaseRequest(abandonedGroup));
      assert.equal(abandoned.status, 'acquired');
      assert.equal((await admission.acquire(leaseRequest(abandonedGroup))).status, 'denied');
      await pause(350);
      const reclaimed = await admission.acquire(leaseRequest(abandonedGroup));
      assert.equal(reclaimed.status, 'acquired', 'an unrenewed lease frees its slot after its TTL');

      // The successor's acquire pruned the abandoned lease. Its owner's late renewal must not
      // put it back, or the slot stays taken after the successor releases.
      if (abandoned.status === 'acquired') await abandoned.renew();
      if (reclaimed.status === 'acquired') await reclaimed.release();
      const next = await admission.acquire(leaseRequest(abandonedGroup));
      assert.equal(next.status, 'acquired', 'a late renewal must not resurrect a pruned lease');
      if (next.status === 'acquired') await next.release();
    } finally {
      await client.quit();
    }
  },
);

test(
  'a real Redis at its noeviction ceiling still admits, and a refused renewal trips nothing',
  { skip: !process.env.TEST_REDIS_URL },
  async () => {
    const client = createClient({ url: process.env.TEST_REDIS_URL });
    client.on('error', () => {});
    await client.connect();
    let failures = 0;
    const admission = createDistributedAdmission({
      getRedisUrl: () => process.env.TEST_REDIS_URL!,
      onRedisError: () => {
        failures += 1;
      },
      resolveRedisClient: async () => client,
    });
    const leaseRequest: AdmissionRequest = {
      group: `oom-${process.pid}`,
      leaseTtlMs: 60_000,
      rates: [{ identity: 'user-123', limit: 10, scope: 'user', windowMs: 60_000 }],
      concurrency: [{ identity: 'user-123', limit: 2, scope: 'user' }],
    };
    const held = await admission.acquire(leaseRequest);
    assert.equal(held.status, 'acquired');
    const original = await client.configGet(['maxmemory', 'maxmemory-policy']);

    try {
      // Below current usage: every write that can grow memory is refused, as when the cache
      // has filled the instance.
      await client.configSet({ maxmemory: '1', 'maxmemory-policy': 'noeviction' });
      await assert.rejects(() => client.set(`oom-probe-${process.pid}`, 'x'), /OOM/u);

      // Acquire's first write (ZREMRANGEBYSCORE) is not deny-oom, so the script may finish.
      // A change to its first write would make every admission 503 once the cache is full.
      const second = await admission.acquire(leaseRequest);
      assert.equal(second.status, 'acquired', 'admission must still work at the ceiling');

      // Renewal's ZADD is refused; the lease lapses quietly and the breaker stays closed.
      const [leaseKey] = await client.keys(
        `procharting:v1:admission:${leaseRequest.group}:concurrency:*`,
      );
      assert.ok(leaseKey);
      const expiryBefore = await client.zRangeWithScores(leaseKey, 0, -1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (held.status === 'acquired') await held.renew();
      assert.deepEqual(
        await client.zRangeWithScores(leaseKey, 0, -1),
        expiryBefore,
        'the renewal was refused at the ceiling, so no expiry moved',
      );
      assert.equal(failures, 0, 'a refused renewal must not mark Redis unavailable');

      if (second.status === 'acquired') await second.release();
      if (held.status === 'acquired') await held.release();
      assert.equal(failures, 0, 'release still works at the ceiling');
    } finally {
      await client.configSet(original);
      await client.quit();
    }
  },
);

test('admission rejects duplicate dimensions and bounds local fallback cardinality', async () => {
  const admission = createDistributedAdmission({
    getRedisUrl: () => '',
    isKubernetesRuntime: () => false,
    maxMemoryKeys: 1,
  });
  assert.equal((await admission.acquire(request())).status, 'unavailable');

  const duplicate = request();
  duplicate.rates.push({ ...duplicate.rates[0]! });
  await assert.rejects(() => admission.acquire(duplicate), /keys must be unique/u);
});

test('trusted client identity accepts only one validated proxy-owned address header', () => {
  assert.equal(
    trustedClientAddress(new Headers({ 'x-real-ip': ' 2001:DB8::1 ' }), 'x-real-ip'),
    '2001:db8::1',
  );
  assert.equal(
    trustedClientAddress(new Headers({ 'x-real-ip': '203.0.113.4' }), 'x-real-ip'),
    '203.0.113.4',
  );
  assert.equal(
    trustedClientAddress(
      new Headers({
        'cf-connecting-ip': '203.0.113.5',
        'x-forwarded-for': '203.0.113.6, 10.0.0.1',
      }),
      'x-real-ip',
    ),
    'unknown',
  );
  assert.equal(
    trustedClientAddress(new Headers({ 'x-real-ip': '203.0.113.4, 10.0.0.1' }), 'x-real-ip'),
    'unknown',
  );
  assert.equal(
    trustedClientAddress(new Headers({ 'x-real-ip': '203.0.113.4' }), 'bad header'),
    'unknown',
  );
});

test('the deployment selects one trusted address header for every protected boundary', () => {
  const originalHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
  const headers = new Headers({
    'cf-connecting-ip': '198.51.100.8',
    'x-forwarded-for': '192.0.2.9, 10.0.0.1',
    'x-real-ip': '203.0.113.10',
  });

  try {
    delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    assert.equal(trustedClientAddress(headers), 'unknown');

    process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'cf-connecting-ip';
    assert.equal(trustedClientAddress(headers), '198.51.100.8');

    process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-real-ip';
    assert.equal(trustedClientAddress(headers), '203.0.113.10');

    process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-forwarded-for';
    assert.equal(trustedClientAddress(headers), 'unknown');
  } finally {
    if (originalHeader === undefined) delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
    else process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = originalHeader;
  }
});
