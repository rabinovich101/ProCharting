import { expect, test, type Page } from '@playwright/test';
import { signInAsTestUser } from './support/session';

/**
 * A drawing must sit on the same levels no matter which timeframe you view it from.
 *
 * The chart's x axis is a logical bar index, so closed sessions never become slots. That
 * makes a bar advance far more wall clock than its nominal interval — with weekday-only
 * sessions a 1d bar really steps 33.6h and a 4h bar 16.8h, not 24h/4h. Anything anchored
 * outside the loaded candle range has to be extrapolated at that measured rate; using the
 * nominal interval instead stretches the projection by a different factor per timeframe
 * (x1.4 on 1d against x4.2 on 4h) and drags the anchor off its levels.
 *
 * `createMockKlines` in signed-out-auth.spec.ts emits continuous 1-minute bars, where
 * measured and nominal rates are identical and this bug cannot fire, so these fixtures are
 * session-gapped on purpose.
 */

const HOUR_MS = 3_600_000;
const SESSION_COUNT = 120;
/** 4h buckets that overlap a 13:30-20:00 session: 12:00 and 16:00 UTC. */
const BARS_PER_SESSION_4H = 2;

/** Weekday-only session opens, so the series carries real overnight and weekend gaps. */
const createSessionOpens = () => {
  const opens: number[] = [];
  let cursor = Date.UTC(2026, 0, 5); // a Monday

  while (opens.length < SESSION_COUNT) {
    const weekday = new Date(cursor).getUTCDay();
    if (weekday >= 1 && weekday <= 5) opens.push(cursor);
    cursor += 24 * HOUR_MS;
  }

  return opens;
};

const SESSION_OPENS = createSessionOpens();

const toKline = (time: number, seed: number) => {
  const open = 100 + Math.sin(seed / 9) * 6 + seed * 0.05;
  const close = open + Math.cos(seed / 4) * 1.5;

  return [
    time,
    open.toFixed(2),
    (Math.max(open, close) + 1).toFixed(2),
    (Math.min(open, close) - 1).toFixed(2),
    close.toFixed(2),
    (12_000 + seed * 25).toFixed(2),
  ];
};

/** One bar per session, stamped at the session open like a real daily equity bar. */
const createDailyKlines = () => SESSION_OPENS.map((open, index) => toKline(open + 13.5 * HOUR_MS, index));

/** Two bars per session, on the UTC-epoch 4h grid the stocks API aggregates onto. */
const createFourHourKlines = () =>
  SESSION_OPENS.flatMap((open, index) => [
    toKline(open + 12 * HOUR_MS, index * 2),
    toKline(open + 16 * HOUR_MS, index * 2 + 1),
  ]);

const DAILY_KLINES = createDailyKlines();
const FOUR_HOUR_KLINES = createFourHourKlines();
const LAST_DAILY_INDEX = DAILY_KLINES.length - 1;
const LAST_FOUR_HOUR_INDEX = FOUR_HOUR_KLINES.length - 1;

/**
 * The measured session rate of the daily series — ground truth about the fixture, derived
 * here rather than borrowed from the app, so the test still fails if the app's own rate is
 * wrong.
 */
const DAILY_SPACING_MS =
  (Number(DAILY_KLINES[LAST_DAILY_INDEX][0]) - Number(DAILY_KLINES[0][0])) / LAST_DAILY_INDEX;

const FUTURE_SESSIONS = 10;
const IN_RANGE_SESSION = 60;

const IN_RANGE_ANCHOR_TIME = Number(DAILY_KLINES[IN_RANGE_SESSION][0]);
const FUTURE_ANCHOR_TIME =
  Number(DAILY_KLINES[LAST_DAILY_INDEX][0]) + FUTURE_SESSIONS * DAILY_SPACING_MS;

const installGappedMarketMocks = async (page: Page) => {
  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readyState = MockWebSocket.CONNECTING;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }, 0);
      }

      addEventListener() {}
      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new Event('close'));
      }
      removeEventListener() {}
      send() {}
    }

    Object.assign(window, { WebSocket: MockWebSocket });
  });

  await page.route(
    (url) => url.pathname === '/api/binance/tickers',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify({ tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] }),
        contentType: 'application/json',
        status: 200,
      });
    }
  );

  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      const interval = new URL(route.request().url()).searchParams.get('interval');
      await route.fulfill({
        body: JSON.stringify(interval === '4h' ? FOUR_HOUR_KLINES : DAILY_KLINES),
        contentType: 'application/json',
        status: 200,
      });
    }
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

