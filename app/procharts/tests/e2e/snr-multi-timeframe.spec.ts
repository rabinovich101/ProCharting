import { expect, test, type Page } from '@playwright/test';

import {
  matchesScannerFieldFilter,
  scannerMultiTimeframeLevelColumn,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../lib/scanner';
import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import { refuseInvalidScannerRequest } from './support/scanner-request-validation';
import {
  E2E_SUPABASE_PUBLISHABLE_KEY,
  E2E_SUPABASE_URL,
  signInAsTestUser,
} from './support/session';

const RESISTANCE_FIELD = 'srMultiTimeframeResistanceDistance';
const SUPPORT_FIELD = 'srMultiTimeframeSupportDistance';
const INDICATOR_TITLE = 'Support and Resistance Multi Time frame';

const scannerRows: ScannerRow[] = [
  { symbol: 'AAPL', name: 'Apple Inc.', weekly: 102, monthly: 103, support: 97 },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', weekly: 106, monthly: 107, support: 96 },
  { symbol: 'MSFT', name: 'Microsoft Corporation', weekly: 101, monthly: 108, support: 99 },
].map(({ symbol, name, weekly, monthly, support }) => ({
  id: `STOCK:${symbol}`,
  symbol,
  name,
  assetGroup: 'stocks',
  venue: 'STOCK',
  market: 'NASDAQ',
  currency: 'USD',
  price: 100,
  change: 1,
  changePercent: 1,
  high: 103,
  low: 98,
  volume: 100_000,
  quoteVolume: 10_000_000,
  technicals: {
    [scannerMultiTimeframeLevelColumn(RESISTANCE_FIELD, 34, '1W')]: weekly,
    [scannerMultiTimeframeLevelColumn(RESISTANCE_FIELD, 21, '1M')]: monthly,
    [scannerMultiTimeframeLevelColumn(SUPPORT_FIELD, 34, '1D')]: support,
  },
}));

const installMocks = async (page: Page) => {
  const submitted: ScannerFieldFilter[][] = [];
  const sourceIntervals = new Set<string>();
  const sourceControl = { failDaily: false, failedRequests: 0 };
  const errors: string[] = [];
  const devtools = await page.context().newCDPSession(page);
  const marketRequests = new Set<string>();
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    errors.push(
      `DevTools runtime: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`,
    );
  });
  devtools.on('Log.entryAdded', ({ entry }) => {
    if (entry.level === 'error' && entry.source === 'javascript') {
      errors.push(`DevTools log: ${entry.text}`);
    }
  });
  devtools.on('Network.requestWillBeSent', ({ requestId, request }) => {
    if (/\/api\/(binance|scanner)(?:\?|$)/.test(request.url)) marketRequests.add(requestId);
  });
  devtools.on('Network.loadingFailed', ({ requestId, errorText, canceled }) => {
    if (marketRequests.has(requestId) && !canceled && errorText !== 'net::ERR_ABORTED') {
      errors.push(`DevTools network: ${errorText}`);
    }
  });
  devtools.on('Network.responseReceived', ({ requestId, response }) => {
    if (marketRequests.has(requestId) && response.status >= 400) {
      errors.push(`DevTools HTTP ${response.status}: ${response.url}`);
    }
  });
  await Promise.all([
    devtools.send('Runtime.enable'),
    devtools.send('Log.enable'),
    devtools.send('Network.enable'),
  ]);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await signInAsTestUser(page);
  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = MockWebSocket.OPEN;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        window.setTimeout(() => this.onopen?.(new Event('open')), 0);
      }
      addEventListener() {}
      removeEventListener() {}
      send() {}
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
    }
    Object.assign(window, { WebSocket: MockWebSocket });
  });
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ status: 200, body: '' }),
  );
  await page.route('**/rest/v1/scanner_presets**', (route) => route.fulfill({ json: [] }));
  await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/config') {
      await route.fulfill({
        json: { url: E2E_SUPABASE_URL, publishableKey: E2E_SUPABASE_PUBLISHABLE_KEY },
      });
    } else if (url.pathname === '/api/scanner') {
      if (await refuseInvalidScannerRequest(route, url)) return;
      const filters = JSON.parse(url.searchParams.get('filters') ?? '[]') as ScannerFieldFilter[];
      submitted.push(filters);
      // The production matcher owns signed-distance semantics; these values are fixed fixtures.
      const matches = scannerRows.filter((row) =>
        filters.every((filter) => matchesScannerFieldFilter(row, filter)),
      );
      await route.fulfill({
        json: {
          rows: matches,
          total: matches.length,
          offset: 0,
          limit: 100,
          updatedAt: Date.now(),
          warnings: [],
        },
      });
    } else if (url.pathname === '/api/binance') {
      const interval = url.searchParams.get('interval') ?? '1m';
      const confirmedSource = url.searchParams.get('confirm') === 'true';
      if (confirmedSource) sourceIntervals.add(interval);
      if (sourceControl.failDaily && interval === '1d' && confirmedSource) {
        sourceControl.failedRequests += 1;
        await route.fulfill({ status: 503, json: { error: 'Daily source unavailable.' } });
        return;
      }
      const duration =
        interval === '1M'
          ? 30 * 86_400_000
          : interval === '1w'
            ? 7 * 86_400_000
            : interval === '1d'
              ? 86_400_000
              : 60_000;
      const end = Date.UTC(2026, 8, 8);
      const endTime = Number(url.searchParams.get('endTime') ?? Infinity);
      const startTime = Number(url.searchParams.get('startTime') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      const candles = Array.from({ length: 1200 }, (_, index) => {
        const open = 100 + index / 5 + Math.sin(index / 4) * 4;
        return [
          end - (1199 - index) * duration,
          String(open),
          String(open + 3),
          String(open - 2),
          String(open + 1),
          '10000',
        ];
      })
        .filter((candle) => Number(candle[0]) <= endTime && Number(candle[0]) >= startTime)
        .slice(-limit);
      await route.fulfill({
        headers: { 'x-candle-confirmed': url.searchParams.has('endTime') ? 'false' : 'true' },
        json: candles,
      });
    } else if (url.pathname.includes('tickers')) {
      await route.fulfill({
        json: { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] },
      });
    } else if (url.pathname === '/api/indicators') {
      await route.fulfill({ json: { indicators: [] } });
    } else {
      await route.fulfill({ json: {} });
    }
  });
  return { submitted, sourceIntervals, errors, sourceControl };
};

