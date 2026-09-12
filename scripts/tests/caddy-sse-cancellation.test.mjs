import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Use the same Caddy release as production; this test only opens loopback ports.
const binary = process.argv[2] ?? process.env.PROCHARTS_CADDY_BIN ?? 'caddy';
const output = process.argv[3];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const template = await readFile(path.join(root, 'infra/proxy/Caddyfile.tmpl'), 'utf8');
const directory = await mkdtemp(path.join(os.tmpdir(), 'procharts-caddy-sse-test-'));
const deadlineMs = 800;

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForProxy(port, process) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (process.exitCode !== null) throw new Error(`Caddy exited with ${process.exitCode}`);
    const ready = await new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => resolve(false));
    });
    if (ready) return;
    await delay(25);
  }
  throw new Error('Caddy did not start within 2.5 seconds');
}

async function observeDisconnect(name, negativeFlush, headerDelayMs = 0) {
  let backendClosedAt;
  let resolveBackendClosed;
  const backendClosed = new Promise((resolve) => {
    resolveBackendClosed = resolve;
  });
  let resolveBackendReceived;
  const backendReceived = new Promise((resolve) => {
    resolveBackendReceived = resolve;
  });
  const responses = new Set();
  const backend = http.createServer((_request, response) => {
    resolveBackendReceived();
    responses.add(response);
    let headerTimer;
    response.once('close', () => {
      clearTimeout(headerTimer);
      responses.delete(response);
      backendClosedAt = performance.now();
      resolveBackendClosed();
    });
    const sendHeaders = () => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      response.write('data: {"ready":true}\n\n');
    };
    if (headerDelayMs) headerTimer = setTimeout(sendHeaders, headerDelayMs);
    else sendHeaders();
    // A quiet feed makes cancellation independent of a later heartbeat/write.
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  const backendPort = backend.address().port;
  const proxyPort = await freePort();
  let config = template
    .replace('admin 127.0.0.1:2019', 'admin off')
    .replace('http://:3000', `http://:${proxyPort}`)
    .replaceAll('__ACTIVE_PORT__', String(backendPort))
    .replace('/var/log/caddy/procharts.log', path.join(directory, `${name}.log`))
    .replace(/^\s*flush_interval\s+-[^\n]*\n/gm, '\n');
  if (negativeFlush) {
    config = config.replace(
      `reverse_proxy 127.0.0.1:${backendPort} {`,
      `reverse_proxy 127.0.0.1:${backendPort} {\n\t\tflush_interval -1`,
    );
  }
  const configPath = path.join(directory, `${name}.Caddyfile`);
  await writeFile(configPath, config);
  const caddy = spawn(binary, ['run', '--config', configPath, '--adapter', 'caddyfile'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  caddy.stdout.on('data', (chunk) => {
    logs += chunk;
  });
  caddy.stderr.on('data', (chunk) => {
    logs += chunk;
  });
  let request;
  try {
    await waitForProxy(proxyPort, caddy);
    let cancelledAt;
    await new Promise((resolve, reject) => {
      request = http.get(
        { hostname: '127.0.0.1', port: proxyPort, path: '/stream' },
        (response) => {
          assert.equal(response.statusCode, 200);
          response.once('data', () => {
            cancelledAt = performance.now();
            response.destroy();
            request.destroy();
            resolve();
          });
        },
      );
      request.once('error', (error) => {
        if (cancelledAt === undefined) reject(error);
      });
      if (headerDelayMs) {
        void backendReceived.then(async () => {
          await delay(50);
          cancelledAt = performance.now();
          request.destroy();
          resolve();
        });
      }
      request.setTimeout(2000, () => request.destroy(new Error('No initial SSE event')));
    });
    const cancelled = await Promise.race([
      backendClosed.then(() => true),
      delay(deadlineMs).then(() => false),
    ]);
    return {
      name,
      negativeFlush,
      headerDelayMs,
      backendCancelledWithinDeadline: cancelled,
      deadlineMs,
      cancelDelayMs: cancelled ? Math.round((backendClosedAt - cancelledAt) * 1000) / 1000 : null,
    };
  } catch (error) {
    error.message += `\nCaddy output: ${logs.slice(-2000)}`;
    throw error;
  } finally {
    request?.destroy();
    for (const response of responses) response.destroy();
    backend.closeAllConnections();
    await new Promise((resolve) => backend.close(resolve));
    caddy.kill('SIGTERM');
    await Promise.race([once(caddy, 'exit'), delay(2500)]);
    if (caddy.exitCode === null) caddy.kill('SIGKILL');
  }
}

try {
  const before = await observeDisconnect('negative-flush-control', true);
  const after = await observeDisconnect('automatic-sse-flush', false);
  const earlyBefore = await observeDisconnect('pending-headers-negative-flush', true, 2000);
  const earlyAfter = await observeDisconnect('pending-headers-automatic-flush', false, 2000);
  const result = {
    utc: new Date().toISOString(),
    before,
    after,
    earlyBefore,
    earlyAfter,
    scope: 'Direct loopback Caddy to Node HTTP SSE; excludes Cloudflare and Next.js.',
    hypothesis: 'Negative flush alone prevents backend cancellation.',
    hypothesisReproduced:
      !before.backendCancelledWithinDeadline && after.backendCancelledWithinDeadline,
    pendingHeadersHypothesisReproduced:
      !earlyBefore.backendCancelledWithinDeadline && earlyAfter.backendCancelledWithinDeadline,
  };
  if (output) await writeFile(output, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  assert.equal(
    before.backendCancelledWithinDeadline,
    true,
    'Production negative-flush settings must cancel a quiet SSE backend',
  );
  assert.equal(
    after.backendCancelledWithinDeadline,
    true,
    'The release template must cancel a quiet SSE backend after client disconnect',
  );
  assert.equal(
    earlyBefore.backendCancelledWithinDeadline,
    true,
    'Production negative-flush settings must cancel while response headers are pending',
  );
  assert.equal(
    earlyAfter.backendCancelledWithinDeadline,
    true,
    'Automatic flushing preserves cancellation while response headers are pending',
  );
  console.log('Caddy SSE cancellation contract passed.');
} finally {
  await rm(directory, { recursive: true, force: true });
}
