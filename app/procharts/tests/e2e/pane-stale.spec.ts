import { expect, test, type Page } from '@playwright/test';

import {
  GUEST_LAYOUT_STORAGE_KEY,
  TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
} from './support/chart-layout-storage';
import { signInAsTestUser } from './support/session';

/**
 * The stale pane chip (DESIGN.md § Market session → `session-stale`).
 *
 * Two facts, both required: the feed has reported that it is not vouching for the pane
 * for at least one delivery grace, and the pane's newest bar is from an interval that
 * already closed. The wiring under test is the pane fold that turns the relay's `status`
 * events into a lapse stamp, and the legend reading it -- neither is reachable from a
 * unit test, because both live inside ChartWorkspace.
 *
 * The clock is Playwright's fake one, installed before the app boots so every timer the
 * app creates is under it. A lapse only crosses the grace when the clock moves, and the
 * legend's own 30s tick is what re-reads it; both are driven by `fastForward`, so no
 * assertion here waits on real time.
 */

const DAY_MS = 86_400_000;
/** Three relay polls -- `PANE_STALE_GRACE_MS` -- plus one legend tick of headroom. */
const PAST_THE_GRACE_MS = 30_000 + 31_000;
const LEGEND = '.instrument-legend-overlay';
const STALE = `${LEGEND} .instrument-legend-stale`;
// The right widget bar renders the same glyph, so every glyph assertion is scoped.
const GLYPH = (session: string) => `${LEGEND} .market-session-glyph.is-${session}`;

/**
 * 180 daily bars ending `tailAgeMs` ago.
 *
 * A daily bar closes 24h after it opens, so a tail opening more than a day ago has a
 * closed interval and one opening within the last day is still forming.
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
      paneStaleTestStreams: streams,
    });
  });
};

interface MockStream {
  readyState: number;
  url: string;
  onmessage: ((event: MessageEvent) => void) | null;
}

/**
 * Pushes one relay event into the newest open stream that subscribed `ticker`. The
 * timeframe is read off the subscription the app itself made, so the event matches the
 * pane whatever the default timeframe is.
 */
const pushRelayEvent = async (page: Page, ticker: string, event: Record<string, unknown>) => {
  await expect
    .poll(() =>
      page.evaluate(
        ({ symbol, payload }) => {
          const streams = (window as unknown as { paneStaleTestStreams: MockStream[] })
            .paneStaleTestStreams;
          const stream = streams.findLast((item) => item.readyState === 1 && item.onmessage);
          if (!stream?.onmessage) return false;
          const series = new URL(stream.url, window.location.origin).searchParams
            .getAll('series')
            .map((value) => value.split('|'))
            .find(([subscribed]) => subscribed === symbol);
          if (!series) return false;
          stream.onmessage(
            new MessageEvent('message', {
              data: JSON.stringify({ symbol, timeframe: series[1], ...payload }),
            }),
          );
          return true;
        },
        { symbol: ticker, payload: event },
      ),
    )
    .toBe(true);
};

/** The relay's per-tick liveness beat, with the lake's verdict beside it. */
const reportStatus = (page: Page, ticker: string, state: 'live' | 'degraded', tailState?: string) =>
  pushRelayEvent(page, ticker, {
    type: 'status',
    state,
    ...(tailState === undefined ? {} : { tailState }),
  });

/** The relay's error event, which drops the pane to `offline` -- the stream-deadline blip. */
const reportError = (page: Page, ticker: string) =>
  pushRelayEvent(page, ticker, {
    type: 'error',
    message: 'Canonical stock data is temporarily unavailable.',
  });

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

/**
 * Reloads the chart onto `symbol` through the saved layout. `?symbol=` only deep-links plain
 * venue symbols -- `asDeepLinkableSymbol` rejects expressions -- so an expression reaches a
 * fresh page the way a returning trader's does: from the stored active layout.
 */
const restoreSymbol = async (page: Page, symbol: string) => {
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
          activeId?: string;
          layouts?: Array<{ id: string; panes: Array<{ symbol: string }> }>;
        };
        if (!Array.isArray(snapshot.layouts)) continue;
        const layout =
          snapshot.layouts.find((item) => item.id === snapshot.activeId) ?? snapshot.layouts[0];
        if (!layout?.panes[0]) continue;
        layout.panes[0].symbol = value;
        localStorage.setItem(key, JSON.stringify(snapshot));
      }
      // The chart mirrors its symbol into `?symbol=`, and that param outranks the stored
      // layout on the next load. Clear it so the reload is a layout restore.
      window.history.replaceState(window.history.state, '', window.location.pathname);
    },
    { storageKeys: keys, value: symbol },
  );
  await page.reload();
  await expect(page.getByLabel(/ OHLC legend pane /)).toBeVisible();
};