const seedTrendLine = async (page: Page) => {
  await page.addInitScript(
    ([inRangeTime, futureTime, inRangeIndex, futureIndex]) => {
      window.localStorage.setItem(
        'procharting.drawings',
        JSON.stringify([
          {
            id: 'cross-timeframe-line',
            kind: 'trend-line',
            paneIndex: 0,
            symbol: 'BTCUSDT',
            anchors: [
              { logicalIndex: inRangeIndex, price: 103.5, time: inRangeTime },
              { logicalIndex: futureIndex, price: 118.25, time: futureTime },
            ],
            createdAt: 1_767_571_200_000,
            updatedAt: 1_767_571_200_000,
          },
        ])
      );
    },
    [IN_RANGE_ANCHOR_TIME, FUTURE_ANCHOR_TIME, IN_RANGE_SESSION, LAST_DAILY_INDEX + FUTURE_SESSIONS] as const
  );
};

/** The trailing `index,price` pairs of `data-selected-drawing`. */
const readSelectedAnchors = async (page: Page) => {
  const label = await page.locator('canvas.chart-canvas').first().getAttribute('data-selected-drawing');
  expect(label, 'the seeded drawing should be selected').toBeTruthy();

  const pairs = label!
    .split('|')
    .filter((entry) => /^-?\d+\.\d{2},-?\d+\.\d{2}$/.test(entry))
    .map((entry) => {
      const [index, price] = entry.split(',');
      return { logicalIndex: Number(index), price };
    });

  expect(pairs).toHaveLength(2);
  return pairs;
};

test.describe('drawing anchors across timeframes', () => {
  test('holds the same session offsets on 1d and 4h', async ({ page }) => {
    await installGappedMarketMocks(page);
    await signInAsTestUser(page);
    await seedTrendLine(page);

    await page.goto('/');
    await expect(page.locator('canvas.chart-canvas')).toHaveAttribute(
      'aria-label',
      'BTC/USDT 1d chart pane 1'
    );
    await expect(page.locator('canvas.chart-canvas')).toHaveAttribute('data-drawings-count', '1');

    // Selection is what exposes the re-projected index; the object tree is the stable
    // non-geometric way in, since clicking the line itself needs the projection under test.
    await page.getByRole('button', { name: 'Object tree and data window' }).click();
    await page.locator('.wb-tree-row.wb-tree-drawing').first().click();

    const dailyAnchors = await readSelectedAnchors(page);

    await page.getByRole('button', { name: 'Timeframe' }).click();
    await page.locator('#timeframe-menu [data-menu-value="4h"]').click();
    await expect(page.locator('canvas.chart-canvas')).toHaveAttribute(
      'aria-label',
      'BTC/USDT 4h chart pane 1'
    );

    const fourHourAnchors = await readSelectedAnchors(page);

    // Price is absolute, so it must survive the switch untouched.
    expect(fourHourAnchors.map((anchor) => anchor.price)).toEqual(
      dailyAnchors.map((anchor) => anchor.price)
    );

    const dailySessions = dailyAnchors.map((anchor) => anchor.logicalIndex - LAST_DAILY_INDEX);
    const fourHourSessions = fourHourAnchors.map(
      (anchor) => (anchor.logicalIndex - LAST_FOUR_HOUR_INDEX) / BARS_PER_SESSION_4H
    );

    // The headline property, and the regression: the future anchor used to be extrapolated
    // ~4.2x too far out on 4h against ~1.4x on 1d, landing at +41.7 sessions against +13.9.
    // Tolerance is half a session — a daily bar is stamped at 13:30 and so falls inside the
    // 12:00 4h bucket, an inherent sub-bar offset between the two grids.
    expect(Math.abs(fourHourSessions[1] - dailySessions[1])).toBeLessThan(0.5);
    expect(Math.abs(fourHourSessions[0] - dailySessions[0])).toBeLessThan(0.5);

    // Both must also sit where the anchor was actually placed, not merely agree with each other.
    expect(dailySessions[1]).toBeCloseTo(FUTURE_SESSIONS, 1);
    expect(fourHourSessions[1]).toBeCloseTo(FUTURE_SESSIONS, 0);
  });
});
