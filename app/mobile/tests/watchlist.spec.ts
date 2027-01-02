import { expect, test } from '@playwright/test';

import { routeAssetDetails } from './asset-details-route';
import { waitForSlideIn } from './modal-slide';
import { routeTickers } from './ticker-route';

test.beforeEach(async ({ page }) => {
  // Two tests open AAPL's symbol page, which names its tabs from /api/asset-details.
  await routeAssetDetails(page);
  await routeTickers(page);
  await page.route('**/api/auth/config', (route) =>
    route.fulfill({
      json: {
        url: 'https://tradingvoo.com',
        publishableKey: 'sb_publishable_native_e2e_key',
      },
    }),
  );
  await page.route('**/api/stocks/snapshots?**', async (route) => {
    const symbols = new URL(route.request().url()).searchParams.get('symbols')?.split(',') ?? [];
    await route.fulfill({
      json: {
        tickers: symbols.map((symbol) => ({
          symbol,
          lastPrice: symbol === 'AAPL' ? 212.34 : 100,
          priceChange: -1.25,
          priceChangePercent: -0.59,
          session: 'closed',
        })),
      },
    });
  });
  await page.route(/\/api\/stocks\?/, (route) =>
    route.fulfill({
      json: [
        [1_767_225_600_000, 210, 214, 209, 212.34, 1000],
        [1_767_312_000_000, 212.34, 216, 211, 215.1, 1200],
      ],
    }),
  );
  await page.route(/\/api\/binance\?/, (route) =>
    route.fulfill({
      json: [[1_767_225_600_000, '65000.00', '66000.00', '64000.00', '65432.10', '12.0']],
    }),
  );
  await page.route('**/api/binance/ticker24?**', async (route) => {
    const symbols = new URL(route.request().url()).searchParams.get('symbols')?.split(',') ?? [];
    await route.fulfill({
      json: {
        tickers: symbols.map((symbol) => ({
          symbol,
          lastPrice: 65432.1,
          priceChange: 42.1,
          priceChangePercent: 0.06,
        })),
      },
    });
  });
});