const stubApi = async (page: Page, tailAgeMs: number) => {
  await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/stocks') {
      // Confirmed, so the bootstrap repair the app runs on subscribe succeeds and the
      // pane starts `live`. Every lapse below is then one this test injected.
      await route.fulfill({
        json: createCandles(tailAgeMs),
        headers: { 'x-candle-confirmed': 'true' },
      });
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
        json: {
          results: [{ symbol: 'STRL', name: 'Sterling Infrastructure', exchange: 'NASDAQ' }],
        },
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
  // Before boot, so the legend's freshness tick and the lapse stamps are both under it.
  await page.clock.install();
  await signInAsTestUser(page);
  await installStreamMocks(page);
  await stubApi(page, tailAgeMs);
  await page.goto('/?symbol=STOCK%3ASTRL');
  await expect(page.getByLabel(/ OHLC legend pane /)).toBeVisible();
};

/** A vouching feed, then a lapse held past the grace: the shape every lit case starts from. */
const lapsePastTheGrace = async (
  page: Page,
  ticker: string,
  state: 'live' | 'degraded',
  tailState?: string,
) => {
  await reportStatus(page, ticker, 'live');
  await expect(page.locator(STALE)).toHaveCount(0);
  await reportStatus(page, ticker, state, tailState);
  await page.clock.fastForward(PAST_THE_GRACE_MS);
};

