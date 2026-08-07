import { expect, test, type Page, type Route } from '@playwright/test';

const UNIVERSE_TOTAL = 12_690;
const UNIVERSE_VERSION = '2026-08-07-v1';

const universeSymbols = [
  {
    symbol: 'A',
    name: 'Agilent Technologies',
    exchange: 'NYSE',
    type: 'Common stock',
  },
  ...Array.from({ length: 120 }, (_, index) => ({
    symbol: `T${String(index).padStart(3, '0')}`,
    name: `Test Company ${index}`,
    exchange: index % 2 === 0 ? 'NASDAQ' : 'NYSE',
    type: 'Common stock',
  })),
];

const makeResult = (index: number) => ({
  ordinal: index,
  symbol: `T${String(index).padStart(3, '0')}`,
  status: index === 3 ? 'error' : 'success',
  barsUsed: 1_000,
  historyStart: Date.parse('2022-01-03'),
  historyEnd: Date.parse('2026-08-06'),
  metrics: {
    netProfitPercent: index % 2 === 0 ? 12.5 : -3.25,
    buyAndHoldReturnPercent: 5,
    maxDrawdownPercent: 8.4,
    totalTrades: 24,
    winRatePercent: 58.3,
    profitFactor: 1.42,
  },
  ...(index === 3 ? { error: 'Mock market-data failure for T003' } : {}),
});

interface MockOptions {
  abortCreateResponse?: boolean;
  completeOnCreate?: boolean;
  completeOnPoll?: boolean;
  resultTotal?: number;
  statusNotFoundCount?: number;
}

