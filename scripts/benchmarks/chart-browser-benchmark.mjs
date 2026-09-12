#!/usr/bin/env node
// Real-UI production benchmark. Writes aggregate diagnostics, never auth state or response bodies.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(path.join(root, 'app/procharts/package.json'))(
  '@playwright/test',
);
const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const split = arg.indexOf('=');
    return [arg.slice(2, split < 0 ? undefined : split), split < 0 ? 'true' : arg.slice(split + 1)];
  }),
);
const baseUrl = args.url || 'https://procharts.thefiscalwire.com';
const output = path.resolve(
  args.output || path.join(root, 'docs/benchmarks/2026-09-12/browser-results.jsonl'),
);
const seconds = Math.max(3, Math.min(60, Number(args.seconds || 12)));
const suite = args.suite || 'ramp';
const venue = args.venue || 'crypto';
const paintCounters = args['paint-counters'] !== 'off';
const intervals = ['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M'];
const timeframeNames = [
  '1m 1 minute',
  '5m 5 minutes',
  '15m 15 minutes',
  '30m 30 minutes',
  '1H 1 hour',
  '4H 4 hours',
  '8H 8 hours',
  '12H 12 hours',
  '1D 1 day',
  '1W 1 week',
  '1M 1 month',
];
const layoutNames = {
  1: '1 chart',
  2: '2 charts vertical split',
  4: '4 charts grid',
  8: '8 charts grid',
  12: '12 charts tall grid',
  16: '16 charts wide grid',
};
const symbols =
  venue === 'stocks'
    ? [
        'AAPL',
        'MSFT',
        'NVDA',
        'AMZN',
        'META',
        'GOOGL',
        'TSLA',
        'AMD',
        'INTC',
        'NFLX',
        'ORCL',
        'JPM',
        'CSCO',
        'DIS',
        'COST',
        'WMT',
      ]
    : [
        'BTCUSDT',
        'ETHUSDT',
        'SOLUSDT',
        'XRPUSDT',
        'BNBUSDT',
        'DOGEUSDT',
        'ADAUSDT',
        'TRXUSDT',
        'LINKUSDT',
        'AVAXUSDT',
        'LTCUSDT',
        'BCHUSDT',
        'DOTUSDT',
        'UNIUSDT',
        'NEARUSDT',
        'SUIUSDT',
      ];
fs.mkdirSync(path.dirname(output), { recursive: true });
const emit = (record) => {
  fs.appendFileSync(output, JSON.stringify({ utc: new Date().toISOString(), ...record }) + '\n');
  console.log(JSON.stringify(record));
};
const safeUrl = (raw) => {
  try {
    const url = new URL(raw);
    const query = new URLSearchParams();
    for (const key of ['symbol', 'interval', 'limit', 'partial', 'category'])
      if (url.searchParams.has(key)) query.set(key, url.searchParams.get(key));
    return url.origin + url.pathname + (query.size ? '?' + query : '');
  } catch {
    return 'invalid-url';
  }
};
const briefError = (error) =>
  String(error)
    .split('\n')[0]
    .replace(/[\w.+-]+@[\w.-]+/g, '[email]')
    .slice(0, 300);
const browser = await chromium.connectOverCDP(args.cdp || 'http://127.0.0.1:56024');
const page = browser
  .contexts()
  .flatMap((candidate) => candidate.pages())
  .find((candidate) => candidate.url().startsWith(baseUrl));
if (!page) throw new Error('Open the target site in the dedicated benchmark browser first.');
const context = page.context();
page.setDefaultTimeout(12_000);
await page.setViewportSize({ width: 1920, height: 1080 });
const cdp = await context.newCDPSession(page);
await Promise.all([
  cdp.send('Performance.enable'),
  cdp.send('Network.enable'),
  cdp.send('Runtime.enable'),
  cdp.send('Log.enable'),
]);