test('the chip lights when the feed stops vouching for a closed interval, and clears when it resumes', async ({
  page,
}) => {
  // Tail opened two days ago, so its daily interval closed a day ago.
  await openChart(page, 2 * DAY_MS);

  // A vouching feed over a closed bar is a settled pane, not a stale one.
  await reportStatus(page, 'STRL', 'live');
  await expect(page.locator(STALE)).toHaveCount(0);

  // The feed reports it is not vouching. Nothing is claimed until that has held for a
  // grace: the relay's stream deadline drops every pane for a second or two, all night.
  await reportStatus(page, 'STRL', 'degraded');
  await expect(page.locator(STALE)).toHaveCount(0);

  // Only the clock moves -- no candle, no event -- and the legend's own tick reads it.
  await page.clock.fastForward(PAST_THE_GRACE_MS);
  await expect(page.locator(STALE)).toHaveText('Stale');

  // The glyph is NOT replaced: it reports the market, the chip reports the feed.
  await expect(page.locator(GLYPH('regular'))).toBeVisible();

  // It consumes the token the spec names, in both themes. The theme is switched
  // through the app's own persisted layout and a reload rather than by poking
  // `data-theme`, because the canvas palette comes from React state: an attribute
  // poke would leave a light chart under dark chrome and prove nothing.
  const byTheme: Record<string, { chip: string; warn: string }> = {};
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await lapsePastTheGrace(page, 'STRL', 'degraded');
    await expect(page.locator(STALE)).toHaveText('Stale');

    byTheme[theme] = await page.evaluate(() => {
      const chip = document.querySelector('.instrument-legend-stale')!;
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
      .screenshot({ path: `test-results/app-stale-${theme}.png` });
  }

  // Collected rather than asserted inside the loop, so a theme switch that silently
  // did nothing fails here instead of quietly asserting one theme's value twice.
  expect(byTheme.dark).toEqual({ chip: 'rgb(250, 224, 122)', warn: '#fae07a' });
  expect(byTheme.light).toEqual({ chip: 'rgb(185, 138, 18)', warn: '#b98a12' });

  // The feed resumes vouching: a single verified live tick clears it.
  await reportStatus(page, 'STRL', 'live');
  await expect(page.locator(STALE)).toHaveCount(0);
});

test('a live feed over an unverified tail is stale; deferred and verified tails are not', async ({
  page,
}) => {
  // The empty-chart outage shape: the lake's tail refresh reached upstream, which answered
  // and held no bars. The relay's `state` stays `live` on purpose -- for a delisted symbol
  // that is the correct answer, and `state` gates alerts -- so the verdict rides beside it.
  await openChart(page, 2 * DAY_MS);
  await lapsePastTheGrace(page, 'STRL', 'live', 'fresh-unverified');
  await expect(page.locator(STALE)).toHaveText('Stale');

  // A verified tail clears it.
  await reportStatus(page, 'STRL', 'live', 'fresh');
  await expect(page.locator(STALE)).toHaveCount(0);

  // A deferred read -- this replica lost the tail claim to another, which is routine --
  // says nothing about the tail and must never light it.
  await reportStatus(page, 'STRL', 'live', 'deferred');
  await page.clock.fastForward(2 * PAST_THE_GRACE_MS);
  await expect(page.locator(STALE)).toHaveCount(0);
});

test('a feed that keeps vouching is never stale, however old the bar', async ({ page }) => {
  // The thin symbol with no print, the commodity future inside the CME halt, and the
  // weekend, all at once: a closed bar on a feed that answers `live` every tick. Judged on
  // the clock and the session alone, the first cut lit this for 234 consecutive minutes.
  await openChart(page, 2 * DAY_MS);
  await reportStatus(page, 'STRL', 'live');
  for (let tick = 0; tick < 4; tick += 1) {
    await page.clock.fastForward(PAST_THE_GRACE_MS);
    await reportStatus(page, 'STRL', 'live');
  }
  await expect(page.locator(STALE)).toHaveCount(0);
});

test('a forming tail is never stale, whatever the feed says', async ({ page }) => {
  // Tail opened an hour ago, so its daily interval is still open: there is nothing to be
  // behind on yet, and a feed hiccup over a forming bar is not visible.
  await openChart(page, 3_600_000);
  await lapsePastTheGrace(page, 'STRL', 'degraded');
  await page.clock.fastForward(PAST_THE_GRACE_MS);
  await expect(page.locator(GLYPH('regular'))).toBeVisible();
  await expect(page.locator(STALE)).toHaveCount(0);
});

test('the relay stream-deadline blip never registers', async ({ page }) => {
  // MAX_STREAM_DURATION_MS closes every relay stream after 14 minutes, and the error
  // drops every stock pane to `offline` for the second or two it takes to reconnect.
  // Roughly a hundred times a night; a lapse that short is not evidence.
  await openChart(page, 2 * DAY_MS);
  await reportStatus(page, 'STRL', 'live');
  await reportError(page, 'STRL');
  await page.clock.fastForward(2_000);
  await reportStatus(page, 'STRL', 'live');
  await page.clock.fastForward(2 * PAST_THE_GRACE_MS);
  await expect(page.locator(STALE)).toHaveCount(0);
});

test('a tail that closed more than a week ago is a series that ended, not a stale one', async ({
  page,
}) => {
  // A delisted symbol answers "no bars" for ever and its chart is correct. On the wire
  // that is the outage shape, so the tail's own age is what stops the chip decorating a
  // correct chart for months.
  await openChart(page, 10 * DAY_MS);
  await lapsePastTheGrace(page, 'STRL', 'live', 'fresh-unverified');
  await page.clock.fastForward(PAST_THE_GRACE_MS);
  await expect(page.locator(STALE)).toHaveCount(0);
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
  await lapsePastTheGrace(page, 'STRL', 'degraded');
  await expect(page.locator(STALE)).toHaveText('Stale');

  await page.getByRole('button', { name: 'Bar replay' }).click();
  await expect(page.locator('.replay-bar')).toBeVisible();
  await expect(page.locator(STALE)).toHaveText('Stale');

  // Placing a start point is what cuts the series. From here the tail closed by
  // construction and says nothing about the feed, so the chip is correctly dark.
  await page.locator('.replay-bar').getByRole('button', { name: 'Select starting point' }).click();
  await page.getByRole('menuitemradio', { name: 'First available date' }).click();
  await expect(page.locator(STALE)).toHaveCount(0);

  // Leaving replay puts the live series back, and with it the report: the lapse never
  // went away, it was only not being judged.
  await page.locator('.replay-bar').getByRole('button', { name: 'Close replay' }).click();
  await page.getByRole('button', { name: 'Leave' }).click();
  await expect(page.locator('.replay-bar')).toHaveCount(0);
  await expect(page.locator(STALE)).toHaveText('Stale');
});

test('a ratio expression is never called stale', async ({ page }) => {
  // AAPL/MSFT parses to an expression, which has no feed of its own: it is never
  // subscribed to the relay and holds no socket. "Nothing vouched" is true of it by
  // construction and says nothing about its legs, so it is never judged.
  await openChart(page, 2 * DAY_MS);
  await restoreSymbol(page, 'STOCK:AAPL/STOCK:MSFT');

  // Not vacuous: the legend really rendered the expression, with the same two-day-stale
  // tail that makes a plain STOCK: pane light the chip above. The full name, because the
  // default chart's `BTC/USDT` also contains a slash.
  await expect(page.locator(`${LEGEND} .instrument-legend-title`)).toContainText(
    'STOCK:AAPL/STOCK:MSFT',
  );
  await expect(page.locator(`${LEGEND} .instrument-legend-field`).first()).toBeVisible();

  // And no relay stream exists to report anything for it.
  const subscribed = await page.evaluate(() =>
    (
      window as unknown as { paneStaleTestStreams: Array<{ url: string }> }
    ).paneStaleTestStreams.some(
      (s) => new URL(s.url, window.location.origin).searchParams.getAll('series').length > 0,
    ),
  );
  expect(subscribed).toBe(false);

  await page.clock.fastForward(2 * PAST_THE_GRACE_MS);
  await expect(page.locator(STALE)).toHaveCount(0);
});
