import { expect, test, type Page } from '@playwright/test';
import { signInAsTestUser } from './support/session';

/**
 * Stock rows tick from `/api/stocks/ticks` on top of the 5s snapshot poll. The relay is played by
 * a fake EventSource, so the run needs neither Yahoo nor an open market.
 */
const DAY_MS = 86_400_000;
const AAPL = '[data-watchlist-symbol="STOCK:AAPL"]';
const MSFT = '[data-watchlist-symbol="STOCK:MSFT"]';

interface Ticker {
  lastPrice: number;
  session: 'regular' | 'post';
  extendedChangePercent?: number;
}

interface TickSource {
  url: string;
  onmessage: ((event: { data: string }) => void) | null;
}

const openWatchlist = async (page: Page) => {
  const quotes: Record<string, Ticker> = {
    AAPL: { lastPrice: 337.33, session: 'regular' },
    MSFT: { lastPrice: 500, session: 'post', extendedChangePercent: 0.1 },
  };
  await page.addInitScript(() => {
    const sources: TickSource[] = [];
    class MockEventSource {
      static readonly CLOSED = 2;
      readyState = 1;
      onmessage: TickSource['onmessage'] = null;
      onerror: (() => void) | null = null;
      constructor(readonly url: string) {
        if (url.startsWith('/api/stocks/ticks')) sources.push(this);
      }
      addEventListener() {}
      removeEventListener() {}
      close() {
        this.readyState = MockEventSource.CLOSED;
      }
    }
    Object.assign(window, { EventSource: MockEventSource, tickSources: sources });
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
              symbols: ['STOCK:AAPL', 'STOCK:MSFT'],
            },
          ],
        },
      ]),
    );
    localStorage.setItem('procharting:watchlist-active:v1', 'wl-1');
  });
  await page.route(
    (url) => url.pathname === '/api/stocks/snapshots',
    (route) => {
      const symbols = new URL(route.request().url()).searchParams.get('symbols')!.split(',');
      return route.fulfill({
        json: {
          tickers: symbols.map((symbol) => {
            const { lastPrice, ...rest } = quotes[symbol]!;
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
  await page.waitForFunction(
    () => (window as unknown as { tickSources: TickSource[] }).tickSources.at(-1)?.onmessage,
  );

  return {
    quotes,
    streamUrls: () =>
      page.evaluate(() =>
        (window as unknown as { tickSources: TickSource[] }).tickSources.map(({ url }) => url),
      ),
    send: (symbol: string, price: number, session: 'pre' | 'regular' | 'post') =>
      page.evaluate(
        (tick) =>
          (window as unknown as { tickSources: TickSource[] }).tickSources
            .at(-1)!
            .onmessage!({ data: JSON.stringify({ ticks: [{ ...tick, time: Date.now() }] }) }),
        { symbol, price, session },
      ),
  };
};

const nextSnapshot = (page: Page) => page.waitForResponse('**/api/stocks/snapshots?**MSFT**');

test('a stock trade moves Last, its change and the coloured digits, on the charted row too', async ({
  page,
}) => {
  const { send, streamUrls } = await openWatchlist(page);
  expect(await streamUrls()).toEqual(['/api/stocks/ticks?symbols=AAPL%2CMSFT']);

  await send('AAPL', 337.35, 'regular');
  const last = page.locator(`${AAPL} .wb-col-last .price-flash`);
  await expect(last).toHaveText('337.35');
  await expect(last).toHaveClass(/is-up/);
  await expect(last.locator('.price-flash-tail')).toHaveText('5');
  // 7.35 over the 330 official previous close.
  await expect(page.locator(`${AAPL} .wb-col-chg`)).toHaveText('7.35');
  await expect(page.locator(`${AAPL} .wb-col-chgpct`)).toHaveText('2.23%');
  await expect(page.locator('.wb-details-price')).toContainText('337.35');

  await send('AAPL', 329, 'regular');
  await expect(last).toHaveClass(/is-down/);
  await expect(page.locator(`${AAPL} .wb-col-chgpct`)).toHaveText('−0.30%');
});

test('a post-market trade moves the extended change and leaves Last alone', async ({ page }) => {
  const { send } = await openWatchlist(page);
  await page.click('.wb-watchlist-settings-anchor button[aria-label="Settings"]');
  await page.getByRole('checkbox', { name: 'Ext. hours change %' }).click();
  await page.locator('.wb-menu-scrim').click();
  await expect(page.locator(`${MSFT} .wb-col-extpct`)).toHaveText('0.10%');

  await send('MSFT', 505, 'post');
  await expect(page.locator(`${MSFT} .wb-col-extpct`)).toHaveText('1.00%');
  await expect(page.locator(`${MSFT} .wb-col-last`)).toHaveText('500.00');
  await expect(page.locator(`${MSFT} .wb-col-chgpct`)).toHaveText('2.04%');

  await send('MSFT', 510, 'regular');
  await nextSnapshot(page);
  await expect(page.locator(`${MSFT} .wb-col-last`)).toHaveText('500.00');
});

test('an older poll answer does not pull a tick back, and the poll moves a silent stream', async ({
  page,
}) => {
  const { quotes, send } = await openWatchlist(page);
  await send('AAPL', 338, 'regular');
  const last = page.locator(`${AAPL} .wb-col-last`);
  await expect(last).toHaveText('338.00');
  await nextSnapshot(page);
  await page.waitForTimeout(300);
  await expect(last).toHaveText('338.00');

  quotes.MSFT!.lastPrice = 501;
  await nextSnapshot(page);
  await expect(page.locator(`${MSFT} .wb-col-last`)).toHaveText('501.00');
});