function installObserver() {
  if (window.__chartBenchmark) return;
  const state = {
    start: performance.now(),
    frames: [],
    longTasks: [],
    events: [],
    paints: new Map(),
    visible: document.visibilityState,
    hiddenSamples: 0,
    paintCounters: true,
  };
  const stats = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] || 0;
    return {
      count: values.length,
      total: values.reduce((a, b) => a + b, 0),
      p50: q(0.5),
      p95: q(0.95),
      max: sorted.at(-1) || 0,
    };
  };
  let previous = performance.now();
  const frame = (now) => {
    if (document.visibilityState === 'visible' && state.frames.length < 10000)
      state.frames.push(now - previous);
    else state.hiddenSamples++;
    previous = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  for (const [type, target] of [
    ['longtask', state.longTasks],
    ['event', state.events],
  ]) {
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          if (target.length < 2000) target.push(entry.duration);
      }).observe({ type, buffered: false, durationThreshold: 16 });
    } catch {
      /* Browser may not expose event timing. */
    }
  }
  for (const method of ['clearRect', 'fillRect']) {
    const original = CanvasRenderingContext2D.prototype[method];
    CanvasRenderingContext2D.prototype[method] = function (...params) {
      if (!state.paintCounters) return original.apply(this, params);
      const label = this.canvas.getAttribute('aria-label');
      if (label?.includes('chart pane')) {
        let paint = state.paints.get(this.canvas);
        if (!paint) {
          paint = { label, clears: 0, fills: 0, firstFill: null, colors: {} };
          state.paints.set(this.canvas, paint);
        }
        paint.label = label;
        if (method === 'clearRect') paint.clears++;
        else {
          paint.fills++;
          paint.firstFill ??= performance.now();
          const color = String(this.fillStyle);
          paint.colors[color] = (paint.colors[color] || 0) + 1;
        }
      }
      return original.apply(this, params);
    };
  }
  window.__chartBenchmark = {
    configure(enabled) {
      state.paintCounters = enabled;
    },
    reset() {
      state.start = performance.now();
      state.frames.length = 0;
      state.longTasks.length = 0;
      state.events.length = 0;
      state.paints.clear();
      state.hiddenSamples = 0;
      previous = state.start;
    },
    snapshot() {
      const canvases = [...document.querySelectorAll('canvas[aria-label*="chart pane"]')];
      return {
        durationMs: performance.now() - state.start,
        visibility: document.visibilityState,
        hiddenSamples: state.hiddenSamples,
        paintCounters: state.paintCounters,
        frameIntervalsMs: stats(state.frames),
        framesOver34Ms: state.frames.filter((n) => n > 34).length,
        longTasksMs: stats(state.longTasks),
        eventDurationsMs: stats(state.events),
        paints: canvases.map((canvas) => ({
          ...(state.paints.get(canvas) || {
            label: canvas.getAttribute('aria-label'),
            clears: 0,
            fills: 0,
          }),
          width: canvas.width,
          height: canvas.height,
          loadedCandles: Number(canvas.dataset.loadedCandles),
          candleCount: Number(canvas.dataset.candleCount),
          viewStart: Number(canvas.dataset.viewStart),
          viewEnd: Number(canvas.dataset.viewEnd),
          visibleCandlesEstimate: Math.max(
            0,
            Math.min(Number(canvas.dataset.candleCount), Number(canvas.dataset.viewEnd)) -
              Math.max(0, Number(canvas.dataset.viewStart)),
          ),
        })),
        canvasCount: canvases.length,
        heapBytes: performance.memory?.usedJSHeapSize ?? null,
      };
    },
  };
}
await context.addInitScript(installObserver);
await page.evaluate(installObserver);
await page.evaluate((enabled) => window.__chartBenchmark.configure(enabled), paintCounters);
let responses = [],
  failures = [],
  pageErrors = [],
  httpErrors = [],
  sse = {},
  ws = { received: 0, sent: 0, bytes: 0 },
  sockets = new Set(),
  streams = new Set();
const pendingBodies = new Set();
const requestStarts = new WeakMap();
let phaseName = 'setup';
const candleRequest = (raw) =>
  /^\/api\/(stocks|binance(?:\/futures|\/coinm)?|bybit)$/.test(new URL(raw).pathname);