const openFilter = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Add filter', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Filters', exact: true })
    .getByRole('button', { name, exact: true })
    .click();
  return page.getByRole('dialog', { name: `${name} filter`, exact: true });
};

const applyCustomMonthlyFilter = async (page: Page) => {
  const editor = await openFilter(page, 'SNR resistance distance');
  await editor.getByRole('textbox', { name: 'Number of bars to go back' }).fill('21');
  await editor.getByRole('combobox', { name: 'Timeframe' }).selectOption('1M');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('lte');
  await editor.getByRole('textbox', { name: 'Value', exact: true }).fill('10');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
};

const SNR_PLOT_ROWS = [
  { key: 'color', label: 'Resistance Daily' },
  { key: 'secondaryColor', label: 'Support Daily' },
  { key: 'tertiaryColor', label: 'Resistance Weekly' },
  { key: 'quaternaryColor', label: 'Support Weekly' },
  { key: 'quinaryColor', label: 'Resistance Monthly' },
  { key: 'senaryColor', label: 'Support Monthly' },
] as const;

const SNR_PLOT_STYLES = [
  { value: 'line', label: 'Line' },
  { value: 'line-breaks', label: 'Line with breaks' },
  { value: 'step', label: 'Step line' },
  { value: 'step-breaks', label: 'Step line with breaks' },
  { value: 'step-diamonds', label: 'Step line with diamonds' },
  { value: 'histogram', label: 'Histogram' },
  { value: 'cross', label: 'Cross' },
  { value: 'area', label: 'Area' },
  { value: 'area-breaks', label: 'Area with breaks' },
  { value: 'columns', label: 'Columns' },
  { value: 'dots', label: 'Circles' },
] as const;

const storedSnrSettings = (page: Page) =>
  page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) ?? '{}');
    const active = state.layouts?.find((layout: { id: string }) => layout.id === state.activeId);
    return active?.indicators?.find(
      (indicator: { definitionId: string }) => indicator.definitionId === 'sr-multi-timeframe',
    )?.settings;
  }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY);

