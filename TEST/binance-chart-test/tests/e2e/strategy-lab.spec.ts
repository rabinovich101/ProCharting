import { expect, test, type Locator, type Page } from '@playwright/test';

const MOCK_BAR_COUNT = 180;
const RECOVERY_SOURCE = `strategy "Recovery"
fast = ema(close, 5)
slow = ema(close, 12)
enter long when crossover(fast, slow)
exit long when crossunder(fast, slow)`;

const createMockKlines = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: MOCK_BAR_COUNT }, (_unused, index) => {
    const open = 100 + Math.sin(index / 8) * 6 + index * 0.08;
    const close = open + Math.cos(index / 5) * 2;
    const high = Math.max(open, close) + 1.25;
    const low = Math.min(open, close) - 1.1;
    const volume = 15_000 + index * 35;

    return [
      start + index * 60_000,
      open.toFixed(2),
      high.toFixed(2),
      low.toFixed(2),
      close.toFixed(2),
      volume.toFixed(2),
    ];
  });
};

interface StockRequestRecord {
  symbol: string;
  interval: string;
  limit: string;
  endTime: string;
}

const installStockMocks = async (
  page: Page,
  options: { delayMs?: number; failAll?: boolean; failSymbols?: readonly string[] } = {},
) => {
  const requests: StockRequestRecord[] = [];
  const failures = new Set(options.failSymbols ?? []);
  let active = 0;
  let maxActive = 0;

  await page.route(
    (url) => url.pathname === '/api/stocks',
    async (route) => {
      const url = new URL(route.request().url());
      const symbol = url.searchParams.get('symbol') ?? '';
      requests.push({
        symbol,
        interval: url.searchParams.get('interval') ?? '',
        limit: url.searchParams.get('limit') ?? '',
        endTime: url.searchParams.get('endTime') ?? '',
      });
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      active -= 1;

      if (options.failAll || failures.has(symbol)) {
        await route.fulfill({
          body: JSON.stringify({ error: `Mock provider failure for ${symbol}` }),
          contentType: 'application/json',
          status: 503,
        });
        return;
      }

      await route.fulfill({
        body: JSON.stringify(createMockKlines()),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  return {
    requests,
    getMaxActive: () => maxActive,
  };
};

const installMarketMocks = async (page: Page) => {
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
        body: JSON.stringify({
          tickers: [
            { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
            { symbol: 'SOLUSDT', base: 'SOL', quote: 'USDT' },
            { symbol: 'ETHBTC', base: 'ETH', quote: 'BTC' },
          ],
        }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify(createMockKlines()),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({
      body: '',
      contentType: 'application/javascript',
      status: 200,
    });
  });
};

const openApp = async (page: Page) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
};

const strategyLab = (page: Page) =>
  page
    .getByRole('region', { name: 'Strategy Lab' })
    .or(page.getByRole('dialog', { name: 'Strategy Lab' }));

const expectPanelInsideViewport = async (page: Page, panel: Locator) => {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  const box = await panel.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.y).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 1);
};

const readSeparatorRange = async (separator: Locator) =>
  separator.evaluate((node) => ({
    max: Number(node.getAttribute('aria-valuemax')),
    min: Number(node.getAttribute('aria-valuemin')),
    now: Number(node.getAttribute('aria-valuenow')),
    orientation: node.getAttribute('aria-orientation') ?? 'horizontal',
  }));

const expectValidSeparatorRange = (range: Awaited<ReturnType<typeof readSeparatorRange>>) => {
  expect(Number.isFinite(range.min)).toBe(true);
  expect(Number.isFinite(range.max)).toBe(true);
  expect(Number.isFinite(range.now)).toBe(true);
  expect(range.max).toBeGreaterThan(range.min);
  expect(range.now).toBeGreaterThanOrEqual(range.min);
  expect(range.now).toBeLessThanOrEqual(range.max);
};

const tabPanelControlledBy = async (page: Page, tab: Locator) => {
  const panelId = await tab.getAttribute('aria-controls');
  expect(panelId).toBeTruthy();
  return page.locator(`#${panelId}`);
};

test.describe('Strategy Lab', () => {
  test('runs, validates, recovers, navigates, resizes, and closes', async ({ page }) => {
    await openApp(page);

    const trigger = page.getByRole('button', { name: 'Strategy tester' });
    await expect(trigger).toBeVisible();
    await trigger.click();

    const lab = strategyLab(page);
    await expect(lab).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-pressed', 'true');

    const runButton = lab.getByRole('button', { name: 'Run backtest' });
    const source = lab.getByRole('textbox', { name: 'ProScript strategy source' });
    const overviewTab = lab.getByRole('tab', { name: 'Overview', exact: true });
    const tradesTab = lab.getByRole('tab', { name: 'Trades', exact: true });
    const languageTab = lab.getByRole('tab', { name: 'Language guide', exact: true });

    await expect(runButton).toBeEnabled();
    await expect(source).toBeVisible();
    await expect(overviewTab).toHaveAttribute('aria-selected', 'true');
    await expect(lab.getByText('Complete', { exact: true })).toBeVisible();

    const overviewPanel = await tabPanelControlledBy(page, overviewTab);
    await expect(overviewPanel).toBeVisible();
    await expect(overviewPanel.getByText('Net profit', { exact: true })).toBeVisible();
    await expect(overviewPanel).toContainText(
      new RegExp(
        `(?:${MOCK_BAR_COUNT}\\s+(?:loaded\\s+)?bars?|bars?(?:\\s+loaded)?\\s*:?\\s*${MOCK_BAR_COUNT})`,
        'i',
      ),
    );

    await source.fill('strategy "Broken"\nthis is definitely not valid ProScript');
    await runButton.click();
    await expect(lab.getByRole('alert')).toContainText(/Line\s+\d+/i);

    await source.fill(RECOVERY_SOURCE);
    await runButton.click();
    await expect(lab.getByRole('alert')).not.toBeVisible();
    await expect(lab.getByText('Complete', { exact: true })).toBeVisible();
    await expect(runButton).toBeEnabled();
    await expect(overviewPanel.getByText('Net profit', { exact: true })).toBeVisible();

    await tradesTab.click();
    await expect(tradesTab).toHaveAttribute('aria-selected', 'true');
    const tradesPanel = await tabPanelControlledBy(page, tradesTab);
    await expect(tradesPanel).toBeVisible();
    await expect(
      tradesPanel
        .getByRole('columnheader', { name: 'Net P&L' })
        .or(tradesPanel.getByRole('heading', { name: 'No closed trades' })),
    ).toBeVisible();

    await languageTab.click();
    await expect(languageTab).toHaveAttribute('aria-selected', 'true');
    const languagePanel = await tabPanelControlledBy(page, languageTab);
    await expect(languagePanel).toBeVisible();
    await expect(languagePanel).toContainText(/ProScript|strategy/i);

    const separator = page.getByRole('separator', { name: 'Resize Strategy Lab' });
    await expect(separator).toBeVisible();
    const initialRange = await readSeparatorRange(separator);
    expectValidSeparatorRange(initialRange);

    const growKey = initialRange.orientation === 'vertical' ? 'ArrowLeft' : 'ArrowUp';
    const shrinkKey = initialRange.orientation === 'vertical' ? 'ArrowRight' : 'ArrowDown';
    for (let index = 0; index < 40; index += 1) await separator.press(growKey);

    const expandedRange = await readSeparatorRange(separator);
    expectValidSeparatorRange(expandedRange);
    await expectPanelInsideViewport(page, lab);

    for (let index = 0; index < 80; index += 1) await separator.press(shrinkKey);

    const collapsedRange = await readSeparatorRange(separator);
    expectValidSeparatorRange(collapsedRange);
    await expectPanelInsideViewport(page, lab);

    await lab.getByRole('button', { name: 'Close Strategy Lab' }).click();
    await expect(lab).toBeHidden();
    await expect(trigger).toHaveAttribute('aria-pressed', 'false');
  });

  test('runs selected stocks with one cutoff and drills into a symbol result', async ({ page }) => {
    await openApp(page);
    const stockMocks = await installStockMocks(page, { delayMs: 80 });
    await page.getByRole('button', { name: 'Strategy tester' }).click();

    const lab = strategyLab(page);
    const selectedMode = lab.getByRole('radio', { name: 'Selected 0' });
    await selectedMode.check();

    const selector = page.getByRole('dialog', { name: 'Choose stocks to test' });
    await expect(selector).toBeVisible();
    await selector.getByRole('searchbox').press('Escape');
    await expect(selector).toBeHidden();
    await expect(lab.getByRole('radio', { name: 'Current' })).toBeChecked();
    await expect(selectedMode).toBeFocused();
    await selectedMode.check();
    await expect(selector).toBeVisible();
    const search = selector.getByRole('searchbox', { name: 'Search catalog' });
    await expect(search).toBeFocused();
    await search.press('Shift+Tab');
    await expect(selector.getByRole('button', { name: 'Close stock selector' })).toBeFocused();
    await selector.getByRole('button', { name: 'Close stock selector' }).press('Shift+Tab');
    await expect(selector.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await selector.getByRole('button', { name: 'Cancel' }).press('Tab');
    await expect(selector.getByRole('button', { name: 'Close stock selector' })).toBeFocused();
    await selector.getByRole('checkbox', { name: /AAPL/ }).check();
    await selector.getByRole('checkbox', { name: /MSFT/ }).check();
    await selector.getByRole('button', { name: 'Test 2 stocks' }).click();
    await expect(selector).toBeHidden();
    await expect(lab.getByRole('radio', { name: 'Selected 2' })).toBeChecked();

    await lab.getByRole('button', { name: 'Run backtest' }).click();
    await expect(lab.getByRole('button', { name: 'Cancel run' })).toBeVisible();
    await expect(lab.getByRole('progressbar', { name: 'Batch backtest progress' })).toBeVisible();
    await expect(lab.getByText('2 complete · 0 failed', { exact: true })).toBeVisible();

    expect(stockMocks.requests).toHaveLength(2);
    expect(stockMocks.requests.map((request) => request.symbol)).toEqual(['AAPL', 'MSFT']);
    expect(new Set(stockMocks.requests.map((request) => request.endTime)).size).toBe(1);
    expect(new Set(stockMocks.requests.map((request) => request.interval)).size).toBe(1);
    expect(stockMocks.requests[0].interval).not.toBe('');
    expect(stockMocks.requests.every((request) => request.limit === '1000')).toBe(true);
    const sharedCutoff = new Date(Number(stockMocks.requests[0].endTime)).toISOString();
    await expect(lab.getByText(`cutoff ${sharedCutoff}`, { exact: true })).toBeVisible();
    await expect(lab.getByText(/available history and tested ranges may differ/i)).toBeVisible();

    await lab.getByRole('button', { name: 'View AAPL result' }).click();
    const overviewTab = lab.getByRole('tab', { name: 'Overview', exact: true });
    await expect(overviewTab).toHaveAttribute('aria-selected', 'true');
    await expect(overviewTab).toBeFocused();
    const overviewPanel = await tabPanelControlledBy(page, overviewTab);
    await expect(overviewPanel.getByText('AAPL', { exact: true })).toBeVisible();
    await expect(overviewPanel.getByText('Net profit', { exact: true })).toBeVisible();
    await lab.getByRole('tab', { name: 'Trades', exact: true }).click();
    await expect(lab.getByText('Trades for AAPL', { exact: true })).toBeVisible();
  });

  test('runs all curated stocks with bounded fan-out and keeps partial failures', async ({
    page,
  }) => {
    await openApp(page);
    const stockMocks = await installStockMocks(page, { delayMs: 30, failSymbols: ['UNH'] });
    await page.getByRole('button', { name: 'Strategy tester' }).click();

    const lab = strategyLab(page);
    await lab.getByRole('radio', { name: 'All 24' }).check();
    await expect(lab.getByRole('tab', { name: 'Stocks 24' })).toBeVisible();
    await lab.getByRole('button', { name: 'Run backtest' }).click();
    await expect(lab.getByRole('button', { name: 'Cancel run' })).toBeVisible();
    await expect(lab.getByText('23 complete · 1 failed', { exact: true })).toBeVisible();

    expect(stockMocks.requests).toHaveLength(24);
    expect(new Set(stockMocks.requests.map((request) => request.symbol)).size).toBe(24);
    expect(new Set(stockMocks.requests.map((request) => request.endTime)).size).toBe(1);
    expect(new Set(stockMocks.requests.map((request) => request.interval)).size).toBe(1);
    expect(stockMocks.requests[0].interval).not.toBe('');
    expect(stockMocks.requests.every((request) => request.limit === '1000')).toBe(true);
    expect(stockMocks.getMaxActive()).toBeLessThanOrEqual(3);

    const failedRow = lab.getByRole('row').filter({ hasText: 'UNH' });
    await expect(failedRow).toContainText('Failed');
    await expect(failedRow).toContainText('Mock provider failure for UNH');
    await expect(lab.getByRole('status')).toContainText('Complete with 1 failure');
  });

  test('reports an all-provider failure without zero-performance aggregates', async ({ page }) => {
    await openApp(page);
    await installStockMocks(page, { failAll: true });
    await page.getByRole('button', { name: 'Strategy tester' }).click();

    const lab = strategyLab(page);
    await lab.getByRole('radio', { name: 'All 24' }).check();
    await lab.getByRole('button', { name: 'Run backtest' }).click();

    await expect(lab.getByText('0 complete · 24 failed', { exact: true })).toBeVisible();
    await expect(lab.getByRole('alert')).toContainText('No selected stock produced a result');
    await expect(lab.getByText('Capital-wtd mean', { exact: true })).toHaveCount(0);
    await expect(lab.getByText('Median return', { exact: true })).toHaveCount(0);
  });

  test('cancels the queued stock work without starting another request', async ({ page }) => {
    await openApp(page);
    const stockMocks = await installStockMocks(page, { delayMs: 250 });
    await page.getByRole('button', { name: 'Strategy tester' }).click();

    const lab = strategyLab(page);
    await lab.getByRole('radio', { name: 'All 24' }).check();
    await lab.getByRole('button', { name: 'Run backtest' }).click();
    await expect(lab.getByRole('button', { name: 'Cancel run' })).toBeVisible();
    await expect.poll(() => stockMocks.requests.length).toBe(3);
    await lab.getByRole('button', { name: 'Cancel run' }).click();
    const requestsAtCancellation = stockMocks.requests.length;

    await expect(lab.getByText('Ready', { exact: true })).toBeVisible();
    await page.waitForTimeout(350);
    expect(stockMocks.requests).toHaveLength(requestsAtCancellation);
    expect(requestsAtCancellation).toBeLessThanOrEqual(3);
  });

  test('stays within a 390 by 844 viewport without page overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page);

    await page.getByRole('button', { name: 'Strategy tester' }).click();
    await installStockMocks(page);
    const lab = strategyLab(page);
    await expect(lab).toBeVisible();
    await expectPanelInsideViewport(page, lab);

    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      )
      .toBe(true);

    await lab.getByRole('radio', { name: 'Selected 0' }).check();
    const selector = page.getByRole('dialog', { name: 'Choose stocks to test' });
    await expect(selector).toBeVisible();
    await expect(selector.getByRole('searchbox', { name: 'Search catalog' })).toBeVisible();
    await expectPanelInsideViewport(page, selector);
    await selector.getByRole('checkbox', { name: /AAPL/ }).check();
    await selector.getByRole('button', { name: 'Test 1 stock' }).click();
    await lab.getByRole('button', { name: 'Run backtest' }).click();
    await expect(lab.getByText('1 complete · 0 failed', { exact: true })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      )
      .toBe(true);
  });
});