page.on('request', (request) =>
  requestStarts.set(request, { utc: new Date().toISOString(), phase: phaseName }),
);
page.on('pageerror', (error) => pageErrors.push(briefError(error)));
page.on('requestfailed', (request) => {
  if (new URL(request.url()).origin === baseUrl)
    failures.push({ url: safeUrl(request.url()), error: request.failure()?.errorText });
});
page.on('response', (response) => {
  if (new URL(response.url()).origin === new URL(baseUrl).origin && response.status() >= 400) {
    httpErrors.push({
      url: safeUrl(response.url()),
      status: response.status(),
      requestStart: requestStarts.get(response.request()) ?? null,
    });
  }
  if (!candleRequest(response.url())) return;
  const record = {
    url: safeUrl(response.url()),
    requestStart: requestStarts.get(response.request()) ?? null,
    status: response.status(),
    durationMs: null,
    confirmed: response.headers()['x-candle-confirmed'] ?? null,
    bars: null,
    ordered: null,
    validOhlc: null,
  };
  responses.push(record);
  const task = (async () => {
    try {
      const data = await response.json();
      const timing = response.request().timing();
      record.durationMs = timing.responseEnd >= 0 ? timing.responseEnd : timing.responseStart;
      if (Array.isArray(data)) {
        record.bars = data.length;
        record.ordered = data.every(
          (bar, index) => index === 0 || Number(bar[0]) > Number(data[index - 1][0]),
        );
        const numeric = (value) =>
          (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
          Number.isFinite(Number(value));
        record.validOhlc = data.every(
          (bar) =>
            Array.isArray(bar) &&
            bar.length >= 6 &&
            bar.slice(0, 6).every(numeric) &&
            Number.isSafeInteger(Number(bar[0])) &&
            Number(bar[0]) > 0 &&
            Number(bar[2]) >= Math.max(Number(bar[1]), Number(bar[4]), Number(bar[3])) &&
            Number(bar[3]) <= Math.min(Number(bar[1]), Number(bar[4])) &&
            Number(bar[5]) >= 0,
        );
      }
    } catch {
      record.bodyUnavailable = true;
    }
  })();
  pendingBodies.add(task);
  task.finally(() => pendingBodies.delete(task));
});
cdp.on('Network.webSocketCreated', ({ requestId }) => sockets.add(requestId));
cdp.on('Network.webSocketClosed', ({ requestId }) => sockets.delete(requestId));
cdp.on('Network.webSocketFrameReceived', ({ response }) => {
  ws.received++;
  ws.bytes += response.payloadData.length;
});
cdp.on('Network.webSocketFrameSent', () => ws.sent++);
cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
  if (new URL(request.url).pathname === '/api/stocks/stream') streams.add(requestId);
});
cdp.on('Network.loadingFailed', ({ requestId }) => streams.delete(requestId));
cdp.on('Network.loadingFinished', ({ requestId }) => streams.delete(requestId));
cdp.on('Network.eventSourceMessageReceived', ({ eventName, data }) => {
  let kind = eventName || 'message';
  try {
    const payload = JSON.parse(data);
    if (typeof payload.type === 'string') kind += ':' + payload.type;
    if (payload.type === 'status' && typeof payload.state === 'string') kind += ':' + payload.state;
  } catch {
    /* Heartbeat/non-JSON events stay classified by event name. */
  }
  sse[kind] = (sse[kind] || 0) + 1;
});
const metricMap = async () =>
  Object.fromEntries(
    (await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]),
  );
