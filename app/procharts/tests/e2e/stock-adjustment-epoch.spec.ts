import { mkdir, writeFile } from 'node:fs/promises';

import { expect, test, type Page, type Route } from '@playwright/test';

const DAY_MS = 86_400_000;
const end = Math.floor(Date.now() / DAY_MS) * DAY_MS - 2 * DAY_MS;
const obsolete = Array.from({ length: 1_500 }, (_, index) => {
  const close = index % 113 === 0 ? 25 : 100;
  return [end - (1_499 - index) * DAY_MS, close, close + 1, close - 1, close, 1_000];
});
const corrected = obsolete.slice(-1_000).map(([time]) => [time, 50, 51, 49, 50, 1_000]);
const fulfillJson = (route: Route, payload: unknown) =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  });

const installTransports = async (page: Page) => {
  await page.addInitScript(() => {
    const streams: MockEventSource[] = [];
    class MockEventSource extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      readyState = MockEventSource.OPEN;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
        streams.push(this);
        window.setTimeout(() => this.onopen?.(new Event('open')), 0);
      }
      close() {
        this.readyState = MockEventSource.CLOSED;
      }
      emit(payload: unknown) {
        if (this.readyState !== MockEventSource.OPEN) return;
        this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
      }
    }
    class MockWebSocket extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = MockWebSocket.OPEN;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
      }
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
      send() {}
    }
    Object.assign(window, {
      EventSource: MockEventSource,
      WebSocket: MockWebSocket,
      __stockEpochStreams: streams,
    });
  });
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ body: '', status: 200 }),
  );
  await page.route(
    (url) => url.pathname.startsWith('/rest/v1/'),
    (route) => fulfillJson(route, []),
  );
  await page.route(
    (url) => url.pathname.endsWith('/tickers'),
    (route) => fulfillJson(route, { tickers: [] }),
  );
  await page.route(
    (url) =>
      ['/api/crypto/quotes', '/api/stocks/snapshots', '/api/binance/ticker24'].includes(
        url.pathname,
      ),
    (route) => fulfillJson(route, { tickers: [] }),
  );
  await page.route(
    (url) =>
      ['/api/asset-details', '/api/finnhub/profile', '/api/indicators'].includes(url.pathname),
    (route) => fulfillJson(route, {}),
  );
  await page.route(
    (url) => url.pathname === '/api/binance',
    (route) => fulfillJson(route, corrected),
  );
};

