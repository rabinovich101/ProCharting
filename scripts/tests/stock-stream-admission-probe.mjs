import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

// Run with tsx and app/procharts/tsconfig.json. This exercises the installed
// Next Node adapters, the real route, and the real limiter without external I/O.
const require = createRequire(new URL('../../app/procharts/package.json', import.meta.url));
const { NodeNextRequest, NodeNextResponse } = require('next/dist/server/base-http/node.js');
const {
  NextRequestAdapter,
  signalFromNodeResponse,
} = require('next/dist/server/web/spec-extension/adapters/next-request.js');
const { sendResponse } = require('next/dist/server/send-response.js');
const envKeys = [
  'MARKET_DATA_URL',
  'REDIS_URL',
  'KUBERNETES_SERVICE_HOST',
  'BACKTESTER_TRUSTED_CLIENT_IP_HEADER',
];
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
process.env.MARKET_DATA_URL = 'https://stock-admission-probe.example.test';
delete process.env.REDIS_URL;
delete process.env.KUBERNETES_SERVICE_HOST;
process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER = 'x-benchmark-client';

let backendCalls = 0;
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string' ? input : (input.url ?? String(input)));
  assert.equal(url.hostname, 'stock-admission-probe.example.test', 'external fetch prohibited');
  backendCalls += 1;
  const time = Date.parse('2026-09-11T13:30:00Z');
  return new Response(
    JSON.stringify([
      [time - 60_000, 555, 560, 550, 558, 2000],
      [time, 558, 562, 557, 559, 3000],
    ]),
    { headers: { 'x-market-data-refresh': 'fresh' } },
  );
};

const records = new Map();
const handlerErrors = [];
const connections = new Set();
let server;
let distributedAdmission;
let originalAcquire;

const waitUntil = async (predicate, label) => {
  const deadline = performance.now() + 3000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, `timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

try {
  const { GET } = await import('../../app/procharts/app/api/stocks/stream/route.ts');
  const admissionModule = await import('../../app/procharts/lib/distributed-admission.ts');
  distributedAdmission = admissionModule.distributedAdmission;
  originalAcquire = distributedAdmission.acquire;
  const limiter = admissionModule.createDistributedAdmission({ getRedisUrl: () => '' });
  distributedAdmission.acquire = async (request) => {
    const identity = request.rates[0].identity;
    const record = records.get(identity) ?? {
      attempts: 0,
      acquired: 0,
      released: 0,
      active: 0,
      maxActive: 0,
      denials: [],
      releaseLatenciesMs: [],
    };
    records.set(identity, record);
    record.attempts += 1;
    const result = await limiter.acquire(request);
    if (result.status !== 'acquired') {
      record.denials.push({
        status: result.status,
        active: record.active,
        acquired: record.acquired,
      });
      return result;
    }
    record.acquired += 1;
    record.active += 1;
    record.maxActive = Math.max(record.maxActive, record.active);
    let released = false;
    return {
      ...result,
      release: async () => {
        assert.equal(released, false, 'route released one lease twice');
        released = true;
        await result.release();
        record.active -= 1;
        record.released += 1;
        if (record.disconnectAt !== undefined) {
          record.releaseLatenciesMs.push(performance.now() - record.disconnectAt);
        }
      },
    };
  };

  server = http.createServer(async (req, res) => {
    try {
      const nextReq = new NodeNextRequest(req);
      const nextRes = new NodeNextResponse(res);
      const request = NextRequestAdapter.fromNodeNextRequest(nextReq, signalFromNodeResponse(res));
      await sendResponse(nextReq, nextRes, await GET(request));
    } catch (error) {
      handlerErrors.push(String(error));
      res.destroy();
    }
  });
  server.on('connection', (socket) => {
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const open = (identity, timeframe = '1m') =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('HTTP headers timed out')), 3000);
      const request = http.get(
        {
          host: '127.0.0.1',
          port,
          path: `/api/stocks/stream?series=UI%7C${timeframe}`,
          headers: { 'x-benchmark-client': identity },
          agent: false,
        },
        (response) => {
          clearTimeout(timer);
          response.on('error', () => {});
          response.resume();
          resolve({
            status: response.statusCode,
            close: () => {
              records.get(identity).disconnectAt = performance.now();
              response.destroy();
              request.destroy();
            },
          });
        },
      );
      request.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

  const startedAt = performance.now();
  const concurrencyIdentity = '198.51.100.10';
  const held = [];
  for (let index = 0; index < 6; index += 1) {
    const stream = await open(concurrencyIdentity);
    assert.equal(stream.status, 200);
    held.push(stream);
  }
  const seventh = await open(concurrencyIdentity);
  assert.equal(seventh.status, 429);
  seventh.close();
  held.forEach((stream) => stream.close());
  await waitUntil(() => records.get(concurrencyIdentity).active === 0, 'six socket cancellations');
  const recovered = await open(concurrencyIdentity);
  assert.equal(recovered.status, 200);
  recovered.close();
  await waitUntil(
    () => records.get(concurrencyIdentity).active === 0,
    'recovered socket cancellation',
  );

  const rateIdentity = '198.51.100.11';
  const rateStatuses = [];
  for (let index = 0; index < 65; index += 1) {
    const stream = await open(rateIdentity);
    rateStatuses.push(stream.status);
    stream.close();
    await waitUntil(
      () => records.get(rateIdentity).active === 0,
      `sequential cancellation ${index}`,
    );
  }
  assert.deepEqual(rateStatuses, [...Array(60).fill(200), ...Array(5).fill(429)]);
  assert.equal(records.get(rateIdentity).maxActive, 1);

  const replacementIdentity = '198.51.100.12';
  const replacementStatuses = [];
  let previous = await open(replacementIdentity);
  replacementStatuses.push(previous.status);
  for (let index = 0; index < 31; index += 1) {
    previous.close();
    previous = await open(replacementIdentity, index % 2 === 0 ? '5m' : '1m');
    replacementStatuses.push(previous.status);
  }
  previous.close();
  await waitUntil(
    () => records.get(replacementIdentity).active === 0,
    'rapid replacement cancellation',
  );
  assert.deepEqual(replacementStatuses, Array(32).fill(200));
  assert.deepEqual(handlerErrors, []);
  assert.ok(
    performance.now() - startedAt < 60000,
    'rate-limit case exceeded its one-minute window',
  );

  const summary = (identity) => {
    const { disconnectAt, releaseLatenciesMs, ...record } = records.get(identity);
    return {
      ...record,
      maxObservedReleaseLatencyMs: Math.max(...releaseLatenciesMs),
    };
  };
  console.log(
    JSON.stringify(
      {
        nextVersion: require('next/package.json').version,
        elapsedMs: performance.now() - startedAt,
        port,
        backendCalls,
        concurrency: summary(concurrencyIdentity),
        sequentialReopens: summary(rateIdentity),
        rapidReplacements: summary(replacementIdentity),
        limitation:
          'Local real Next adapters and route; excludes Caddy and full Next application bootstrap. Production 429 cause remains unclassified.',
      },
      null,
      2,
    ),
  );
} finally {
  for (const socket of connections) socket.destroy();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (distributedAdmission && originalAcquire) distributedAdmission.acquire = originalAcquire;
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