const canvas = () => page.locator('canvas[aria-label*="chart pane"]');
async function layout(count) {
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Layout setup', exact: true }).click();
  await page.getByRole('menuitemradio', { name: layoutNames[count], exact: true }).click();
  await page.waitForFunction(
    (expected) => document.querySelectorAll('canvas[aria-label*="chart pane"]').length === expected,
    count,
  );
}
async function sync(symbol, interval, crosshair = true) {
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Layout setup', exact: true }).click();
  for (const [name, checked] of [
    ['Symbol', symbol],
    ['Interval', interval],
    ['Crosshair', crosshair],
  ]) {
    const checkbox = page.getByRole('checkbox', { name, exact: true });
    if ((await checkbox.isChecked()) !== checked)
      await page.locator('.layout-sync-row').filter({ has: checkbox }).click();
    if ((await checkbox.isChecked()) !== checked)
      throw new Error('Layout sync did not change: ' + name);
  }
  await page.keyboard.press('Escape');
}
async function symbol(value) {
  await page.getByRole('button', { name: 'Symbol search', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search symbols', exact: true }).fill(value);
  await page
    .getByRole('tab', { name: venue === 'stocks' ? 'Stocks' : 'Crypto', exact: true })
    .click();
  const pattern =
    venue === 'crypto'
      ? new RegExp('^' + value + ' .*spot crypto.*Binance$')
      : new RegExp('^' + value + ' ');
  await page.getByRole('option', { name: pattern }).first().click();
  await page
    .getByRole('textbox', { name: 'Search symbols', exact: true })
    .waitFor({ state: 'hidden' });
}
async function timeframe(value) {
  await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
  await page
    .getByRole('menuitemradio', { name: timeframeNames[intervals.indexOf(value)], exact: true })
    .click();
}
async function resetViews() {
  const cells = page.locator('.chart-layout-cell');
  for (let index = 0; index < (await cells.count()); index++) {
    const cell = cells.nth(index);
    const reset = cell.getByRole('button', { name: 'Reset chart view', exact: true });
    await reset.hover({ force: true });
    await reset.click();
  }
  await page.mouse.move(20, 20);
}
async function ready(count) {
  await page.waitForFunction(
    (expected) => {
      const cells = [...document.querySelectorAll('.chart-layout-cell')];
      return (
        cells.length === expected &&
        cells.every((cell) => {
          const c = cell.querySelector('canvas[aria-label*="chart pane"]');
          return (
            c &&
            c.width > 0 &&
            c.height > 0 &&
            !/Loading candles|Failed to load|No data available/i.test(cell.innerText) &&
            /O\s*[\d,]/.test(cell.innerText)
          );
        })
      );
    },
    count,
    { timeout: 25_000 },
  );
}
async function measure(name, count, action) {
  phaseName = name;
  responses = [];
  failures = [];
  pageErrors = [];
  httpErrors = [];
  sse = {};
  ws = { received: 0, sent: 0, bytes: 0 };
  await page.evaluate(() => window.__chartBenchmark.reset());
  const start = new Date().toISOString();
  const before = await metricMap();
  emit({ type: 'start', name, venue, suite, start, expectedPanes: count });
  if (action) await action();
  else await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  const after = await metricMap();
  const browserMetrics = await page.evaluate(() => window.__chartBenchmark.snapshot());
  const end = new Date().toISOString();
  const pendingAtEnd = pendingBodies.size;
  await Promise.race([
    Promise.allSettled([...pendingBodies]),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);
  const result = {
    type: 'sample',
    name,
    venue,
    suite,
    start,
    end,
    expectedPanes: count,
    browser: browserMetrics,
    cdp: {
      taskSeconds: after.TaskDuration - before.TaskDuration,
      scriptSeconds: after.ScriptDuration - before.ScriptDuration,
      layoutSeconds: after.LayoutDuration - before.LayoutDuration,
      styleSeconds: after.RecalcStyleDuration - before.RecalcStyleDuration,
      heapBytes: after.JSHeapUsedSize,
      nodes: after.Nodes,
      listeners: after.JSEventListeners,
    },
    responses,
    pendingBodiesAtEnd: pendingAtEnd,
    failures,
    pageErrors,
    websocket: { ...ws, observedOpenSockets: sockets.size },
    eventSource: { events: sse, observedOpenStreams: streams.size },
  };
  result.httpErrors = httpErrors;
  emit(result);
  if (
    httpErrors.filter((response) => response.status === 429 || response.status >= 500).length >= 3
  )
    throw new Error('Stopped escalation after repeated rate limits/server errors.');
  return result;
}
async function interact() {
  const box = await canvas().first().boundingBox();
  if (!box) throw new Error('Missing chart bounds.');
  const start = Date.now();
  while (Date.now() - start < seconds * 1000) {
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.45);
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.55, { steps: 12 });
    await page.mouse.wheel(0, -80);
    await page.mouse.wheel(0, 80);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.55, { steps: 8 });
    await page.mouse.up();
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.55, { steps: 8 });
    await page.mouse.up();
  }
}

