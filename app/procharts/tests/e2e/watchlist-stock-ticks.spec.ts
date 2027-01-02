import { expect, test, type Page } from '@playwright/test';
import { signInAsTestUser } from './support/session';

/**
 * Stock rows tick from `/api/stocks/ticks` on top of the 5s snapshot poll. The relay is played by
 * a fake response body, so the run needs neither Yahoo nor an open market, nor the server switch
 * that keeps the real feed off.
 */
const DAY_MS = 86_400_000;
const AAPL = '[data-watchlist-symbol="STOCK:AAPL"]';
const MSFT = '[data-watchlist-symbol="STOCK:MSFT"]';

interface Ticker {
  lastPrice: number;
  session: 'regular' | 'post';
  extendedChangePercent?: number;
  // Stated where the day matters; otherwise the fixture fills them in.
  quoteTime?: number;
  asOf?: number;
  previousClose?: number;
  priceChange?: number;
  priceChangePercent?: number;
}

interface TickRelay {
  requests: Array<{ url: string; authorization: string | null }>;
  send: (text: string) => void;
}

const STOCKS = ['STOCK:AAPL', 'STOCK:MSFT'];

const openWatchlist = async (page: Page, { stocks = STOCKS, hasTicks = true } = {}) => {
  const quotes: Record<string, Ticker> = {
    AAPL: { lastPrice: 337.33, session: 'regular' },
    MSFT: { lastPrice: 500, session: 'post', extendedChangePercent: 0.1 },
  };
  let revision = 0;
  let isDown = false;
  await page.addInitScript((symbols) => {
    const relay: TickRelay = { requests: [], send: () => {} };
    Object.assign(window, { tickRelay: relay });
    const originalFetch = window.fetch;
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith('/api/stocks/ticks')) return originalFetch(input, init);
      relay.requests.push({ url, authorization: new Headers(init?.headers).get('authorization') });
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          relay.send = (text) => controller.enqueue(encoder.encode(text));
        },
      });
      return Promise.resolve(new Response(body));
    };
    localStorage.setItem(
      'procharting:watchlist-lists:v1',
      JSON.stringify([
        {
          id: 'wl-1',
          name: 'Watchlist',
          shared: false,
          createdAt: 1,
          updatedAt: 1,
          sections: [
            {
              id: 'sec-1',
              name: 'Stocks',
              collapsed: false,
              symbols,
            },
          ],
        },
      ]),
    );
    localStorage.setItem('procharting:watchlist-active:v1', 'wl-1');
  }, stocks);
  await page.route(
    (url) => url.pathname === '/api/stocks/snapshots',
    (route) => {
      if (isDown) return route.fulfill({ status: 502, json: { error: { code: 'UNAVAILABLE' } } });
      // The real route answers no more than 50.
      const symbols = new URL(route.request().url()).searchParams
        .get('symbols')!
        .split(',')
        .slice(0, 50);
      return route.fulfill({
        json: {
          revision,
          ticks: hasTicks,
          tickers: symbols.map((symbol) => {
            const { lastPrice, ...rest } = quotes[symbol] ?? { lastPrice: 100, session: 'regular' };
            const previousClose = symbol === 'AAPL' ? 330 : 490;
            return {
              symbol,
              lastPrice,
              previousClose,
              previousCloseTime: null,
              quoteTime: Date.now() - 20_000,
              priceChange: lastPrice - previousClose,
              priceChangePercent: ((lastPrice - previousClose) / previousClose) * 100,
              highPrice: 600,
              lowPrice: 300,
              volume: 1_000,
              quoteVolume: 300_000,
              ...rest,
            };
          }),
        },
      });
    },
  );
  // AAPL is on the chart too: its forming bar is the price the 10s relay last brought.
  await page.route(
    (url) => url.pathname === '/api/stocks',
    (route) =>
      route.fulfill({
        headers: { 'x-candle-confirmed': 'true' },
        json: new URL(route.request().url()).searchParams.has('endTime')
          ? []
          : Array.from({ length: 180 }, (_, index) => {
              const time = Math.floor(Date.now() / DAY_MS) * DAY_MS - (179 - index) * DAY_MS;
              return [time, 336, 340, 335, 337.33, 100_000];
            }),
      }),
  );
  await signInAsTestUser(page);
  await page.goto('/?symbol=STOCK:AAPL');
  await expect(page.locator(`${AAPL} .wb-col-last`)).toHaveText('337.33');
  // AAPL's price can come from its chart; this row proves the list's first poll is in.
  const secondRow = stocks.includes('STOCK:MSFT') ? MSFT : null;
  if (secondRow) {
    await expect(page.locator(`${secondRow} .wb-col-last`)).toHaveText(
      quotes.MSFT!.lastPrice.toFixed(2),
    );
  }

  const readRequests = () =>
    page.evaluate(() => (window as unknown as { tickRelay: TickRelay }).tickRelay.requests);
  if (hasTicks) await expect.poll(async () => (await readRequests()).length).toBe(1);

  return {
    quotes,
    readRequests,
    /** From here on every snapshot request fails. */
    breakPolls: () => {
      isDown = true;
    },
    /**
     * Waits for a list answer made after this call, not one already on its way: the poll comes
     * every 5s, which is as long as an assertion waits.
     */
    nextAnswer: () => {
      revision += 1;
      const expected = revision;
      return page.waitForResponse(
        async (response) => {
          const url = new URL(response.url());
          if (url.pathname !== '/api/stocks/snapshots') return false;
          if (!url.searchParams.get('symbols')!.includes(',')) return false;
          return ((await response.json()) as { revision: number }).revision === expected;
        },
        { timeout: 15_000 },
      );
    },
    send: (symbol: string, price: number, session: 'pre' | 'regular' | 'post', ageMs = 0) =>
      page.evaluate(
        ({ ageMs: age, ...tick }) =>
          (window as unknown as { tickRelay: TickRelay }).tickRelay.send(
            `data: ${JSON.stringify({ ticks: [{ ...tick, time: Date.now() - age }] })}\n\n`,
          ),
        { symbol, price, session, ageMs },
      ),
  };
};

