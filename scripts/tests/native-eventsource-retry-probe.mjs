import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../app/procharts/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const ts = require('typescript');
const requests = { limited: 0, dropped: 0, managed: 0, managedDispose: 0, managedShared: 0 };
const editUrls = [];
const sharedUrls = [];
const sockets = new Set();
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  if (pathname === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>Native EventSource retry probe</title>');
    return;
  }
  if (['/limited', '/managed', '/managed-dispose', '/managed-shared'].includes(pathname)) {
    const key =
      pathname === '/managed-dispose'
        ? 'managedDispose'
        : pathname === '/managed-shared'
          ? 'managedShared'
          : pathname.slice(1);
    requests[key] += 1;
    if (key === 'managedShared') sharedUrls.push(request.url);
    if (requests[key] === 1 || key === 'managedDispose') {
      response.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '60' });
      response.end('{"error":"RATE_LIMITED"}');
      return;
    }
  } else if (pathname === '/dropped') {
    requests.dropped += 1;
  } else if (pathname === '/managed-edit') {
    editUrls.push(request.url);
  } else {
    response.writeHead(404);
    response.end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  response.write('retry: 100\ndata: available\n\n');
  if (pathname === '/dropped' && requests.dropped === 1) {
    setTimeout(() => response.end(), 50);
  }
});
server.on('connection', (socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});

