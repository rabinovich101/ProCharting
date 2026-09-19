import { expect, test, type Page } from '@playwright/test';

import { GUEST_LAYOUT_STORAGE_KEY, TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import { signInAsTestUser } from './support/session';

/**
 * The delayed pane chip (DESIGN.md § Market session → `session-delayed`).
 *
 * The state it reports is the opening-bell one: the market is open and the pane is
 * still painting the previous session's bar. Two things are worth holding still —
 * that it lights when the tail is a closed interval, and that it stays dark when the
 * tail is the interval in progress, because a badge that is always on says nothing.
 *
 * Both cases run against the *real* wall clock rather than a mocked one: the bar
 * times are chosen relative to `Date.now()`, so the assertion is about the same
 * arithmetic the app does and cannot be satisfied by a frozen clock.
 */

const DAY_MS = 86_400_000;
const LEGEND = '.instrument-legend-overlay';
const DELAYED = `${LEGEND} .instrument-legend-delayed`;
// The right widget bar renders the same glyph, so every glyph assertion is scoped.
const GLYPH = (session: string) => `${LEGEND} .market-session-glyph.is-${session}`;

/**
 * 180 daily bars ending `lastClose` ms from now.
 *
 * A daily bar closes 24h after it opens, so a tail opening more than a day ago has a
 * closed interval (the delayed case) and one opening within the last day is still
 * forming (the live case).
 */
const createCandles = (tailAgeMs: number) => {
  const lastTime = Date.now() - tailAgeMs;
  return Array.from({ length: 180 }, (_, index) => {
    const value = index === 179 ? 482.67 : 280 + index * 0.15;
    return [lastTime - (179 - index) * DAY_MS, value - 1, value + 2, value - 2, value, 100_000];
  });
};

const installStreamMocks = async (page: Page) => {
  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly OPEN = 1;
      readyState = 0;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        window.setTimeout(() => {
          this.readyState = 1;
          this.onopen?.(new Event('open'));
        }, 0);
      }
      addEventListener() {}
      removeEventListener() {}
      send() {}
      close() {
        this.readyState = 3;
      }
    }

    const streams: MockEventSource[] = [];
    class MockEventSource extends EventTarget {
      readyState = 0;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
        streams.push(this);
        window.setTimeout(() => {
          this.readyState = 1;
          const event = new Event('open');
          this.onopen?.(event);
          this.dispatchEvent(event);
        }, 0);
      }
      close() {
        this.readyState = 2;
      }
    }

    Object.assign(window, {
      EventSource: MockEventSource,
      WebSocket: MockWebSocket,
      paneDelayedTestStreams: streams,
    });
  });
};

/** Pushes the relay's `session` event, which is the only thing that sets `stockSessions`. */
const reportSession = async (page: Page, ticker: string, session: string) => {
  await expect
    .poll(() =>
      page.evaluate(
        ({ symbol, value }) => {
          const streams = (
            window as unknown as {
              paneDelayedTestStreams: Array<{
                readyState: number;
                onmessage: ((event: MessageEvent) => void) | null;
              }>;
            }
          ).paneDelayedTestStreams;
          const stream = streams.findLast((item) => item.readyState === 1 && item.onmessage);
          if (!stream?.onmessage) return false;
          stream.onmessage(
            new MessageEvent('message', {
              data: JSON.stringify({ type: 'session', symbol, session: value }),
            }),
          );
          return true;
        },
        { symbol: ticker, value: session },
      ),
    )
    .toBe(true);
};

/** Switches the app's real theme: persisted layout + reload, as the app itself does. */
const setTheme = async (page: Page, theme: 'dark' | 'light') => {
  const keys = [GUEST_LAYOUT_STORAGE_KEY, TEST_ACCOUNT_LAYOUT_STORAGE_KEY];
  await expect
    .poll(() =>
      page.evaluate(
        (storageKeys) =>
          storageKeys.some((key) => {
            const snapshot = JSON.parse(localStorage.getItem(key) ?? '{}');
            return Array.isArray(snapshot.layouts) && snapshot.layouts.length > 0;
          }),
        keys,
      ),
    )
    .toBe(true);
  await page.evaluate(
    ({ storageKeys, value }) => {
      for (const key of storageKeys) {
        const snapshot = JSON.parse(localStorage.getItem(key) ?? '{}') as {
          layouts?: Array<{ theme: string }>;
        };
        if (!Array.isArray(snapshot.layouts)) continue;
        for (const layout of snapshot.layouts) layout.theme = value;
        localStorage.setItem(key, JSON.stringify(snapshot));
      }
    },
    { storageKeys: keys, value: theme },
  );
  await page.reload();
  await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', theme);
};

