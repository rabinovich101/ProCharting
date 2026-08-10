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
    await expect(lab.getByRole('link', { name: 'Advanced backtesting' })).toHaveAttribute(
      'href',
      /\/backtester\?symbol=.*&timeframe=/,
    );
    await expect(lab.getByRole('radio', { name: /Selected|All/ })).toHaveCount(0);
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

  test('stays within a 390 by 844 viewport without page overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page);

    await page.getByRole('button', { name: 'Strategy tester' }).click();
    const lab = strategyLab(page);
    await expect(lab).toBeVisible();
    await expect(lab.getByRole('link', { name: 'Advanced backtesting' })).toBeVisible();
    await expectPanelInsideViewport(page, lab);

    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      )
      .toBe(true);
  });
});