let browser;
const waitForBrowser = async (page, predicate, description) => {
  const deadline = Date.now() + 3000;
  while (!(await page.evaluate(predicate))) {
    assert.ok(Date.now() < deadline, `timed out: ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}`);
  await page.evaluate(() => {
    window.probe = { sources: {}, events: [], startedAt: performance.now() };
    window.observeSource = (name, path) => {
      const source = new EventSource(path);
      window.probe.sources[name] = source;
      for (const type of ['open', 'message', 'error']) {
        source.addEventListener(type, () => {
          window.probe.events.push({
            name,
            type,
            readyState: source.readyState,
            elapsedMs: performance.now() - window.probe.startedAt,
          });
        });
      }
    };
    window.observeSource('limited', '/limited');
    window.observeSource('dropped', '/dropped');
  });
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 5200)));
  const beforeRecreation = await page.evaluate(() => ({
    events: window.probe.events,
    states: Object.fromEntries(
      Object.entries(window.probe.sources).map(([name, source]) => [name, source.readyState]),
    ),
    observedMs: performance.now() - window.probe.startedAt,
  }));
  const requestsBeforeRecreation = { ...requests };
  assert.equal(beforeRecreation.states.limited, 2);
  assert.equal(beforeRecreation.states.dropped, 1);
  assert.equal(requests.limited, 1, '429 must not trigger native retry');
  assert.equal(requests.dropped, 2, 'successful SSE EOF should reconnect');
  assert.ok(
    beforeRecreation.events.some(
      (event) => event.name === 'limited' && event.type === 'error' && event.readyState === 2,
    ),
  );
  assert.ok(
    beforeRecreation.events.some(
      (event) => event.name === 'dropped' && event.type === 'error' && event.readyState === 0,
    ),
  );

  await page.evaluate(() => window.observeSource('replacement', '/limited'));
  await page.waitForFunction(() =>
    window.probe.events.some((event) => event.name === 'replacement' && event.type === 'message'),
  );
  const afterRecreation = await page.evaluate(() => ({
    readyState: window.probe.sources.replacement.readyState,
    events: window.probe.events.filter((event) => event.name === 'replacement'),
  }));
  assert.equal(afterRecreation.readyState, 1);
  assert.equal(requests.limited, 2);
  const nativeResult = {
    requestsBeforeRecreation,
    beforeRecreation,
    requestsAfterRecreation: { ...requests },
    afterRecreation,
  };
  await page.evaluate(() =>
    Object.values(window.probe.sources).forEach((source) => source.close()),
  );

  const managedPage = await browser.newPage();
  await managedPage.clock.install({ time: new Date('2026-09-12T00:00:00Z') });
  await managedPage.goto(`http://127.0.0.1:${port}`);
  await managedPage.clock.pauseAt(new Date('2026-09-12T00:00:01Z'));
  const helperSource = await readFile(
    new URL('../../app/procharts/features/chart/lib/stock-stream-connection.ts', import.meta.url),
    'utf8',
  );
  const compiled = ts.transpileModule(helperSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  await managedPage.addScriptTag({
    content: `(() => { const exports = {}; ${compiled}\nwindow.connectStockStream = exports.connectStockStream; })();`,
  });
  await managedPage.evaluate(() => {
    window.managedProbe = { connections: {}, events: [], opens: [], retryState: { retryAfter: 0 } };
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(url) {
        window.managedProbe.opens.push({ url, time: Date.now() });
        super(url);
      }
    };
    window.startManaged = (name, url) => {
      window.managedProbe.connections[name] = window.connectStockStream({
        url,
        retryState: window.managedProbe.retryState,
        onMessage: () =>
          window.managedProbe.events.push({ name, type: 'message', time: Date.now() }),
        onError: () => window.managedProbe.events.push({ name, type: 'error', time: Date.now() }),
      });
    };
    window.startManaged('recovery', '/managed');
  });
  await managedPage.clock.runFor(499);
  assert.equal(requests.managed, 0, 'initial coalescing delay has not elapsed');
  assert.equal(await managedPage.evaluate(() => window.managedProbe.opens.length), 0);
  await managedPage.clock.runFor(1);
  await waitForBrowser(
    managedPage,
    () =>
      window.managedProbe.events.some(
        (event) => event.name === 'recovery' && event.type === 'error',
      ),
    'managed HTTP 429 error',
  );
  await managedPage.clock.runFor(59_999);
  assert.equal(requests.managed, 1, 'no retry before the 60-second rejection cooldown');
  assert.equal(await managedPage.evaluate(() => window.managedProbe.opens.length), 1);
  await managedPage.clock.runFor(6001);
  await waitForBrowser(
    managedPage,
    () =>
      window.managedProbe.events.some(
        (event) => event.name === 'recovery' && event.type === 'message',
      ),
    'managed recovery message after cooldown and jitter',
  );
  assert.equal(requests.managed, 2);
  const recovery = await managedPage.evaluate(() => {
    const error = window.managedProbe.events.find(
      (event) => event.name === 'recovery' && event.type === 'error',
    );
    const reopen = window.managedProbe.opens.filter((event) => event.url === '/managed')[1];
    window.managedProbe.connections.recovery.close();
    return {
      retryDelayMs: reopen.time - error.time,
      events: window.managedProbe.events.filter((event) => event.name === 'recovery'),
    };
  });
  assert.ok(recovery.retryDelayMs >= 60_000 && recovery.retryDelayMs < 66_000);

  await managedPage.evaluate(() => window.startManaged('dispose', '/managed-dispose'));
  await managedPage.clock.runFor(500);
  await waitForBrowser(
    managedPage,
    () =>
      window.managedProbe.events.some(
        (event) => event.name === 'dispose' && event.type === 'error',
      ),
    'managed error before disposal',
  );
  await managedPage.evaluate(() => window.managedProbe.connections.dispose.close());
  await managedPage.clock.runFor(120_000);
  assert.equal(requests.managedDispose, 1, 'disposing during cooldown cancels retry');
  assert.equal(
    await managedPage.evaluate(
      () => window.managedProbe.opens.filter((event) => event.url === '/managed-dispose').length,
    ),
    1,
  );

  for (let index = 0; index < 32; index += 1) {
    await managedPage.evaluate((index) => {
      window.managedProbe.connections.edits?.close();
      window.startManaged('edits', `/managed-edit?revision=${index}`);
    }, index);
    await managedPage.clock.runFor(100);
  }
  assert.deepEqual(editUrls, []);
  await managedPage.clock.runFor(399);
  assert.deepEqual(editUrls, [], 'final subscription has not settled for 500ms');
  await managedPage.clock.runFor(1);
  await waitForBrowser(
    managedPage,
    () =>
      window.managedProbe.events.some(
        (event) => event.name === 'edits' && event.type === 'message',
      ),
    'settled subscription message',
  );
  assert.deepEqual(editUrls, ['/managed-edit?revision=31']);
  await managedPage.evaluate(() => window.managedProbe.connections.edits.close());
  await managedPage.clock.runFor(120_000);
  assert.deepEqual(editUrls, ['/managed-edit?revision=31']);

  await managedPage.evaluate(() => window.startManaged('shared', '/managed-shared?revision=old'));
  await managedPage.clock.runFor(500);
  await waitForBrowser(
    managedPage,
    () =>
      window.managedProbe.events.some((event) => event.name === 'shared' && event.type === 'error'),
    'HTTP 429 before replacing the subscription',
  );
  await managedPage.evaluate(() => {
    window.managedProbe.connections.shared.close();
    window.startManaged('shared', '/managed-shared?revision=final');
  });
  await managedPage.clock.runFor(59_999);
  assert.deepEqual(sharedUrls, ['/managed-shared?revision=old']);
  assert.equal(
    await managedPage.evaluate(
      () =>
        window.managedProbe.opens.filter((event) => event.url.startsWith('/managed-shared')).length,
    ),
    1,
    'a subscription replacement retains the existing admission cooldown',
  );
  await managedPage.clock.runFor(6001);
  await waitForBrowser(
    managedPage,
    () =>
      window.managedProbe.events.some(
        (event) => event.name === 'shared' && event.type === 'message',
      ),
    'replacement subscription receives data after the shared cooldown',
  );
  assert.deepEqual(sharedUrls, ['/managed-shared?revision=old', '/managed-shared?revision=final']);
  const sharedCooldown = await managedPage.evaluate(() => {
    const error = window.managedProbe.events.find(
      (event) => event.name === 'shared' && event.type === 'error',
    );
    const replacement = window.managedProbe.opens.find(
      (event) => event.url === '/managed-shared?revision=final',
    );
    window.managedProbe.connections.shared.close();
    return { retryDelayMs: replacement.time - error.time, finalUrl: replacement.url };
  });
  assert.ok(sharedCooldown.retryDelayMs >= 60_000 && sharedCooldown.retryDelayMs < 66_000);
  await managedPage.clock.runFor(120_000);
  assert.equal(requests.managedShared, 2, 'the disposed old subscription never reconnects');
  console.log(
    JSON.stringify(
      {
        browser: await browser.version(),
        constants: { CONNECTING: 0, OPEN: 1, CLOSED: 2 },
        native: nativeResult,
        actualHelper: {
          recovery,
          managedRequests: requests.managed,
          disposeRequests: requests.managedDispose,
          subscriptionEdits: 32,
          emittedEditUrls: editUrls,
          sharedCooldown: {
            ...sharedCooldown,
            requests: requests.managedShared,
            emittedUrls: sharedUrls,
          },
        },
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => server.close(resolve));
}
