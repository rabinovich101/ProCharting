import { expect, test, type Page } from '@playwright/test';

import {
  SCANNER_CANDLESTICK_PATTERNS,
  matchesScannerFieldFilter,
  scannerCandlestickPatternColumn,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../lib/scanner';
import { signInAsTestUser } from './support/session';

const makeRow = (symbol: string, name: string, signals: Record<string, number>): ScannerRow => ({
  id: `STOCK:${symbol}`,
  symbol,
  name,
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price: 100,
  change: 1,
  changePercent: 1,
  high: 102,
  low: 98,
  volume: 1_000_000,
  quoteVolume: 100_000_000,
  technicals: {
    ...Object.fromEntries(
      SCANNER_CANDLESTICK_PATTERNS.flatMap((pattern) => [
        [scannerCandlestickPatternColumn(pattern.id, '1D'), 0],
        [scannerCandlestickPatternColumn(pattern.id, '1W'), 0],
      ]),
    ),
    ...signals,
  },
});

const rows = [
  makeRow('AAPL', 'Apple Inc.', {
    [scannerCandlestickPatternColumn('hammerBullish', '1D')]: 1,
    [scannerCandlestickPatternColumn('doji', '1W')]: 1,
  }),
  makeRow('NVDA', 'NVIDIA Corporation', {
    [scannerCandlestickPatternColumn('engulfingBearish', '1D')]: 1,
    [scannerCandlestickPatternColumn('engulfingBearish', '1W')]: 1,
  }),
  makeRow('MSFT', 'Microsoft Corporation', {}),
];

async function installScannerFixtures(page: Page) {
  await signInAsTestUser(page);
  // The browser proves local preset persistence; account requests remain isolated from Supabase.
  await page.route('**/rest/v1/scanner_presets**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  );
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ status: 200, body: '' }),
  );
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/scanner') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }
    const filters = JSON.parse(url.searchParams.get('filters') ?? '[]') as ScannerFieldFilter[];
    const filtered = rows.filter((row) =>
      filters.every((filter) => matchesScannerFieldFilter(row, filter)),
    );
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rows: filtered,
        total: filtered.length,
        offset: 0,
        limit: 100,
        updatedAt: Date.now(),
        warnings: [],
      }),
    });
  });
}