try {
  if (!(await page.getByRole('button', { name: 'Layout setup', exact: true }).count()))
    throw new Error(
      'Authenticate the dedicated browser with the configured test account before running.',
    );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  if (
    (await page
      .getByRole('menuitemcheckbox', { name: /^Auto-save/ })
      .getAttribute('aria-checked')) === 'true'
  )
    throw new Error('Auto-save must be off in the dedicated test account.');
  await page.keyboard.press('Escape');
  emit({
    type: 'environment',
    suite,
    venue,
    seconds,
    url: baseUrl,
    browser: browser.version(),
    viewport: page.viewportSize(),
    device: await page.evaluate(() => ({
      dpr: devicePixelRatio,
      concurrency: navigator.hardwareConcurrency,
      platform: navigator.platform,
      visibility: document.visibilityState,
    })),
    sourceCommit: args.commit || null,
  });
  if (suite === 'observe' || suite === 'profile') {
    const count = await canvas().count();
    if (suite === 'profile') (await cdp.send('Profiler.enable'), await cdp.send('Profiler.start'));
    await measure(args.name || suite + '-idle', count);
    await measure(args.name ? args.name + '-interaction' : suite + '-interaction', count, interact);
    if (suite === 'profile') {
      const { profile } = await cdp.send('Profiler.stop');
      const hits = new Map();
      for (const id of profile.samples || []) hits.set(id, (hits.get(id) || 0) + 1);
      const top = profile.nodes
        .map((node) => ({
          function: node.callFrame.functionName,
          url: node.callFrame.url ? safeUrl(node.callFrame.url) : '',
          line: node.callFrame.lineNumber + 1,
          column: node.callFrame.columnNumber + 1,
          samples: hits.get(node.id) || 0,
        }))
        .sort((a, b) => b.samples - a.samples)
        .slice(0, 30);
      emit({
        type: 'profile',
        venue,
        durationUs: profile.endTime - profile.startTime,
        samples: profile.samples?.length,
        top,
      });
    }
  } else {
    await layout(1);
    await sync(true, true);
    await page.getByRole('button', { name: 'Chart type', exact: true }).click();
    await page.getByRole('menuitemradio', { name: /^Candles/ }).click();
    if (args.indicators === 'none') {
      for (const name of [
        'Remove Volume',
        'Remove Moving Average Simple',
        'Remove Relative Strength Index',
      ]) {
        const remove = page.getByRole('button', { name, exact: true }).first();
        if (await remove.count()) {
          await remove
            .locator('xpath=ancestor::*[contains(@class,"indicator-legend-main")][1]')
            .hover();
          await remove.click();
        }
      }
    }
    await symbol(symbols[0]);
    await timeframe('1m');
    await ready(1);
    await resetViews();
    emit({
      type: 'setup-responses',
      venue,
      suite,
      responses,
      httpErrors,
      pendingBodies: pendingBodies.size,
      indicators: await page.locator('[aria-label^="Indicators"]').getAttribute('aria-label'),
    });
    if (suite === 'ramp') {
      for (const count of args.counts ? args.counts.split(',').map(Number) : [1, 2, 4, 8, 12, 16]) {
        await measure('duplicate-' + count + '-layout', count, async () => {
          await layout(count);
          await ready(count);
        });
        await resetViews();
        await measure('duplicate-' + count + '-idle', count);
        await measure('duplicate-' + count + '-interaction', count, interact);
      }
    } else if (suite === 'mixed' || suite === 'unique') {
      await layout(16);
      await sync(false, false);
      await measure(suite + '-16-configuration', 16, async () => {
        for (let index = 0; index < 16; index++) {
          const paneCanvas = canvas().nth(index);
          const bounds = await paneCanvas.boundingBox();
          if (!bounds) throw new Error('Missing pane bounds: ' + index);
          await paneCanvas.click({ position: { x: bounds.width * 0.5, y: bounds.height * 0.65 } });
          if (suite === 'unique') await symbol(symbols[index]);
          await timeframe(intervals[index % intervals.length]);
        }
        await ready(16);
      });
      for (let repeat = 1; repeat <= Number(args.repetitions || 3); repeat++) {
        await resetViews();
        await measure(suite + '-16-idle-' + repeat, 16);
        await measure(suite + '-16-interaction-' + repeat, 16, interact);
      }
      await measure(suite + '-16-resize', 16, async () => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await ready(16);
        await page.setViewportSize({ width: 1920, height: 1080 });
        await ready(16);
      });
    } else throw new Error('Unknown suite: ' + suite);
    if (args.screenshot) {
      await resetViews();
      await page.screenshot({ path: args.screenshot });
    }
    if (args['keep-layout'] !== 'true') {
      await measure(suite + '-cleanup-to-1', 1, async () => {
        await layout(1);
        await ready(1);
      });
      await measure(suite + '-cleanup-idle', 1);
    }
  }
  emit({ type: 'complete', suite, venue });
} catch (error) {
  emit({
    type: 'failure',
    suite,
    venue,
    error: briefError(error),
    detail: String(error)
      .replace(/[\w.+-]+@[\w.-]+/g, '[email]')
      .slice(0, 1800),
  });
  process.exitCode = 1;
} finally {
  await cdp.detach();
  await browser.close();
}