const installBacktesterMocks = async (page: Page, options: MockOptions = {}) => {
  const createBodies: Array<Record<string, unknown>> = [];
  const resultRequests: Array<{ offset: number; limit: number }> = [];
  let cancelCalls = 0;
  let statusCalls = 0;
  let statusNotFoundRemaining = options.statusNotFoundCount ?? 0;
  let currentStatus = options.completeOnCreate ? 'completed' : 'running';
  let requestedTotal = 1;
  let currentCompleted = options.completeOnCreate ? 1 : 0;
  let currentSucceeded = options.completeOnCreate ? 1 : 0;
  let currentRunId = 'run-1';
  const resultTotal = options.resultTotal ?? 2;

  const statusResource = () => ({
    id: currentRunId,
    scope: createBodies.at(-1)?.scope ?? 'selected',
    status: currentStatus,
    universeVersion: UNIVERSE_VERSION,
    timeframe: createBodies.at(-1)?.timeframe ?? '1d',
    requestedBars: createBodies.at(-1)?.requestedBars ?? 1_000,
    asOf: '2026-08-07T12:00:00.000Z',
    progress: {
      total: requestedTotal,
      completed: currentCompleted,
      succeeded: currentSucceeded,
      failed: Math.max(0, currentCompleted - currentSucceeded),
    },
    summary:
      currentStatus === 'completed'
        ? {
            profitable: Math.max(0, currentSucceeded - 1),
            capitalWeightedReturnPercent: 6.2,
            medianReturnPercent: 5.1,
            worstDrawdownPercent: 8.4,
            totalTrades: currentSucceeded * 24,
            winRatePercent: 58.3,
            profitFactor: 1.42,
          }
        : null,
  });

  await page.route('**/api/backtester/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.pathname === '/api/backtester/universe') {
      const query = (url.searchParams.get('q') ?? '').trim().toUpperCase();
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Math.min(50, Number(url.searchParams.get('limit') ?? 50));
      const filtered = query
        ? universeSymbols.filter((stock) => stock.symbol.includes(query))
        : universeSymbols;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          version: UNIVERSE_VERSION,
          hash: 'fixture-hash',
          total: UNIVERSE_TOTAL,
          filteredTotal: filtered.length,
          offset,
          limit,
          nextOffset: offset + limit < filtered.length ? offset + limit : null,
          symbols: filtered.slice(offset, offset + limit),
        }),
      });
      return;
    }

    if (url.pathname === '/api/backtester/runs' && request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      createBodies.push(body);
      currentRunId = String(body.requestId ?? currentRunId);
      requestedTotal =
        body.scope === 'full'
          ? UNIVERSE_TOTAL
          : Array.isArray(body.symbols)
            ? body.symbols.length
            : 0;
      currentCompleted = options.completeOnCreate ? requestedTotal : Math.min(1, requestedTotal);
      currentSucceeded = currentCompleted;
      if (options.abortCreateResponse) {
        await route.abort('failed');
        return;
      }
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify(statusResource()),
      });
      return;
    }

    if (
      url.pathname === `/api/backtester/runs/${currentRunId}/cancel` &&
      request.method() === 'POST'
    ) {
      cancelCalls += 1;
      currentStatus = 'cancelled';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(statusResource()),
      });
      return;
    }

    if (url.pathname === `/api/backtester/runs/${currentRunId}/results`) {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 100));
      resultRequests.push({ offset, limit });
      const rows = Array.from({ length: resultTotal }, (_, index) => {
        if (currentStatus !== 'cancelled' || index < currentCompleted) return makeResult(index);
        return {
          ordinal: index,
          symbol: `T${String(index).padStart(3, '0')}`,
          status: 'queued',
          barsUsed: 0,
          historyStart: null,
          historyEnd: null,
          metrics: null,
          error: null,
        };
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          results: rows.slice(offset, offset + limit),
          total: rows.length,
          offset,
          limit,
          nextOffset: offset + limit < rows.length ? offset + limit : null,
          summary: statusResource().summary,
        }),
      });
      return;
    }

    if (url.pathname === `/api/backtester/runs/${currentRunId}` && request.method() === 'GET') {
      statusCalls += 1;
      if (statusNotFoundRemaining > 0) {
        statusNotFoundRemaining -= 1;
        await route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Run has not committed yet.' }),
        });
        return;
      }
      if (options.completeOnPoll) {
        currentStatus = 'completed';
        currentCompleted = requestedTotal;
        currentSucceeded = requestedTotal;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(statusResource()),
      });
      return;
    }

    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: `Unhandled mock route: ${url.pathname}` }),
    });
  });

  return {
    createBodies,
    resultRequests,
    getCancelCalls: () => cancelCalls,
    getStatusCalls: () => statusCalls,
  };
};

