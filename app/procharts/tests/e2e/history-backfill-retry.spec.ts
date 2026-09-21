import { expect, test, type Page } from '@playwright/test';

import { E2E_BASE_URL } from './support/session';

/**
 * History paging must not hammer a failing feed, and must not give up on one empty page.
 *
 * The paging effect re-arms on every `chartPanes` change, which in a live session the quote
 * poll and the cursor both produce continuously. Before the retry floor, a failed page was
 * marked retryable with no delay, so the next render re-issued it -- against `/api/stocks`,
 * where a cold page can hold the request for the full 14s client timeout before failing.
 * And a single empty page set `exhausted`, which is never cleared for the session: a lake
 * window that had not been backfilled yet answers zero rows, and that was indistinguishable
 * from a real end of data.
 *
 * Both are driven here through the opening load returning fewer bars than the pane requires,
 * which puts the effect in `belowRequiredDepth` and makes it page without a gesture.
 */

/** Short enough that the pane is below its required depth and pages immediately. */
const OPENING_BARS = 120;
const HISTORY_BARS = 120;

const createMockKlines = (count: number, endTime?: number) => {
  const step = 60_000;
  const last = endTime ?? Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: count }, (_unused, index) => {
    const time = last - (count - index) * step;
    const open = 100 + Math.sin(index / 8) * 6;
    const close = open + Math.cos(index / 5) * 2;

    return [
      time,
      open.toFixed(2),
      (Math.max(open, close) + 1.25).toFixed(2),
      (Math.min(open, close) - 1.1).toFixed(2),
      close.toFixed(2),
      (15_000 + index * 35).toFixed(2),
    ];
  });
};

type HistoryReply = (attempt: number, endTime: number) => { status: number; body: unknown };

const installChartMocks = async (page: Page, historyReply: HistoryReply, historyTimes: number[]) => {
  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readyState = MockWebSocket.OPEN;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {}

      addEventListener() {}
      close() {}
      removeEventListener() {}
      send() {}
    }

    Object.assign(window, { WebSocket: MockWebSocket });
  });

  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      const url = new URL(route.request().url());
      const endTimeParam = url.searchParams.get('endTime');

      if (endTimeParam === null) {
        await route.fulfill({
          body: JSON.stringify(createMockKlines(OPENING_BARS)),
          contentType: 'application/json',
          status: 200,
        });
        return;
      }

      historyTimes.push(Date.now());
      const { status, body } = historyReply(historyTimes.length, Number(endTimeParam));
      await route.fulfill({
        body: JSON.stringify(body),
        contentType: 'application/json',
        status,
      });
    },
  );

  for (const pathname of ['/api/binance/tickers', '/api/indicators']) {
    await page.route(
      (url) => url.pathname === pathname,
      async (route) => {
        const body = pathname.endsWith('tickers')
          ? { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] }
          : { indicators: [] };
        await route.fulfill({ body: JSON.stringify(body), contentType: 'application/json', status: 200 });
      },
    );
  }

  await page.route(
    (url) => url.pathname.startsWith('/rest/v1/'),
    async (route) => {
      await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
    },
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

const openChart = async (page: Page) => {
  await page.goto(`${E2E_BASE_URL}/?symbol=BINANCE:BTCUSDT`);
  await expect(page.locator('canvas[data-price-scale-min]').first()).toBeVisible();
};

const readLoadedCandles = async (page: Page) =>
  page
    .locator('canvas[data-price-scale-min]')
    .first()
    .evaluate((element) => Number((element as HTMLCanvasElement).dataset.loadedCandles));

/**
 * Keep React re-rendering the pane, which is what re-arms the paging effect.
 *
 * A live session gets this free from the quote poll; here the cursor supplies it, which is
 * also the realistic case -- a trader waiting on a blank chart is moving the mouse.
 */
const churnRenders = async (page: Page, durationMs: number, until?: () => boolean) => {
  const canvas = page.locator('canvas[data-price-scale-min]').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('chart canvas has no layout box');

  const deadline = Date.now() + durationMs;
  let step = 0;
  while (Date.now() < deadline) {
    if (until?.()) return;
    await page.mouse.move(box.x + 60 + (step % 40) * 4, box.y + box.height / 2);
    step += 1;
    await page.waitForTimeout(100);
  }
};

test('a failing history page backs off instead of re-issuing on every render', async ({ page }) => {
  const historyTimes: number[] = [];
  await installChartMocks(page, () => ({ status: 500, body: { error: 'upstream unavailable' } }), historyTimes);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);

  await churnRenders(page, 12_000);

  // The floor is 2s, doubling: attempts land at roughly 0s, 2s, 6s and 14s, so a 12s window
  // admits about four. Measured against the unfloored version, the gaps were ~0.94s and did
  // not grow -- the cadence there is set by how fast the failure returns, which against a
  // cold `/api/stocks` page is the full client timeout, repeated for as long as the pane
  // re-renders.
  expect(historyTimes.length).toBeGreaterThanOrEqual(1);
  expect(historyTimes.length).toBeLessThanOrEqual(6);

  // Every gap after the first attempt must respect the base floor.
  const gaps = historyTimes.slice(1).map((time, index) => time - historyTimes[index]!);
  for (const gap of gaps) {
    expect(gap).toBeGreaterThanOrEqual(1_800);
  }
});

test('one empty history page is retried rather than ending history for the session', async ({ page }) => {
  const historyTimes: number[] = [];
  await installChartMocks(
    page,
    // First page empty, as a lake window that has not been backfilled yet answers; the feed
    // does hold older bars and says so on the next attempt.
    // The page must be anchored to the requested endTime, or every bar it returns is one
    // the pane already holds and the client discards the lot as "nothing older".
    (attempt, endTime) => ({
      status: 200,
      body: attempt === 1 ? [] : createMockKlines(HISTORY_BARS, endTime),
    }),
    historyTimes,
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);

  // Stop as soon as the retry has landed; the dev server's first compile makes a fixed
  // window an unreliable clock.
  await churnRenders(page, 25_000, () => historyTimes.length >= 2);

  expect(historyTimes.length).toBeGreaterThanOrEqual(2);
  // The retry landed and its bars were prepended, so the pane grew past the opening load.
  expect(await readLoadedCandles(page)).toBeGreaterThan(OPENING_BARS);
});

test('a feed that is genuinely empty stops being asked', async ({ page }) => {
  const historyTimes: number[] = [];
  await installChartMocks(page, () => ({ status: 200, body: [] }), historyTimes);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);

  await churnRenders(page, 12_000);

  // Two consecutive empty pages is the exhaustion call; nothing may be asked after that.
  expect(historyTimes.length).toBe(2);
  expect(await readLoadedCandles(page)).toBe(OPENING_BARS);
});