test('Watchlist opens first and Menu is available alongside future destinations', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^SPX,/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Watchlist', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  // Signed out there is exactly one collection, and it is named like the website's default.
  await expect(page.getByRole('button', { name: 'Watchlist list', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  for (const name of ['Stocks list', 'Crypto list', 'ETFs list']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  // Chart is live from the start: it opens the collection's first row until a symbol is charted.
  await expect(page.getByRole('tab', { name: 'Chart', exact: true })).toBeEnabled();
  await expect(page.getByRole('tab', { name: 'Explore, coming later' })).toBeDisabled();
  await expect(page.getByRole('tab', { name: 'Menu', exact: true })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('search matches companies, clears, and explains an empty result', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Search watchlist' }).click();
  const search = page.getByPlaceholder('Search symbol or name');
  await search.fill('apple');
  await expect(page.getByRole('button', { name: /^AAPL,/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^SPX,/ })).toHaveCount(0);
  await search.fill('unknown-company');
  await expect(page.getByText('No symbols found')).toBeVisible();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.getByRole('button', { name: /^SPX,/ })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel search' }).click();
  await expect(search).toHaveCount(0);
});

test('the one collection carries every market, and sorting and quote details work', async ({
  page,
}) => {
  await page.goto('/');
  // Markets, stocks and crypto share the single signed-out collection.
  await expect(page.getByRole('button', { name: /^SPX,/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^IWM,/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^MSFT,/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^BTCUSDT,/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^ATOMUSD,/ })).toBeVisible();
  for (const title of ['Stocks', 'Crypto']) {
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Watchlist options' }).click();
  await waitForSlideIn(page.getByRole('radio', { name: 'Symbol A–Z' }));
  await page.getByRole('radio', { name: 'Symbol A–Z' }).click();
  // Sorting reorders within each group, so the market group still leads the collection.
  await expect(page.getByTestId('quote-row').first()).toHaveAttribute('aria-label', /^DJI,/);
  await expect(page.getByRole('button', { name: /^MSFT,/ })).toBeVisible();
  // A row opens the symbol page; its quote details sit behind the page's overflow control.
  await page.getByRole('button', { name: /^AAPL,/ }).click();
  await waitForSlideIn(page.getByTestId('symbol-screen'));
  await expect(page.getByTestId('symbol-ticker')).toHaveText('AAPL');
  await page.getByTestId('symbol-details').click();
  await expect(page.getByText('212.34', { exact: true }).last()).toBeVisible();
  await expect(page.getByText('Yahoo Finance via TradingVoo')).toBeVisible();
  await expect(page.getByText('Prices may be delayed.', { exact: true })).toBeVisible();
  await waitForSlideIn(page.getByRole('button', { name: 'Close quote details' }));
  await page.getByRole('button', { name: 'Close quote details' }).click();
  await page.getByTestId('symbol-back').click();
  await expect(page.getByTestId('watchlist-screen')).toBeVisible();
});

for (const width of [320, 402, 768]) {
  test(`screen fits ${width}px and navigation stays visible while scrolling`, async ({ page }) => {
    await page.setViewportSize({ width, height: 874 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^SPX,/ })).toBeVisible();
    const bounds = await page.getByTestId('watchlist-screen').boundingBox();
    expect(bounds?.width).toBeLessThanOrEqual(width);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);
    await page.getByTestId('watchlist-quotes').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(page.getByText('Market data · Prices may be delayed')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Watchlist', exact: true })).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Search watchlist' })).toBeInViewport();
  });
}

test('shows placeholders until the first backend response arrives', async ({ page }) => {
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/stocks/snapshots?**', async (route) => {
    await waiting;
    await route.fallback();
  });
  await page.goto('/');
  await expect(page.getByTestId('quote-row').first()).toContainText('Loading');
  await expect(page.getByTestId('quote-row').first()).toContainText('—');
  await expect(page.getByText('Loading quotes…')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh quotes' })).toBeDisabled();
  release();
  await expect(page.getByTestId('quote-row').first()).toContainText('100.00');
  await expect(page.getByRole('button', { name: 'Refresh quotes' })).toBeEnabled();
});

test('shows unavailable prices, then recovers using Refresh', async ({ page }) => {
  let failing = true;
  await page.route('**/api/stocks/snapshots?**', async (route) => {
    if (failing) {
      await route.fulfill({ status: 502, json: { error: 'Provider unavailable' } });
    } else {
      await route.fallback();
    }
  });
  await page.goto('/');
  await expect(page.getByTestId('quote-row').first()).toContainText('Unavailable');
  await expect(page.getByTestId('quote-row').first()).toContainText('—');
  await expect(page.getByText('Some quotes unavailable')).toBeVisible();
  failing = false;
  await page.getByRole('button', { name: 'Refresh quotes' }).click();
  await expect(page.getByTestId('quote-row').first()).toContainText('100.00');
  await expect(page.getByText('Some quotes unavailable')).toHaveCount(0);
});

test('keeps successful prices marked stale on failure and updates the open chart', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Search watchlist' }).click();
  await page.getByPlaceholder('Search symbol or name').fill('apple');
  await expect(page.getByRole('button', { name: /^AAPL,/ })).toContainText('212.34');
  await page.route('**/api/stocks/snapshots?**', (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.getByRole('button', { name: 'Refresh quotes' }).click();
  await expect(page.getByRole('button', { name: /^AAPL,/ })).toContainText('Stale');
  await expect(page.getByRole('button', { name: /^AAPL,/ })).toContainText('212.34');
  await page.getByRole('button', { name: /^AAPL,/ }).click();
  await waitForSlideIn(page.getByTestId('symbol-screen'));
  await expect(page.getByTestId('symbol-price')).toHaveText('212.34');
  await page.getByTestId('symbol-details').click();
  await expect(page.getByText('Last received quote · Stale')).toBeVisible();
  await waitForSlideIn(page.getByRole('button', { name: 'Close quote details' }));
  await page.getByRole('button', { name: 'Close quote details' }).click();
  await page.route('**/api/stocks/snapshots?**', (route) =>
    route.fulfill({
      json: {
        tickers: [{ symbol: 'AAPL', lastPrice: 215.67, priceChange: 2, priceChangePercent: 0.93 }],
      },
    }),
  );
  // A foreground transition refreshes even while the chart is open, and the header follows.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByTestId('symbol-price')).toHaveText('215.67');
  await page.getByTestId('symbol-details').click();
  await expect(page.getByText('Last received quote · Stale')).toHaveCount(0);
  await expect(page.getByText('215.67', { exact: true }).last()).toBeVisible();
});

test('refreshes only the active collection and never requests unsupported symbols', async ({
  page,
}) => {
  const urls: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/(stocks\/snapshots|binance\/ticker24)/.test(request.url()))
      urls.push(request.url());
  });
  await page.goto('/');
  await expect(page.getByTestId('quote-row').first()).toContainText('100.00');
  await expect(page.getByRole('button', { name: /^BTCUSDT,/ })).toContainText('65,432.10');
  await expect(page.getByRole('button', { name: /^ATOMUSD,/ })).toContainText('Not supported');
  // One collection spanning both venues is one read each, and never an unsupported symbol.
  expect(urls).toHaveLength(2);
  expect(urls.filter((url) => url.includes('/api/stocks/snapshots'))).toHaveLength(1);
  const binance = urls.find((url) => url.includes('/api/binance/ticker24'));
  expect(binance).toBeDefined();
  expect(binance).not.toMatch(/ATOMUSD|BTC\.D/);
});