test.describe('advanced backtester', () => {
  test('uses the light terminal theme by default', async ({ page }) => {
    await installBacktesterMocks(page);
    await page.goto('/backtester');

    const shell = page.locator('main.chart-terminal');
    await expect(shell).toHaveAttribute('data-theme', 'light');
    await expect(shell).toHaveCSS('color-scheme', 'light');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const shellElement = document.querySelector('main.chart-terminal');
          if (!shellElement) return null;
          const shellStyle = getComputedStyle(shellElement);
          const rootStyle = getComputedStyle(document.documentElement);
          return {
            accent: shellStyle.getPropertyValue('--accent').trim(),
            backgroundColor: shellStyle.backgroundColor,
            backgroundImage: shellStyle.backgroundImage,
            canvas: shellStyle.getPropertyValue('--surface-0').trim(),
            ink: shellStyle.getPropertyValue('--text-strong').trim(),
            negative: shellStyle.getPropertyValue('--negative').trim(),
            paper: shellStyle.getPropertyValue('--surface-1').trim(),
            positive: shellStyle.getPropertyValue('--positive').trim(),
            rootBackground: rootStyle.backgroundColor,
            rootColorScheme: rootStyle.colorScheme,
            rootTheme: document.documentElement.getAttribute('data-backtester-theme'),
            warn: shellStyle.getPropertyValue('--warn').trim(),
          };
        }),
      )
      .toEqual({
        accent: '#422082',
        backgroundColor: 'rgb(248, 245, 251)',
        backgroundImage: 'none',
        canvas: '#f8f5fb',
        ink: '#1f1633',
        negative: '#ad285b',
        paper: '#ffffff',
        positive: '#0f6f5d',
        rootBackground: 'rgb(248, 245, 251)',
        rootColorScheme: 'light',
        rootTheme: 'light',
        warn: '#7a5a00',
      });

    await page.setViewportSize({ width: 844, height: 390 });
    const shortViewport = await page.evaluate(() => ({
      background: getComputedStyle(document.documentElement).backgroundColor,
      clientHeight: document.documentElement.clientHeight,
      scrollHeight: document.documentElement.scrollHeight,
    }));
    expect(shortViewport.background).toBe('rgb(248, 245, 251)');
    expect(shortViewport.scrollHeight).toBeGreaterThan(shortViewport.clientHeight);
  });

  test('searches and selects a valid one-character ticker', async ({ page }) => {
    await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL');

    await page.getByRole('button', { name: 'Choose symbols' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose US-listed symbols' });
    await dialog.getByRole('searchbox', { name: 'Search universe' }).fill('A');

    const oneLetterTicker = dialog.getByRole('checkbox', {
      name: /A Agilent Technologies/,
    });
    await expect(oneLetterTicker).toBeVisible();
    await oneLetterTicker.check();
    await dialog.getByRole('button', { name: 'Apply 2' }).click();

    await expect(page.getByRole('radio', { name: 'Selected 2' })).toBeChecked();
  });

  test('searches a capped universe, runs selected symbols, and polls to completion', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page, { completeOnPoll: true, resultTotal: 2 });
    await page.goto('/backtester?symbol=AAPL&timeframe=1w');

    await expect(page.getByRole('heading', { name: 'Advanced backtesting' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'All 12,690' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Selected 1' })).toBeChecked();

    await page.getByRole('button', { name: 'Choose symbols' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose US-listed symbols' });
    const search = dialog.getByRole('searchbox', { name: 'Search universe' });
    await expect(search).toBeFocused();
    await expect(dialog.getByRole('checkbox')).toHaveCount(50);
    await expect(dialog.getByRole('checkbox', { name: /A Agilent Technologies/ })).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText(
      'Showing the first 50 of 12,690 symbols',
    );
    await search.fill('T0');
    await expect(dialog.getByRole('checkbox')).toHaveCount(50);
    await dialog.getByRole('checkbox', { name: /T000/ }).check();
    await dialog.getByRole('button', { name: 'Apply 2' }).click();

    await expect(page.getByRole('radio', { name: 'Selected 2' })).toBeChecked();
    await page.getByLabel('Bars').fill('700');
    await page.getByRole('button', { name: 'Run backtest on 2 symbols' }).click();
    await expect(page.getByRole('progressbar', { name: 'Backtest progress' })).toBeVisible();

    await expect.poll(() => mocks.createBodies.length).toBe(1);
    expect(mocks.createBodies[0]).toMatchObject({
      scope: 'selected',
      symbols: ['AAPL', 'T000'],
      universeVersion: UNIVERSE_VERSION,
      timeframe: '1w',
      requestedBars: 700,
    });
    expect(mocks.createBodies[0].requestId).toEqual(expect.any(String));
    expect(String(mocks.createBodies[0].requestId)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(mocks.createBodies[0].asOf).toEqual(expect.any(Number));
    expect(String(mocks.createBodies[0].strategySource)).toContain('strategy');

    await expect(page.getByRole('status').filter({ hasText: 'Complete' })).toBeVisible({
      timeout: 6_000,
    });
    expect(mocks.getStatusCalls()).toBeGreaterThanOrEqual(1);
    await expect(page.getByRole('link', { name: 'Open T000 chart' })).toHaveAttribute(
      'href',
      /symbol=STOCK%3AT000.*timeframe=1w/,
    );

    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('procharting.backtester.current-run.v1')),
      )
      .toBe(String(mocks.createBodies[0].requestId));
    const statusCallsBeforeReload = mocks.getStatusCalls();
    await page.reload();
    await expect.poll(() => mocks.getStatusCalls()).toBeGreaterThan(statusCallsBeforeReload);
    await expect(page.getByRole('status').filter({ hasText: 'Complete' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Selected 2' })).toBeChecked();
    await expect(page.getByLabel('Timeframe')).toHaveValue('1w');
    await expect(page.getByLabel('Bars')).toHaveValue('700');
    await expect(page.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('reconciles an ambiguous create response without creating a duplicate run', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page, {
      abortCreateResponse: true,
      statusNotFoundCount: 2,
    });
    await page.goto('/backtester?symbol=AAPL');

    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await expect.poll(() => mocks.createBodies.length).toBe(1);
    const requestId = String(mocks.createBodies[0].requestId);

    await expect.poll(() => mocks.getStatusCalls()).toBeGreaterThanOrEqual(3);
    await expect(page.getByRole('status').filter({ hasText: 'Running' })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('procharting.backtester.current-run.v1')),
      )
      .toBe(requestId);
    expect(mocks.createBodies).toHaveLength(1);
  });

  test('removes a stale saved run after a definite restore failure', async ({ page }) => {
    await installBacktesterMocks(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('procharting.backtester.current-run.v1', 'missing-run');
    });
    await page.goto('/backtester');

    await expect(page.getByText(/Saved run could not be restored/)).toBeVisible({ timeout: 8_000 });
    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('procharting.backtester.current-run.v1')),
      )
      .toBeNull();
  });

  test('uses practical timeframe bar recommendations without overwriting a manual value', async ({
    page,
  }) => {
    await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL&timeframe=1M');

    const timeframe = page.getByLabel('Timeframe');
    const bars = page.getByLabel('Bars');
    await expect(timeframe).toHaveValue('1M');
    await expect(bars).toHaveValue('120');
    await timeframe.selectOption('30m');
    await expect(bars).toHaveValue('500');
    await bars.fill('300');
    await timeframe.selectOption('1h');
    await expect(bars).toHaveValue('300');
  });

  test('runs the full universe on intraday and monthly data and pages no more than 100 rows', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page, {
      completeOnCreate: true,
      resultTotal: 205,
    });
    await page.goto('/backtester?symbol=AAPL&timeframe=1h');
    await page.getByRole('radio', { name: 'All 12,690' }).check();

    const timeframe = page.getByLabel('Timeframe');
    await expect(timeframe).toBeEnabled();
    await expect(timeframe).toHaveValue('1h');
    await page.getByRole('radio', { name: 'Selected 1' }).check();
    await expect(timeframe).toHaveValue('1h');
    await page.getByRole('radio', { name: 'All 12,690' }).check();
    await expect(timeframe).toHaveValue('1h');
    await expect(timeframe.locator('option')).toHaveText([
      '1 minute',
      '5 minutes',
      '15 minutes',
      '30 minutes',
      '1 hour',
      '4 hours',
      '8 hours',
      '12 hours',
      '1 day',
      '1 week',
      '1 month',
    ]);
    expect(
      await timeframe
        .locator('option')
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
    ).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M']);
    await timeframe.selectOption('1m');
    await page.getByLabel('Bars').fill('500');
    await page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }).click();

    await expect.poll(() => mocks.createBodies.length).toBe(1);
    expect(mocks.createBodies[0]).toMatchObject({
      scope: 'full',
      universeVersion: UNIVERSE_VERSION,
      timeframe: '1m',
      requestedBars: 500,
    });
    expect(mocks.createBodies[0]).not.toHaveProperty('symbols');

    await expect(page.getByRole('row')).toHaveCount(101);
    expect(mocks.resultRequests.every((request) => request.limit <= 100)).toBe(true);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByText('Showing 101–200 of 205 rows')).toBeVisible();
    await expect(page.getByRole('row')).toHaveCount(101);

    await timeframe.selectOption('1M');
    await page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }).click();
    await expect.poll(() => mocks.createBodies.length).toBe(2);
    expect(mocks.createBodies.at(-1)).toMatchObject({ scope: 'full', timeframe: '1M' });
    await expect(page.getByRole('link', { name: 'Open T000 chart' })).toHaveAttribute(
      'href',
      /timeframe=1M/,
    );

    const statusCallsBeforeReload = mocks.getStatusCalls();
    await page.reload();
    await expect.poll(() => mocks.getStatusCalls()).toBeGreaterThan(statusCallsBeforeReload);
    await expect(page.getByRole('radio', { name: 'All 12,690' })).toBeChecked();
    await expect(page.getByLabel('Timeframe')).toHaveValue('1M');
    await expect(page.getByLabel('Bars')).toHaveValue('500');
  });

  test('cancels explicitly and keeps the mobile workspace contained', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const mocks = await installBacktesterMocks(page, { resultTotal: 5 });
    await page.goto('/backtester');

    const chooseSymbols = page.getByRole('button', { name: 'Choose symbols' });
    await chooseSymbols.click();
    const dialog = page.getByRole('dialog', { name: 'Choose US-listed symbols' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('searchbox', { name: 'Search universe' }).press('Escape');
    await expect(dialog).toBeHidden();
    await expect(chooseSymbols).toBeFocused();

    await page.getByRole('radio', { name: 'All 12,690' }).check();
    const mobileTimeframe = page.getByLabel('Timeframe');
    await expect(mobileTimeframe).toBeEnabled();
    await mobileTimeframe.selectOption('30m');

    const mobileRegions = await page.evaluate(() => {
      const selectors = {
        content: 'main.chart-terminal > section > div:nth-of-type(2)',
        executionRail: 'main.chart-terminal > section > div:nth-of-type(1)',
        header: 'main.chart-terminal > section > header',
        page: 'main.chart-terminal',
        topbar: 'main.chart-terminal > header',
        workbench: 'main.chart-terminal > section',
        workspace: '[data-mobile-view]',
      };

      return Object.entries(selectors).map(([name, selector]) => {
        const bounds = document.querySelector(selector)?.getBoundingClientRect();
        return { name, left: bounds?.left ?? -1, right: bounds?.right ?? -1 };
      });
    });
    for (const region of mobileRegions) {
      expect(
        region.left,
        `${region.name} starts inside the mobile viewport`,
      ).toBeGreaterThanOrEqual(0);
      expect(region.right, `${region.name} ends inside the mobile viewport`).toBeLessThanOrEqual(
        390,
      );
    }
    const coverageLayout = await mobileTimeframe.evaluate((select) => {
      const noteId = select.getAttribute('aria-describedby');
      const noteContainer = noteId ? document.getElementById(noteId)?.parentElement : null;
      return {
        clientHeight: noteContainer?.clientHeight ?? 0,
        clientWidth: noteContainer?.clientWidth ?? 0,
        scrollHeight: noteContainer?.scrollHeight ?? 0,
        scrollWidth: noteContainer?.scrollWidth ?? 0,
      };
    });
    expect(coverageLayout.scrollWidth).toBeLessThanOrEqual(coverageLayout.clientWidth);
    expect(coverageLayout.scrollHeight).toBeLessThanOrEqual(coverageLayout.clientHeight);
    expect(coverageLayout.clientHeight).toBeGreaterThan(20);
    await expect(page.getByRole('button', { name: 'Restore example' })).toBeInViewport();
    await expect(
      page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }),
    ).toBeInViewport();

    await page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }).click();
    await expect.poll(() => mocks.createBodies.at(-1)?.timeframe).toBe('30m');
    await page.getByRole('button', { name: 'Cancel advanced backtest run' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Cancelled' })).toBeVisible();
    await expect(page.getByText('Not run').first()).toBeVisible();
    expect(mocks.getCancelCalls()).toBe(1);

    await expect(page.getByRole('tab', { name: 'Results', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      )
      .toBe(true);
  });
});