test('a stock trade moves Last, its change and the coloured digits, on the charted row too', async ({
  page,
}) => {
  const { send, readRequests } = await openWatchlist(page);
  expect(await readRequests()).toEqual([
    { url: '/api/stocks/ticks?symbols=AAPL%2CMSFT', authorization: 'Bearer e2e-access-token' },
  ]);

  await send('AAPL', 337.35, 'regular');
  const last = page.locator(`${AAPL} .wb-col-last .price-flash`);
  await expect(last).toHaveText('337.35');
  await expect(last).toHaveClass(/is-up/);
  await expect(last.locator('.price-flash-tail')).toHaveText('5');
  // 7.35 over the 330 official previous close.
  await expect(page.locator(`${AAPL} .wb-col-chg`)).toHaveText('7.35');
  await expect(page.locator(`${AAPL} .wb-col-chgpct`)).toHaveText('2.23%');
  await expect(page.locator('.wb-details-price')).toContainText('337.35');

  await send('AAPL', 300, 'regular', 5_000);
  await send('AAPL', 329, 'regular');
  await expect(last).toHaveText('329.00');
  await expect(last).toHaveClass(/is-down/);
  await expect(page.locator(`${AAPL} .wb-col-chgpct`)).toHaveText('−0.30%');
});

test('a post-market trade moves the extended change and leaves Last alone', async ({ page }) => {
  const { nextAnswer, send } = await openWatchlist(page);
  await page.click('.wb-watchlist-settings-anchor button[aria-label="Settings"]');
  await page.getByRole('checkbox', { name: 'Ext. hours change %' }).click();
  await page.locator('.wb-menu-scrim').click();
  await expect(page.locator(`${MSFT} .wb-col-extpct`)).toHaveText('0.10%');

  await send('MSFT', 505, 'post');
  await expect(page.locator(`${MSFT} .wb-col-extpct`)).toHaveText('1.00%');
  await expect(page.locator(`${MSFT} .wb-col-last`)).toHaveText('500.00');
  await expect(page.locator(`${MSFT} .wb-col-chgpct`)).toHaveText('2.04%');

  await send('MSFT', 510, 'regular');
  await nextAnswer();
  await expect(page.locator(`${MSFT} .wb-col-last`)).toHaveText('500.00');
});

test('an older poll answer does not pull a tick back, and the poll moves a silent stream', async ({
  page,
}) => {
  const { nextAnswer, quotes, send } = await openWatchlist(page);
  await send('AAPL', 338, 'regular');
  const last = page.locator(`${AAPL} .wb-col-last`);
  await expect(last).toHaveText('338.00');
  await nextAnswer();
  await page.waitForTimeout(300);
  await expect(last).toHaveText('338.00');

  quotes.MSFT!.lastPrice = 501;
  await nextAnswer();
  await expect(page.locator(`${MSFT} .wb-col-last`)).toHaveText('501.00');
});

test('without the feed the rows follow the poll and no stream is asked for', async ({ page }) => {
  const { nextAnswer, quotes, readRequests } = await openWatchlist(page, { hasTicks: false });
  quotes.MSFT!.lastPrice = 502;
  await nextAnswer();
  await expect(page.locator(`${MSFT} .wb-col-last`)).toHaveText('502.00');
  expect(await readRequests()).toEqual([]);
});