const addSnrToChart = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Indicators, 2 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('SNR');
  await picker.getByRole('menuitemcheckbox', { name: new RegExp(INDICATOR_TITLE) }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  await expect.poll(async () => (await storedSnrSettings(page))?.period).toBe(34);
};

const openSnrStyleSettings = async (page: Page) => {
  const legend = page.locator('.indicator-legend-row').filter({
    has: page.getByRole('button', { name: `Settings for ${INDICATOR_TITLE}`, exact: true }),
  });
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(6);
  await legend.hover();
  await legend.getByRole('button', { name: `Settings for ${INDICATOR_TITLE}`, exact: true }).click();
  const settings = page.getByRole('dialog').filter({
    has: page.getByRole('button', { name: 'Close SNR settings', exact: true }),
  });
  await settings.getByRole('tab', { name: 'Style', exact: true }).click();
  return settings;
};

const openSnrPlotMenu = async (page: Page, label: string) => {
  await page.getByRole('button', { name: `${label} line style`, exact: true }).click();
  const menu = page.getByRole('menu', { name: `${label} plot style`, exact: true });
  await expect(menu).toBeVisible();
  return menu;
};

test('SNR pending scans keep loading until the completed response arrives', async ({ page }) => {
  const { errors } = await installMocks(page);
  let attempts = 0;
  await page.route('**/api/scanner?**', async (route) => {
    const filters = new URL(route.request().url()).searchParams.get('filters') ?? '';
    if (!filters.includes(RESISTANCE_FIELD)) return route.fallback();
    attempts += 1;
    if (attempts > 1) return route.fallback();
    await route.fulfill({
      status: 202,
      headers: { 'retry-after': '1' },
      json: { error: 'Preparing scan.' },
    });
  });
  await page.goto('/scanner');
  await applyCustomMonthlyFilter(page);
  await expect.poll(() => attempts).toBe(1);
  await expect(page.locator('[aria-busy="true"]')).toBeVisible();
  await expect(page.getByText('Apple Inc.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  expect(attempts).toBe(2);
  expect(errors).toEqual([]);
});

test('changing SNR filters cancels a pending poll without submitting the retired query again', async ({
  page,
}) => {
  const { errors } = await installMocks(page);
  let attempts = 0;
  await page.route('**/api/scanner?**', async (route) => {
    const filters = new URL(route.request().url()).searchParams.get('filters') ?? '';
    if (!filters.includes(RESISTANCE_FIELD)) return route.fallback();
    attempts += 1;
    await route.fulfill({
      status: 202,
      headers: { 'retry-after': '2' },
      json: { status: 'pending' },
    });
  });
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  await page.clock.install();
  await applyCustomMonthlyFilter(page);
  await expect.poll(() => attempts).toBe(1);
  await page.getByRole('button', { name: 'Reset options', exact: true }).click();
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  await page.clock.fastForward(3000);
  expect(attempts).toBe(1);
  expect(errors).toEqual([]);
});

test('SNR polling has a bounded total deadline', async ({ page }) => {
  const { errors } = await installMocks(page);
  let attempts = 0;
  await page.route('**/api/scanner?**', async (route) => {
    const filters = new URL(route.request().url()).searchParams.get('filters') ?? '';
    if (!filters.includes(RESISTANCE_FIELD)) return route.fallback();
    attempts += 1;
    await route.fulfill({
      status: 202,
      headers: { 'retry-after': '2' },
      json: { status: 'pending' },
    });
  });
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  await page.clock.install();
  await applyCustomMonthlyFilter(page);
  await expect.poll(() => attempts).toBe(1);
  await page.clock.fastForward(5 * 60_000);
  await expect(
    page.getByText('Scanner is taking longer than expected. Please retry.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Apple Inc.', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('custom SNR exports prewarm with GET polls and submit only one export POST', async ({
  page,
}) => {
  const { errors } = await installMocks(page);
  let prewarming = false;
  let polls = 0;
  let posts = 0;
  const sequence: string[] = [];
  await page.route('**/api/scanner?**', async (route) => {
    if (!prewarming) return route.fallback();
    polls += 1;
    sequence.push(`GET ${polls}`);
    if (polls <= 2) {
      await route.fulfill({
        status: 202,
        headers: { 'retry-after': '1' },
        json: { status: 'pending' },
      });
      return;
    }
    await route.fallback();
  });
  await page.route('**/api/scanner/export/csv', async (route) => {
    posts += 1;
    sequence.push('POST');
    expect(route.request().method()).toBe('POST');
    await route.fulfill({ status: 200, contentType: 'text/csv', body: 'Symbol\nAAPL\n' });
  });
  await page.goto('/scanner');
  await applyCustomMonthlyFilter(page);
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  prewarming = true;
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export scanner results as CSV', exact: true }).click();
  const download = await downloadPromise;
  expect(sequence).toEqual(['GET 1', 'GET 2', 'GET 3', 'POST']);
  expect(posts).toBe(1);
  await download.delete();
  expect(errors).toEqual([]);
});

test('SNR pending export responses never download JSON as CSV', async ({ page }) => {
  const { errors } = await installMocks(page);
  let posts = 0;
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await page.route('**/api/scanner/export/csv', async (route) => {
    posts += 1;
    await route.fulfill({ status: 202, json: { status: 'pending' } });
  });
  await page.goto('/scanner');
  await applyCustomMonthlyFilter(page);
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Export scanner results as CSV', exact: true }).click();
  await expect(
    page.getByText('Scanner results are still being prepared. Please retry the export shortly.', {
      exact: true,
    }),
  ).toBeVisible();
  expect(posts).toBe(1);
  expect(downloads).toEqual([]);
  expect(errors).toEqual([]);
});

test('SNR scanner retains independent periods and timeframes with accurate distance filters', async ({
  page,
}) => {
  const { submitted, errors } = await installMocks(page);
  await page.goto('/scanner');
  let editor = await openFilter(page, 'SNR resistance distance');
  const period = editor.getByRole('textbox', { name: 'Number of bars to go back' });
  await expect(period).toHaveValue('34');
  expect(
    await editor
      .getByRole('combobox', { name: 'Timeframe' })
      .locator('option')
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
  ).toEqual(['1D', '1W', '1M']);
  await editor.getByRole('combobox', { name: 'Timeframe' }).selectOption('1W');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('3');
  for (const invalid of ['0', '2.5', '501', '']) {
    await period.fill(invalid);
    await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
    await expect(period).toHaveAttribute('aria-invalid', 'true');
  }
  await period.fill('34');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('not-a-percentage');
  await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('Infinity');
  await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('3');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect
    .poll(() => submitted.at(-1))
    .toEqual([
      {
        field: RESISTANCE_FIELD,
        operator: 'between',
        value: '0',
        valueTo: '3',
        length: '34',
        timeframe: '1W',
      },
    ]);
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  await expect(page.getByText('Microsoft Corporation', { exact: true })).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: /SNR resistance.*34.*1W/ })).toBeVisible();

  editor = await openFilter(page, 'SNR resistance distance');
  await editor.getByRole('textbox', { name: 'Number of bars to go back' }).fill('21');
  await editor.getByRole('combobox', { name: 'Timeframe' }).selectOption('1M');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('lte');
  await editor.getByRole('textbox', { name: 'Value', exact: true }).fill('4');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => submitted.at(-1)?.length).toBe(2);
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  await expect(page.getByText('Microsoft Corporation', { exact: true })).toHaveCount(0);
  const applied = page.getByRole('group', { name: 'Applied filters' });
  const weeklyChip = applied.getByRole('button', { name: /SNR resistance 34 1W/ });
  const monthlyChip = applied.getByRole('button', { name: /SNR resistance 21 1M/ });
  await expect(weeklyChip).toBeVisible();
  await expect(monthlyChip).toBeVisible();
  await weeklyChip.click();
  editor = page.getByRole('dialog', { name: 'SNR resistance distance filter' });
  await expect(editor.getByRole('textbox', { name: 'Number of bars to go back' })).toHaveValue(
    '34',
  );
  await expect(editor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('1W');
  await editor.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(weeklyChip).toHaveCount(0);
  await expect(monthlyChip).toBeVisible();
  expect(errors).toEqual([]);
});

test('SNR support reuses percentage distance editor on compact screens', async ({ page }) => {
  const { submitted, errors } = await installMocks(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/scanner');
  const editor = await openFilter(page, 'SNR support distance');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('lte');
  await editor.getByRole('textbox', { name: 'Value', exact: true }).fill('2');
  const bounds = await editor.boundingBox();
  expect(bounds).not.toBeNull();
  if (!bounds) throw new Error('The SNR editor has no visible bounds.');
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect
    .poll(() => submitted.at(-1))
    .toEqual([
      { field: SUPPORT_FIELD, operator: 'lte', value: '2', length: '34', timeframe: '1D' },
    ]);
  await expect(page.getByText('Microsoft Corporation', { exact: true })).toBeVisible();
  await expect(page.getByText('Apple Inc.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('NVIDIA Corporation', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('SNR chart discovers the indicator and persists its source-timeframe settings', async ({
  page,
}) => {
  const { sourceIntervals, errors } = await installMocks(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Indicators, 2 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('SNR');
  await picker.getByRole('menuitemcheckbox', { name: new RegExp(INDICATOR_TITLE) }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  await expect(
    page.getByRole('button', { name: 'Indicators, 3 active', exact: true }),
  ).toBeVisible();
  const legend = page.locator('.indicator-legend-row').filter({
    has: page.getByRole('button', { name: `Settings for ${INDICATOR_TITLE}`, exact: true }),
  });
  await expect(legend).toContainText('SNR 34');
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(6);
  await expect.poll(() => Array.from(sourceIntervals)).toEqual(['1d']);
  const storedIndicator = () =>
    page.evaluate((key) => {
      const state = JSON.parse(localStorage.getItem(key) ?? '{}');
      const active = state.layouts?.find((layout: { id: string }) => layout.id === state.activeId);
      return active?.indicators?.find(
        (indicator: { definitionId: string }) => indicator.definitionId === 'sr-multi-timeframe',
      );
    }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY);
  await expect.poll(async () => (await storedIndicator())?.settings?.period).toBe(34);
  await legend.hover();
  await legend
    .getByRole('button', { name: `Settings for ${INDICATOR_TITLE}`, exact: true })
    .click();
  const settings = page.getByRole('dialog').filter({
    has: page.getByRole('button', { name: 'Close SNR settings', exact: true }),
  });
  await settings.getByLabel('Number of bars to go back', { exact: true }).fill('35');
  await settings.getByRole('tab', { name: 'Style', exact: true }).click();
  for (const timeframe of ['Daily', 'Weekly', 'Monthly']) {
    for (const side of ['Resistance', 'Support']) {
      await expect(
        settings.getByLabel(`${side} ${timeframe} color`, { exact: true }),
      ).toBeVisible();
      await expect(
        settings.getByRole('button', { name: `${side} ${timeframe} line style`, exact: true }),
      ).toBeVisible();
    }
  }
  await settings.getByRole('checkbox', { name: 'Support Weekly', exact: true }).uncheck();
  await expect(settings.getByLabel('Support Weekly color', { exact: true })).toBeDisabled();
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect.poll(async () => (await storedIndicator())?.settings?.period).toBe(35);
  await expect
    .poll(async () => (await storedIndicator())?.settings?.lineVisibility)
    .toEqual({
      quaternaryColor: false,
    });
  await expect(legend).toContainText('SNR 35');
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(5);
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Indicators, 3 active', exact: true }),
  ).toBeVisible();
  await expect(legend).toContainText('SNR 35');
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(5);
  await legend.hover();
  await legend
    .getByRole('button', { name: `Settings for ${INDICATOR_TITLE}`, exact: true })
    .click();
  await settings.getByRole('tab', { name: 'Style', exact: true }).click();
  await expect(
    settings.getByRole('checkbox', { name: 'Support Weekly', exact: true }),
  ).not.toBeChecked();
  await expect(
    settings.getByRole('checkbox', { name: 'Resistance Weekly', exact: true }),
  ).toBeChecked();
  expect(errors).toEqual([]);
});

test('SNR hides stale readings when a source refresh fails and restores confirmed data', async ({
  page,
}) => {
  const { errors, sourceControl } = await installMocks(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Indicators, 2 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('SNR');
  await picker.getByRole('menuitemcheckbox', { name: new RegExp(INDICATOR_TITLE) }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  const legend = page.locator('.indicator-legend-row').filter({
    has: page.getByRole('button', { name: `Settings for ${INDICATOR_TITLE}`, exact: true }),
  });
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(6);
  sourceControl.failDaily = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => sourceControl.failedRequests).toBeGreaterThan(0);
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(0);
  await expect(legend).toContainText('SNR 34');
  sourceControl.failDaily = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(6);
  expect(
    errors.filter(
      (error) =>
        !error.includes('503 (Service Unavailable)') && !error.startsWith('DevTools HTTP 503:'),
    ),
  ).toEqual([]);
});

test('SNR plot styles expose the video choices and persist independently for all six plots', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { errors } = await installMocks(page);
  await addSnrToChart(page);
  let settings = await openSnrStyleSettings(page);
  for (const style of SNR_PLOT_STYLES) {
    const menu = await openSnrPlotMenu(page, 'Resistance Daily');
    await expect(menu.getByRole('menuitemradio')).toHaveText(
      SNR_PLOT_STYLES.map((choice) => choice.label),
    );
    await expect(menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true })).toBeVisible();
    await menu.getByRole('menuitemradio', { name: style.label, exact: true }).click();
    await expect(menu).toHaveCount(0);
    const selectedMenu = await openSnrPlotMenu(page, 'Resistance Daily');
    await expect(
      selectedMenu.getByRole('menuitemradio', { name: style.label, exact: true }),
    ).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(settings).toBeVisible();
  }

  const independentStyles = [
    SNR_PLOT_STYLES[1],
    SNR_PLOT_STYLES[3],
    SNR_PLOT_STYLES[4],
    SNR_PLOT_STYLES[5],
    SNR_PLOT_STYLES[8],
    SNR_PLOT_STYLES[9],
  ];
  for (const [index, row] of SNR_PLOT_ROWS.entries()) {
    const menu = await openSnrPlotMenu(page, row.label);
    const priceLine = menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true });
    await expect(priceLine).not.toBeChecked();
    if (index % 2 === 0) {
      await priceLine.click();
      await expect(priceLine).toBeChecked();
      await expect(menu).toBeVisible();
    }
    await menu
      .getByRole('menuitemradio', { name: independentStyles[index].label, exact: true })
      .click();
  }
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  const expectedStyles = Object.fromEntries(
    SNR_PLOT_ROWS.map((row, index) => [row.key, independentStyles[index].value]),
  );
  await expect.poll(async () => (await storedSnrSettings(page))?.lineStyles).toEqual(expectedStyles);
  await expect.poll(async () => (await storedSnrSettings(page))?.linePriceLines).toEqual({
    color: true,
    tertiaryColor: true,
    quinaryColor: true,
  });

  await page.reload();
  settings = await openSnrStyleSettings(page);
  for (const [index, row] of SNR_PLOT_ROWS.entries()) {
    const menu = await openSnrPlotMenu(page, row.label);
    await expect(
      menu.getByRole('menuitemradio', { name: independentStyles[index].label, exact: true }),
    ).toBeChecked();
    await expect(menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true })).toHaveAttribute(
      'aria-checked',
      String(index % 2 === 0),
    );
    await page.keyboard.press('Escape');
    await expect(settings).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('SNR plot style edits respect Cancel and Defaults', async ({ page }) => {
  const { errors } = await installMocks(page);
  await addSnrToChart(page);
  let settings = await openSnrStyleSettings(page);
  let menu = await openSnrPlotMenu(page, 'Support Monthly');
  await menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true }).click();
  await menu.getByRole('menuitemradio', { name: 'Circles', exact: true }).click();
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect.poll(async () => (await storedSnrSettings(page))?.lineStyles?.senaryColor).toBe('dots');

  settings = await openSnrStyleSettings(page);
  menu = await openSnrPlotMenu(page, 'Support Monthly');
  await menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true }).click();
  await menu.getByRole('menuitemradio', { name: 'Area', exact: true }).click();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(async () => (await storedSnrSettings(page))?.lineStyles?.senaryColor).toBe('dots');
  await expect.poll(async () => (await storedSnrSettings(page))?.linePriceLines?.senaryColor).toBe(true);

  settings = await openSnrStyleSettings(page);
  await settings.getByRole('button', { name: 'Defaults', exact: true }).click();
  menu = await openSnrPlotMenu(page, 'Support Monthly');
  await expect(menu.getByRole('menuitemradio', { name: 'Line', exact: true })).toBeChecked();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true })).not.toBeChecked();
  await page.keyboard.press('Escape');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(async () => (await storedSnrSettings(page))?.lineStyles?.senaryColor).toBe('dots');

  settings = await openSnrStyleSettings(page);
  await settings.getByRole('button', { name: 'Defaults', exact: true }).click();
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect.poll(async () => (await storedSnrSettings(page))?.lineStyles ?? {}).toEqual({});
  await expect.poll(async () => (await storedSnrSettings(page))?.linePriceLines ?? {}).toEqual({});
  await page.reload();
  await openSnrStyleSettings(page);
  menu = await openSnrPlotMenu(page, 'Support Monthly');
  await expect(menu.getByRole('menuitemradio', { name: 'Line', exact: true })).toBeChecked();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true })).not.toBeChecked();
  expect(errors).toEqual([]);
});