test('a stock adjustment replaces deep cached history and rejects pre-adjustment pagination', async ({
  page,
}, testInfo) => {
  await installTransports(page);
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Runtime.enable');
  await devtools.send('Network.enable');
  const runtimeExceptions: unknown[] = [];
  const consoleErrors: unknown[] = [];
  const stockResponses: unknown[] = [];
  devtools.on('Runtime.exceptionThrown', (event) => runtimeExceptions.push(event.exceptionDetails));
  devtools.on('Runtime.consoleAPICalled', (event) => {
    if (event.type === 'error') consoleErrors.push(event.args);
  });
  devtools.on('Network.responseReceived', (event) => {
    if (new URL(event.response.url).pathname === '/api/stocks') {
      stockResponses.push({
        url: event.response.url,
        status: event.response.status,
        headers: event.response.headers,
      });
    }
  });
  let epoch = 0;
  let latestConfirmed = true;
  let blockLatest = false;
  let historyRequests = 0;
  let latestRequests = 0;
  const releaseLatest: Array<() => void> = [];
  const releaseHistory: Array<() => void> = [];
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route(
    (url) => url.pathname === '/api/stocks',
    async (route) => {
      const url = new URL(route.request().url());
      const responseEpoch = epoch;
      const responseConfirmed = latestConfirmed;
      const historical = url.searchParams.has('endTime');
      if (!historical) latestRequests += 1;
      if (historical) {
        historyRequests += 1;
        if (responseEpoch === 0) await new Promise<void>((resolve) => releaseHistory.push(resolve));
      } else if (blockLatest) {
        await new Promise<void>((resolve) => releaseLatest.push(resolve));
      }
      const rows = historical
        ? responseEpoch === 0
          ? [[obsolete[0]![0]! - DAY_MS, 100, 101, 99, 100, 1_000]]
          : []
        : responseEpoch === 0
          ? obsolete
          : corrected;
      await route
        .fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(rows),
          headers: {
            'x-candle-confirmed': String(responseConfirmed),
            'x-stock-adjustment-epoch': String(responseEpoch),
          },
        })
        .catch(() => {}); // Epoch changes abort older requests before their route completes.
    },
  );

  await page.goto('/?symbol=STOCK%3AMNST');
  const canvas = page.locator('canvas.chart-canvas').first();
  await expect(canvas).toHaveAttribute('data-candle-count', '1500');
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('procharting-candle-snapshots');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const records = await new Promise<
          Array<{ identity: { normalizedSymbol: string }; candles: unknown[] }>
        >((resolve, reject) => {
          const request = database
            .transaction('snapshots', 'readonly')
            .objectStore('snapshots')
            .getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        database.close();
        return records.some(
          (record) => record.identity.normalizedSymbol === 'MNST' && record.candles.length === 1500,
        );
      }),
    )
    .toBe(true);

  blockLatest = true;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(canvas).toHaveAttribute('data-candle-count', '1500');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-price-scale-max')))
    .toBeGreaterThan(90);

  // Pan far enough to request an older page, then keep its old-epoch response in flight.
  for (let attempt = 0; attempt < 20 && historyRequests === 0; attempt += 1) {
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Expected chart canvas');
    await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.4, { steps: 8 });
    await page.mouse.up();
  }
  await expect.poll(() => historyRequests).toBeGreaterThan(0);

  epoch = 1;
  blockLatest = false;
  await page.evaluate(() => {
    const streams = (
      window as unknown as { __stockEpochStreams: Array<{ emit(payload: unknown): void }> }
    ).__stockEpochStreams;
    for (const stream of streams)
      stream.emit({
        type: 'status',
        symbol: 'MNST',
        timeframe: '1d',
        state: 'live',
        adjustmentEpoch: 1,
      });
  });
  await expect(canvas).toHaveAttribute('data-candle-count', '1000');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-price-scale-max')))
    .toBeLessThan(70);

  const staleHistoryResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/stocks' && url.searchParams.has('endTime');
  });
  for (const release of [...releaseLatest, ...releaseHistory]) release();
  await (await staleHistoryResponse).finished();
  // A later, obsolete SSE frame is rejected by the same epoch boundary.
  await page.evaluate(() => {
    const streams = (
      window as unknown as { __stockEpochStreams: Array<{ emit(payload: unknown): void }> }
    ).__stockEpochStreams;
    for (const stream of streams)
      stream.emit({
        type: 'bars',
        symbol: 'MNST',
        timeframe: '1d',
        adjustmentEpoch: 0,
        replaceFrom: 1,
        candles: [{ time: 1000, open: 100, high: 101, low: 99, close: 100, volume: 1 }],
      });
  });
  await expect(canvas).toHaveAttribute('data-candle-count', '1000');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-price-scale-max')))
    .toBeLessThan(70);

  const requestsBeforePending = latestRequests;
  epoch = 2;
  latestConfirmed = false;
  const unconfirmedBootstrap = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/stocks' &&
      response.headers()['x-candle-confirmed'] === 'false',
  );
  await page.evaluate(() => {
    const streams = (
      window as unknown as { __stockEpochStreams: Array<{ emit(payload: unknown): void }> }
    ).__stockEpochStreams;
    for (const stream of streams)
      stream.emit({
        type: 'status',
        state: 'live',
        symbol: 'MNST',
        timeframe: '1d',
        adjustmentPending: true,
        adjustmentEpoch: 2,
      });
  });
  await expect.poll(() => latestRequests).toBeGreaterThan(requestsBeforePending);
  await (await unconfirmedBootstrap).finished();
  await expect(canvas).toHaveAttribute('data-candle-count', '0');

  const emitRecoveredStatus = () =>
    page.evaluate(() => {
      const streams = (
        window as unknown as { __stockEpochStreams: Array<{ emit(payload: unknown): void }> }
      ).__stockEpochStreams;
      for (const stream of streams)
        stream.emit({
          type: 'status',
          symbol: 'MNST',
          timeframe: '1d',
          state: 'live',
          adjustmentEpoch: 2,
        });
    });
  const unconfirmedRepair = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === '/api/stocks' &&
      url.searchParams.get('confirm') === 'true' &&
      response.headers()['x-candle-confirmed'] === 'false'
    );
  });
  await emitRecoveredStatus();
  await (await unconfirmedRepair).finished();
  await expect(page.getByRole('status', { name: 'Feed degraded' })).toBeVisible();
  await expect(canvas).toHaveAttribute('data-candle-count', '0');

  latestConfirmed = true;
  await emitRecoveredStatus();
  await expect(canvas).toHaveAttribute('data-candle-count', '1000');
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();
  await page.evaluate(() => {
    const streams = (
      window as unknown as { __stockEpochStreams: Array<{ emit(payload: unknown): void }> }
    ).__stockEpochStreams;
    for (const stream of streams)
      stream.emit({
        type: 'error',
        symbol: 'MNST',
        timeframe: '1d',
        adjustmentPending: true,
        adjustmentEpoch: 1,
      });
  });
  await expect(canvas).toHaveAttribute('data-candle-count', '1000');
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();
  await mkdir(testInfo.outputDir, { recursive: true });
  await page.screenshot({ path: testInfo.outputPath('epoch-corrected.png'), fullPage: true });
  await writeFile(
    testInfo.outputPath('epoch-devtools.json'),
    JSON.stringify({ runtimeExceptions, consoleErrors, stockResponses }, null, 2),
  );
  expect(runtimeExceptions).toEqual([]);
  expect(pageErrors).toEqual([]);
});