test("without the feed a lagging provider does not bring back yesterday's figures", async ({
  page,
}) => {
  test.setTimeout(60_000);
  // Virtual time: the provider lags for longer than a held snapshot lasts (2 min).
  await page.clock.install();
  const { nextAnswer, quotes, readRequests } = await openWatchlist(page, { hasTicks: false });
  const tradedAt = Date.now();
  const last = page.locator(`${MSFT} .wb-col-last`);
  const changePercent = page.locator(`${MSFT} .wb-col-chgpct`);
  const answerWith = async (ticker: Ticker) => {
    quotes.MSFT = ticker;
    const answered = nextAnswer();
    // Jumps: running every frame of two minutes would outlast the test.
    await page.clock.fastForward(5_100);
    await answered;
  };
  await answerWith({
    lastPrice: 102,
    previousClose: 100,
    priceChange: 2,
    priceChangePercent: 2,
    quoteTime: tradedAt,
    asOf: tradedAt + 4_000,
    session: 'regular',
  });
  await expect(last).toHaveText('102.00');
  await expect(changePercent).toHaveText('2.00%');

  for (let elapsed = 5_000; elapsed <= 150_000; elapsed += 5_000) {
    await answerWith({
      lastPrice: 100,
      previousClose: 95,
      priceChange: 5,
      priceChangePercent: 5.26,
      quoteTime: tradedAt - 17.5 * 3_600_000,
      asOf: tradedAt + 4_000 + elapsed,
      session: 'regular',
    });
    expect(await last.textContent()).toBe('102.00');
  }
  await expect(changePercent).toHaveText('2.00%');
  expect(await readRequests()).toEqual([]);
});

test('without the feed an Ext% runs out when no poll is answered any more', async ({ page }) => {
  await page.clock.install();
  const { breakPolls } = await openWatchlist(page, { hasTicks: false });
  await page.click('.wb-watchlist-settings-anchor button[aria-label="Settings"]');
  await page.getByRole('checkbox', { name: 'Ext. hours change %' }).click();
  await page.locator('.wb-menu-scrim').click();
  const extended = page.locator(`${MSFT} .wb-col-extpct`);
  await expect(extended).toHaveText('0.10%');

  breakPolls();
  // An answer already on its way may still renew it once, so the two minutes start after this.
  await page.clock.fastForward(5_100);
  for (let elapsed = 0; elapsed <= 130_000; elapsed += 5_000) await page.clock.fastForward(5_000);
  await expect(extended).toHaveText('—');
  await expect(page.locator(`${MSFT} .wb-col-last`)).toHaveText('500.00');
});

test('a stock taken off the list but still on the chart loses its streamed price', async ({
  page,
}) => {
  const { send } = await openWatchlist(page);
  await send('AAPL', 338, 'regular');
  const price = page.locator('.wb-details-price');
  await expect(price).toContainText('338.00');

  await page.locator(AAPL).hover();
  await page.getByRole('button', { name: 'Remove AAPL from Watchlist' }).click();
  await expect(page.locator(AAPL)).toHaveCount(0);
  // The chart's own poll of AAPL must not bring the trade back over the chart's price.
  await page.waitForResponse(
    (response) => {
      const url = new URL(response.url());
      return (
        url.pathname === '/api/stocks/snapshots' && url.searchParams.get('symbols') === 'AAPL'
      );
    },
    { timeout: 15_000 },
  );
  // Streamed quotes are published 250ms late; a wrong one has to have had its chance.
  await page.waitForTimeout(500);
  await expect(price).toContainText('337.33');
});

test('collapsing a section does not start the polls over', async ({ page }) => {
  let listRequests = 0;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/stocks/snapshots') return;
    if (url.searchParams.get('symbols')!.includes(',')) listRequests += 1;
  });
  const { nextAnswer } = await openWatchlist(page, { hasTicks: false });
  await nextAnswer();
  const before = listRequests;
  await page.locator('.wb-section-row').click();
  await expect(page.locator(MSFT)).toHaveCount(0);
  // The next turn is 5s off; a restart asks at once.
  await page.waitForTimeout(1_500);
  expect(listRequests).toBe(before);
});

test('the 51st stock of a list gets a polled quote and ticks', async ({ page }) => {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const fillers = Array.from(
    { length: 50 },
    (_, index) => `STOCK:ZZ${letters[Math.floor(index / 26)]}${letters[index % 26]}`,
  );
  const { send } = await openWatchlist(page, { stocks: ['STOCK:AAPL', ...fillers] });
  const symbol = fillers.at(-1)!;
  const last = page.locator(`[data-watchlist-symbol="${symbol}"] .wb-col-last`);
  await expect(last).toHaveText('100.00');
  await send(symbol.replace('STOCK:', ''), 101.5, 'regular');
  await expect(last).toHaveText('101.50');
});
