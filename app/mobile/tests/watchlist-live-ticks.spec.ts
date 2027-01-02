import { expect, test, type Locator, type Page, type WebSocketRoute } from '@playwright/test';

import { routeAssetDetails } from './asset-details-route';
import { waitForSlideIn } from './modal-slide';
import { routeTickers } from './ticker-route';

const INK = 'rgb(32, 33, 43)';
const UP = 'rgb(0, 133, 119)';
const DOWN = 'rgb(198, 36, 53)';

const ticker = (last: number) =>
  JSON.stringify({
    e: '24hrTicker',
    s: 'BTCUSDT',
    c: String(last),
    p: String(last - 65_000),
    P: String(((last - 65_000) / 65_000) * 100),
    h: '66000',
    l: '64000',
    v: '10',
    q: '650000',
  });

async function openWatchlist(page: Page): Promise<{
  row: Locator;
  price: Locator;
  tail: Locator;
  sockets: WebSocketRoute[];
  send: (last: number) => void;
}> {
  await routeAssetDetails(page);
  const sockets = await routeTickers(page);
  await page.route('**/api/auth/config', (route) =>
    route.fulfill({
      json: { url: 'https://tradingvoo.com', publishableKey: 'sb_publishable_native_e2e_key' },
    }),
  );
  await page.route(/\/api\/(stocks\/snapshots|binance\/ticker24)\?/, (route) => {
    const symbols = new URL(route.request().url()).searchParams.get('symbols')?.split(',') ?? [];
    return route.fulfill({
      json: {
        tickers: symbols.map((symbol) => ({
          symbol,
          lastPrice: 65_432.1,
          priceChange: 432.1,
          priceChangePercent: 0.66,
        })),
      },
    });
  });
  await page.route(/\/api\/binance\?/, (route) =>
    route.fulfill({
      json: [[1_767_225_600_000, '65000.00', '66000.00', '64000.00', '65432.10', '12.0']],
    }),
  );
  await page.goto('/');
  const row = page.getByRole('button', { name: /^BTCUSDT,/ });
  const price = row.getByTestId('quote-price');
  await expect(price).toHaveText('65,432.10');
  await expect.poll(() => sockets.length).toBe(1);
  return {
    row,
    price,
    tail: row.getByTestId('quote-price-tail'),
    sockets,
    send: (last) => sockets[0]?.send(ticker(last)),
  };
}

const colorOf = (locator: Locator): Promise<string> =>
  locator.evaluate((element) => getComputedStyle(element).color);

/** Records the price's text and colour on every change, because one step lasts only 500ms. */
async function recordPrice(price: Locator): Promise<() => Promise<string[]>> {
  const handle = await price.evaluateHandle((element) => {
    const seen: string[] = [];
    const record = (): void => {
      const entry = `${element.textContent} ${getComputedStyle(element).color}`;
      if (seen.at(-1) !== entry) seen.push(entry);
    };
    new MutationObserver(record).observe(element, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    return seen;
  });
  return () => handle.evaluate((seen) => [...seen]);
}

async function setVisibility(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

test('a streamed tick colours the whole price, then only its changed digits', async ({ page }) => {
  const { row, price, tail, send } = await openWatchlist(page);
  expect(await colorOf(price)).toBe(INK);
  await expect(tail).toHaveCount(0);

  const seen = await recordPrice(price);
  send(65_432.57);
  await expect(tail).toHaveText('57');
  await expect.poll(() => colorOf(price)).toBe(INK);
  expect(await seen()).toEqual([`65,432.57 ${UP}`, `65,432.57 ${INK}`]);
  expect(await colorOf(tail)).toBe(UP);
  await expect(row).toContainText('+432.57 +0.67%');

  send(64_900);
  await expect(tail).toHaveText('4,900.00');
  await expect.poll(() => colorOf(price)).toBe(INK);
  expect(await colorOf(tail)).toBe(DOWN);
  await expect(row).toContainText('−100.00 −0.15%');
});

test('a refresh does not pull a fresh streamed price back', async ({ page }) => {
  const { price, send } = await openWatchlist(page);
  send(65_500);
  await expect(price).toHaveText('65,500.00');
  const answered = page.waitForResponse('**/api/binance/ticker24?**');
  await page.getByRole('button', { name: 'Refresh quotes' }).click();
  await answered;
  await expect(page.getByRole('button', { name: 'Refresh quotes' })).toBeEnabled();
  await expect(price).toHaveText('65,500.00');
});

test('the open symbol follows the stream', async ({ page }) => {
  const { row, send } = await openWatchlist(page);
  await row.click();
  await waitForSlideIn(page.getByTestId('symbol-screen'));
  send(65_500);
  await expect(page.getByTestId('symbol-price')).toHaveText('65,500.00');
});

test('the socket closes in the background and the prices turn stale', async ({ page }) => {
  const { row, price, sockets, send } = await openWatchlist(page);
  send(65_500);
  await expect(price).toHaveText('65,500.00');
  await setVisibility(page, 'hidden');
  await expect.poll(() => sockets.length).toBe(0);
  await expect(row).toContainText('Stale');
  await expect(price).toHaveText('65,500.00');

  await setVisibility(page, 'visible');
  await expect.poll(() => sockets.length).toBe(1);
  await expect(row).not.toContainText('Stale');
  send(65_600);
  await expect(price).toHaveText('65,600.00');
});

test('reduced motion keeps the digits and drops the whole-number step', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { price, tail, send } = await openWatchlist(page);
  const seen = await recordPrice(price);
  send(65_432.57);
  await expect(tail).toHaveText('57');
  expect(await colorOf(tail)).toBe(UP);
  await page.waitForTimeout(600);
  expect(await seen()).toEqual([`65,432.57 ${INK}`]);
});