test('SNR plot menus support keyboard navigation, dismissal, and disabled hidden rows', async ({
  page,
}) => {
  const { errors } = await installMocks(page);
  await addSnrToChart(page);
  const settings = await openSnrStyleSettings(page);
  const trigger = settings.getByRole('button', { name: 'Resistance Daily line style', exact: true });
  await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
  await trigger.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Resistance Daily plot style', exact: true });
  await expect(menu.getByRole('menuitemradio', { name: 'Line', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitemradio', { name: 'Line with breaks', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitemradio', { name: 'Line', exact: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitemradio', { name: 'Circles', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true })).toBeChecked();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('menuitemradio', { name: 'Circles', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(settings).toBeVisible();
  await trigger.click();
  await settings.getByRole('tab', { name: 'Style', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(settings).toBeVisible();
  await settings.getByRole('checkbox', { name: 'Resistance Daily', exact: true }).uncheck();
  await expect(trigger).toBeDisabled();
  await expect(settings.getByLabel('Resistance Daily color', { exact: true })).toBeDisabled();
  await settings.getByRole('checkbox', { name: 'Resistance Daily', exact: true }).check();
  await expect(trigger).toBeEnabled();
  await trigger.click();
  await expect(menu.getByRole('menuitemradio', { name: 'Circles', exact: true })).toBeChecked();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Price line', exact: true })).toBeChecked();
  expect(errors).toEqual([]);
});

for (const theme of ['dark', 'light'] as const) {
  for (const viewport of [
    { label: 'desktop', width: 1280, height: 900 },
    { label: 'compact', width: 390, height: 844 },
  ]) {
    test(`SNR plot style menu fits the ${theme} ${viewport.label} viewport`, async ({ page }) => {
      const { errors } = await installMocks(page);
      await addSnrToChart(page);
      await page.evaluate(
        ({ key, theme }) => {
          const state = JSON.parse(localStorage.getItem(key) ?? '{}');
          for (const layout of state.layouts ?? []) layout.theme = theme;
          localStorage.setItem(key, JSON.stringify(state));
        },
        { key: TEST_ACCOUNT_LAYOUT_STORAGE_KEY, theme },
      );
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.reload();
      await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', theme);
      const settings = await openSnrStyleSettings(page);
      const menu = await openSnrPlotMenu(page, 'Support Monthly');
      const bounds = await menu.boundingBox();
      expect(bounds).not.toBeNull();
      if (!bounds) throw new Error('The SNR plot style menu has no visible bounds.');
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
      await expect(menu.getByRole('menuitemradio')).toHaveCount(11);
      await page.screenshot({
        path: `test-results/snr-plot-styles/snr-plot-menu-${theme}-${viewport.label}.png`,
      });
      await menu.getByRole('menuitemradio', { name: 'Circles', exact: true }).click();
      await expect(menu).toHaveCount(0);
      await expect(settings).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
}