async function openPatterns(page: Page) {
  await page.getByRole('button', { name: 'Add filter', exact: true }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters', exact: true });
  await catalog.getByRole('button', { name: 'Candlestick pattern', exact: true }).click();
  return page.getByRole('dialog', { name: 'Candlestick pattern filter', exact: true });
}

test('candlestick checklist includes every recorded pattern and persists OR selections and interval', async ({
  page,
}, testInfo) => {
  await installScannerFixtures(page);
  const diagnostics = {
    runtimeExceptions: [] as string[],
    consoleErrors: [] as string[],
    scannerResponses: [] as number[],
  };
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Runtime.enable');
  await devtools.send('Network.enable');
  devtools.on('Runtime.exceptionThrown', (event) =>
    diagnostics.runtimeExceptions.push(event.exceptionDetails.text),
  );
  devtools.on('Runtime.consoleAPICalled', (event) => {
    if (event.type === 'error')
      diagnostics.consoleErrors.push(
        event.args.map((argument) => argument.value ?? argument.description ?? '').join(' '),
      );
  });
  devtools.on('Network.responseReceived', (event) => {
    if (new URL(event.response.url).pathname === '/api/scanner')
      diagnostics.scannerResponses.push(event.response.status);
  });
  try {
    await page.goto('/scanner');
    await expect(page.getByText('Microsoft Corporation', { exact: true })).toBeVisible();
    const editor = await openPatterns(page);
    await expect(editor.getByRole('checkbox')).toHaveCount(44);
    await expect(
      editor.getByRole('combobox', { name: 'Candlestick pattern interval' }),
    ).toHaveValue('1D');
    await expect(editor.getByRole('option')).toHaveText([
      '1 minute',
      '5 minutes',
      '15 minutes',
      '30 minutes',
      '1 hour',
      '2 hours',
      '4 hours',
      '1 day',
      '1 week',
      '1 month',
    ]);
    for (const pattern of SCANNER_CANDLESTICK_PATTERNS)
      await expect(editor.getByRole('checkbox', { name: pattern.label, exact: true })).toHaveCount(
        1,
      );
    await editor.getByRole('searchbox', { name: 'Search candlestick patterns' }).fill('HAMMER');
    await expect(editor.getByRole('checkbox')).toHaveCount(2);
    await editor.getByRole('checkbox', { name: 'Hammer - Bullish', exact: true }).check();
    await expect(editor).toBeVisible();
    await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
    await expect(page.getByText('NVIDIA Corporation', { exact: true })).toHaveCount(0);
    await editor.getByRole('searchbox').fill('engulfing');
    await editor.getByRole('checkbox', { name: 'Engulfing - Bearish', exact: true }).check();
    await expect(page.getByText('NVIDIA Corporation', { exact: true })).toBeVisible();
    await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
    await expect(page.getByText('Microsoft Corporation', { exact: true })).toHaveCount(0);
    await editor.getByRole('combobox').selectOption('1W');
    await expect(page.getByText('Apple Inc.', { exact: true })).toHaveCount(0);
    await expect(page.getByText('NVIDIA Corporation', { exact: true })).toBeVisible();
    await editor.getByRole('searchbox').fill('doji');
    await editor.getByRole('checkbox', { name: 'Doji', exact: true }).check();
    await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
    await editor.getByRole('searchbox').fill('');
    await editor.screenshot({ path: testInfo.outputPath('candlestick-light.png') });
    await editor.getByRole('button', { name: 'Close filters' }).click();
    const chip = page.getByRole('button', { name: 'Pattern · 3 patterns · 1W', exact: true });
    await expect(chip).toBeVisible();
    await page.getByRole('textbox', { name: 'Preset name' }).fill('Candlestick weekly');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Preset saved to your account.');
    await page.reload();
    await page
      .getByRole('combobox', { name: 'Saved scanner presets' })
      .selectOption({ label: 'Candlestick weekly' });
    await chip.click();
    await expect(editor.getByRole('combobox')).toHaveValue('1W');
    for (const label of ['Hammer - Bullish', 'Engulfing - Bearish', 'Doji'])
      await expect(editor.getByRole('checkbox', { name: label, exact: true })).toBeChecked();
    await editor.getByRole('searchbox').fill('no pattern matches');
    await expect(editor.getByText('No patterns found', { exact: true })).toBeVisible();
    await editor.getByRole('button', { name: 'Select all', exact: true }).click();
    await editor.getByRole('searchbox').fill('');
    await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(44);
    await editor.getByRole('button', { name: 'Clear all', exact: true }).click();
    await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(0);
    await expect(page.getByText('Microsoft Corporation', { exact: true })).toBeVisible();
    expect(diagnostics.runtimeExceptions).toEqual([]);
    expect(diagnostics.consoleErrors).toEqual([]);
    expect(diagnostics.scannerResponses.length).toBeGreaterThan(0);
    expect(diagnostics.scannerResponses.every((status) => status === 200)).toBe(true);
  } finally {
    await testInfo.attach('candlestick-devtools', {
      body: JSON.stringify(diagnostics, null, 2),
      contentType: 'application/json',
    });
    await devtools.detach();
  }
});

test('candlestick intervals remain independent and the compact checklist stays in the viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installScannerFixtures(page);
  await page.goto('/scanner');
  const editor = await openPatterns(page);
  await editor.getByRole('checkbox', { name: 'Hammer - Bullish', exact: true }).check();
  await editor.getByRole('button', { name: 'Close filters' }).click();
  await openPatterns(page);
  await editor.getByRole('combobox').selectOption('1W');
  await editor.getByRole('checkbox', { name: 'Doji', exact: true }).check();
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  const bounds = await editor.boundingBox();
  if (!bounds) throw new Error('The candlestick checklist must be visible');
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
  await expect(editor.getByRole('button', { name: 'Select all', exact: true })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('button', { name: 'Pattern · Hammer - Bullish · 1D', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Pattern · Doji · 1W', exact: true }),
  ).toBeVisible();
  await openPatterns(page);
  await editor.getByRole('combobox').selectOption('1W');
  await expect(editor.getByRole('checkbox', { name: 'Doji', exact: true })).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('button', { name: 'Pattern · Doji · 1W', exact: true }),
  ).toBeVisible();
});