const stubApi = async (page: Page, tailAgeMs: number) => {
  await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/stocks') {
      await route.fulfill({ json: createCandles(tailAgeMs) });
      return;
    }
    if (url.pathname === '/api/indicators') {
      await route.fulfill({ json: { indicators: [] } });
      return;
    }
    if (url.pathname === '/api/stocks/snapshots' || url.pathname.endsWith('/tickers')) {
      await route.fulfill({ json: { tickers: [] } });
      return;
    }
    if (url.pathname === '/api/stocks/search' || url.pathname === '/api/symbols/search') {
      await route.fulfill({
        json: { results: [{ symbol: 'STRL', name: 'Sterling Infrastructure', exchange: 'NASDAQ' }] },
      });
      return;
    }
    if (url.pathname === '/api/asset-details' || url.pathname.startsWith('/api/finnhub/')) {
      await route.fulfill({ json: {} });
      return;
    }
    await route.fallback();
  });
  await page.route('https://www.googletagmanager.com/**', (route) =>
    route.fulfill({ body: '', contentType: 'application/javascript' }),
  );
  await page.route('https://static.cloudflareinsights.com/**', (route) =>
    route.fulfill({ body: '', contentType: 'application/javascript' }),
  );
};

const openChart = async (page: Page, tailAgeMs: number) => {
  await signInAsTestUser(page);
  await installStreamMocks(page);
  await stubApi(page, tailAgeMs);
  await page.goto('/?symbol=STOCK%3ASTRL');
  await expect(page.getByLabel(/ OHLC legend pane /)).toBeVisible();
};

test('the chip lights when an open market is painting a closed interval', async ({ page }) => {
  // Tail opened two days ago, so its daily interval closed a day ago.
  await openChart(page, 2 * DAY_MS);

  // Before the relay answers there is no reported session, so nothing is claimed.
  await expect(page.locator(DELAYED)).toHaveCount(0);

  await reportSession(page, 'STRL', 'regular');
  await expect(page.locator(DELAYED)).toHaveText('Delayed');

  // The glyph is NOT replaced: the market really is open, and the chip is the
  // second, orthogonal fact.
  await expect(page.locator(GLYPH('regular'))).toBeVisible();

  // It consumes the token the spec names, in both themes. The theme is switched
  // through the app's own persisted layout and a reload rather than by poking
  // `data-theme`, because the canvas palette comes from React state: an attribute
  // poke would leave a light chart under dark chrome and prove nothing.
  const byTheme: Record<string, { chip: string; warn: string }> = {};
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await reportSession(page, 'STRL', 'regular');
    await expect(page.locator(DELAYED)).toHaveText('Delayed');

    byTheme[theme] = await page.evaluate(() => {
      const chip = document.querySelector('.instrument-legend-delayed')!;
      const host = chip.closest('.chart-terminal') ?? document.documentElement;
      return {
        chip: getComputedStyle(chip).color,
        warn: getComputedStyle(host).getPropertyValue('--warn').trim(),
      };
    });
    // The pane, not the overlay: the legend is transparent by design (the canvas is
    // its fill), so an overlay-only capture would show ink on nothing.
    await page
      .locator('.chart-pane-row')
      .first()
      .screenshot({ path: `test-results/app-delayed-${theme}.png` });
  }

  // Collected rather than asserted inside the loop, so a theme switch that silently
  // did nothing fails here instead of quietly asserting one theme's value twice.
  expect(byTheme.dark).toEqual({ chip: 'rgb(250, 224, 122)', warn: '#fae07a' });
  expect(byTheme.light).toEqual({ chip: 'rgb(185, 138, 18)', warn: '#b98a12' });
});

test('the chip stays dark while the tail is the interval in progress', async ({ page }) => {
  // Tail opened an hour ago, so its daily interval is still open.
  await openChart(page, 3_600_000);
  await reportSession(page, 'STRL', 'regular');

  await expect(page.locator(GLYPH('regular'))).toBeVisible();
  await expect(page.locator(DELAYED)).toHaveCount(0);
});