test('pauses refresh in the background and resumes once with a fresh request', async ({ page }) => {
  // Both venues are read per cycle now, so the stocks read is what counts a cycle.
  let count = 0;
  page.on('request', (request) => {
    if (request.url().includes('/api/stocks/snapshots')) count++;
  });
  await page.clock.install();
  await page.goto('/');
  await expect(page.getByTestId('quote-row').first()).toContainText('100.00');
  expect(count).toBe(1);
  await page.clock.fastForward(30_001);
  await expect.poll(() => count).toBe(2);
  await expect(page.getByRole('button', { name: 'Refresh quotes' })).toBeEnabled();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByTestId('quote-row').first()).toContainText('Stale');
  await page.clock.fastForward(90_000);
  expect(count).toBe(2);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByTestId('quote-row').first()).not.toContainText('Stale');
  expect(count).toBe(3);
});

test('only a pull opens the list spinner, not a background refresh or the button', async ({
  page,
}) => {
  let release: () => void = () => undefined;
  let waiting = Promise.resolve();
  const hold = (): void => {
    waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  await page.route('**/api/stocks/snapshots?**', async (route) => {
    await waiting;
    await route.fallback();
  });
  // react-native-web draws no spinner, so read what the list passes to the native one. On iOS a
  // spinner the user did not pull scrolls the list by about a row.
  const readSpinner = (pull = false): Promise<boolean> =>
    page.locator('#root').evaluate((root, callOnRefresh) => {
      type Fiber = {
        child: Fiber | null;
        sibling: Fiber | null;
        stateNode: { current: Fiber };
        memoizedProps: { testID?: string; refreshing?: boolean; onRefresh?: () => void } | null;
      };
      const key = Object.keys(root).find((name) => name.startsWith('__reactContainer$')) ?? '';
      const container = (root as unknown as Record<string, Fiber | undefined>)[key];
      // The committed tree: a DOM node's own fiber can be the previous render's.
      const queue = container ? [container.stateNode.current] : [];
      for (let fiber = queue.pop(); fiber; fiber = queue.pop()) {
        const props = fiber.memoizedProps;
        if (props?.testID === 'watchlist-quotes' && typeof props.refreshing === 'boolean') {
          if (callOnRefresh) props.onRefresh?.();
          return props.refreshing;
        }
        if (fiber.sibling) queue.push(fiber.sibling);
        if (fiber.child) queue.push(fiber.child);
      }
      throw new Error('No watchlist in the React tree.');
    }, pull);
  const loading = page.getByText('Loading quotes…');
  const button = page.getByRole('button', { name: 'Refresh quotes' });

  hold();
  await page.goto('/');
  await expect(loading).toBeVisible();
  expect(await readSpinner()).toBe(false);
  release();
  await expect(button).toBeEnabled();

  hold();
  await button.click();
  await expect(loading).toBeVisible();
  expect(await readSpinner()).toBe(false);
  // A pull during that refresh shows the spinner until it ends.
  await readSpinner(true);
  await expect.poll(() => readSpinner()).toBe(true);
  release();
  await expect.poll(() => readSpinner()).toBe(false);

  hold();
  await readSpinner(true);
  await expect.poll(() => readSpinner()).toBe(true);
  release();
  await expect.poll(() => readSpinner()).toBe(false);

  hold();
  await button.click();
  await expect(loading).toBeVisible();
  expect(await readSpinner()).toBe(false);
  release();
});