test('a pane inside the delivery grace is not delayed', async ({ page }) => {
  // Tail closed ten seconds ago -- one relay poll's worth of lateness. Stock bars
  // arrive on the /api/stocks/stream poll, so this is the ordinary top-of-interval
  // state, not a fault. Without the grace the chip would blink once a minute on
  // every 1m stock chart, which costs exactly the signal it exists to carry.
  await openChart(page, DAY_MS + 10_000);
  await reportSession(page, 'STRL', 'regular');

  await expect(page.locator(GLYPH('regular'))).toBeVisible();
  await expect(page.locator(DELAYED)).toHaveCount(0);
});

test('an armed replay does not hide the chip; a placed cursor does', async ({ page }) => {
  // The guard is `isReplayTruncating`, not "the replay toolbar is open", and only an e2e
  // can hold that apart: the predicate's two callers are the `displayPanes` memo and this
  // legend, both inside ChartWorkspace. Opening replay arms the picker and leaves the pane
  // painting the LIVE series -- `createReplayState()` starts there and a trader can sit in
  // it -- so a genuinely stale feed is still news. Keyed off `replay !== null` the chip went
  // dark the instant the toolbar appeared, which is the reporting failure, not a false
  // alarm.
  await openChart(page, 2 * DAY_MS);
  await reportSession(page, 'STRL', 'regular');
  await expect(page.locator(DELAYED)).toHaveText('Delayed');

  await page.getByRole('button', { name: 'Bar replay' }).click();
  await expect(page.locator('.replay-bar')).toBeVisible();
  await expect(page.locator(DELAYED)).toHaveText('Delayed');

  // Placing a start point is what cuts the series. From here the tail closed by
  // construction and says nothing about the feed, so the chip is correctly dark.
  await page.locator('.replay-bar').getByRole('button', { name: 'Select starting point' }).click();
  await page.getByRole('menuitemradio', { name: 'First available date' }).click();
  await expect(page.locator(DELAYED)).toHaveCount(0);

  // Leaving replay puts the live series back, and with it the report.
  await page.locator('.replay-bar').getByRole('button', { name: 'Close replay' }).click();
  await page.getByRole('button', { name: 'Leave' }).click();
  await expect(page.locator('.replay-bar')).toHaveCount(0);
  await reportSession(page, 'STRL', 'regular');
  await expect(page.locator(DELAYED)).toHaveText('Delayed');
});

test('a ratio expression is never called delayed', async ({ page }) => {
  // AAPL/MSFT parses to an expression, which is neither a Yahoo venue nor a
  // continuous one: it is never subscribed to the session relay, yet its legs keep
  // equity hours. Treating "not a stock" as "always open" lit the chip every night
  // and all weekend on every ratio chart.
  await signInAsTestUser(page);
  await installStreamMocks(page);
  await stubApi(page, 2 * DAY_MS);
  await page.goto('/?symbol=AAPL%2FMSFT');
  await expect(page.getByLabel(/ OHLC legend pane /)).toBeVisible();

  // Not vacuous: the legend really rendered, with the same two-day-stale tail that
  // makes a plain STOCK: pane light the chip in the first test above.
  await expect(page.locator(`${LEGEND} .instrument-legend-title`)).toContainText('/');
  await expect(page.locator(`${LEGEND} .instrument-legend-field`).first()).toBeVisible();

  // And no relay stream exists to report a session for it — which is precisely why
  // "not a Yahoo venue" could never have meant "continuously traded".
  const subscribed = await page.evaluate(() =>
    (window as unknown as { paneDelayedTestStreams: Array<{ url: string }> }).paneDelayedTestStreams
      .some((s) => new URL(s.url, window.location.origin).searchParams.getAll('series').length > 0),
  );
  expect(subscribed).toBe(false);

  await expect(page.locator(DELAYED)).toHaveCount(0);
});

test('a closed market with a settled tail is not delayed', async ({ page }) => {
  // The weekend case: the same stale tail as the first test, but nothing is
  // expected to tick, so a settled tail is the correct picture rather than a fault.
  await openChart(page, 2 * DAY_MS);
  await reportSession(page, 'STRL', 'closed');

  await expect(page.locator(GLYPH('closed'))).toBeVisible();
  await expect(page.locator(DELAYED)).toHaveCount(0);
});
