import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_CANDLESTICK_PATTERNS,
  matchesScannerFieldFilter,
  scannerCandlestickPatternColumn,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../lib/scanner';
import { refuseInvalidScannerRequest } from './support/scanner-request-validation';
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
    if (await refuseInvalidScannerRequest(route, url)) return;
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

/** The candlestick chips the next scan request carries, once one lists `pattern`. */
const nextPatternRequest = (page: Page, pattern: string) => {
  const candlestickFilters = (url: string) =>
    (JSON.parse(new URL(url).searchParams.get('filters') ?? '[]') as ScannerFieldFilter[]).filter(
      (filter) => filter.field === 'candlestickPattern',
    );
  return page
    .waitForRequest(
      (request) =>
        new URL(request.url()).pathname === '/api/scanner' &&
        candlestickFilters(request.url()).some((filter) =>
          filter.patterns?.some((id) => id === pattern),
        ),
    )
    .then((request) => candlestickFilters(request.url()));
};

/** Saved screens as a browser that saved them locally holds them. */
const seedLocalPresets = (
  page: Page,
  presets: Array<{ id: string; name: string; fieldFilters: unknown[] }>,
) =>
  page.addInitScript(
    (saved) => window.localStorage.setItem('procharting.scannerPresets', JSON.stringify(saved)),
    presets.map(({ id, name, fieldFilters }, index) => ({
      id,
      name,
      createdAt: index + 1,
      updatedAt: index + 1,
      tableView: 'custom',
      filters: { ...DEFAULT_SCANNER_FILTERS, fieldFilters },
    })),
  );

const patternChip = (patterns: string[], timeframe: string) => ({
  field: 'candlestickPattern',
  operator: 'is',
  value: '',
  patterns,
  timeframe,
});

/** The open menu's box once a ResizeObserver repositioning, if any, has landed. */
const settledBox = async (page: Page, editor: Locator) => {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  return editor.boundingBox();
};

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

test('ticking keeps the chip in its place and the open list where it opened', async ({ page }) => {
  await installScannerFixtures(page);
  await seedLocalPresets(page, [
    {
      id: 'pattern-then-price',
      name: 'Pattern then price',
      fieldFilters: [
        patternChip(['hammerBullish'], '1D'),
        { field: 'price', operator: 'gt', value: '10' },
      ],
    },
  ]);
  await page.goto('/scanner');
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Pattern then price' });
  const applied = page.getByRole('group', { name: 'Applied filters' });
  await applied
    .getByRole('button', { name: 'Pattern · Hammer - Bullish · 1D', exact: true })
    .click();
  const editor = page.getByRole('dialog', { name: 'Candlestick pattern filter', exact: true });
  const opened = await settledBox(page, editor);

  await editor.getByRole('checkbox', { name: 'Doji', exact: true }).check();
  await expect(applied.getByRole('button').first()).toHaveAccessibleName(
    'Pattern · 2 patterns · 1D',
  );
  expect(await settledBox(page, editor)).toEqual(opened);

  // A new interval is a new chip identity: the chip keeps its place, and the menu stays put
  // although the chip it hangs from was replaced.
  await editor.getByRole('combobox', { name: 'Candlestick pattern interval' }).selectOption('1W');
  await expect(applied.getByRole('button').first()).toHaveAccessibleName(
    'Pattern · 2 patterns · 1W',
  );
  expect(await settledBox(page, editor)).toEqual(opened);

  // Clearing removes the chip the menu hangs from; the menu stays where it was.
  await editor.getByRole('button', { name: 'Clear candlestick patterns' }).click();
  await expect(applied.getByRole('button', { name: /^Pattern / })).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Candlestick pattern interval' })).toHaveValue(
    '1W',
  );
  await editor.getByRole('searchbox', { name: 'Search candlestick patterns' }).fill('hammer');
  await expect(editor.getByRole('checkbox')).toHaveCount(2);
  const cleared = await settledBox(page, editor);
  expect({ x: cleared?.x, y: cleared?.y }).toEqual({ x: opened?.x, y: opened?.y });
});

test('a screen loaded while the checklist is open shows its own patterns', async ({ page }) => {
  await installScannerFixtures(page);
  await seedLocalPresets(page, [
    {
      id: 'two-patterns',
      name: 'Two patterns',
      fieldFilters: [patternChip(['engulfingBearish', 'hammerBullish'], '1D')],
    },
    { id: 'doji-daily', name: 'Doji daily', fieldFilters: [patternChip(['doji'], '1D')] },
    { id: 'doji-weekly', name: 'Doji weekly', fieldFilters: [patternChip(['doji'], '1W')] },
  ]);
  await page.goto('/scanner');
  const presets = page.getByRole('combobox', { name: 'Saved scanner presets' });
  await presets.selectOption({ label: 'Two patterns' });
  await page.getByRole('button', { name: 'Pattern · 2 patterns · 1D', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Candlestick pattern filter', exact: true });
  const checked = editor.locator('input[type="checkbox"]:checked');
  const interval = editor.getByRole('combobox', { name: 'Candlestick pattern interval' });
  await expect(checked).toHaveCount(2);

  await presets.selectOption({ label: 'Doji daily' });
  await expect(
    page.getByRole('button', { name: 'Pattern · Doji · 1D', exact: true }),
  ).toBeVisible();
  await expect(editor.getByRole('checkbox', { name: 'Doji', exact: true })).toBeChecked();
  await expect(checked).toHaveCount(1);
  const request = nextPatternRequest(page, 'hammerBullish');
  await editor.getByRole('checkbox', { name: 'Hammer - Bullish', exact: true }).check();
  // The loaded screen's own pattern and the new tick, in the list's order; nothing carried over.
  expect(await request).toEqual([patternChip(['doji', 'hammerBullish'], '1D')]);

  // This screen has no daily chip, so the open daily list has nothing ticked, and an interval
  // change on it must not clear the loaded weekly chip.
  await presets.selectOption({ label: 'Doji weekly' });
  const weeklyChip = page.getByRole('button', { name: 'Pattern · Doji · 1W', exact: true });
  await expect(weeklyChip).toBeVisible();
  await expect(checked).toHaveCount(0);
  await expect(interval).toHaveValue('1D');
  await interval.selectOption('1W');
  await expect(interval).toHaveValue('1W');
  await expect(weeklyChip).toBeVisible();
  await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation', { exact: true })).toHaveCount(0);
});

test('another pattern chip opened while the checklist is open shows its own patterns', async ({
  page,
}) => {
  await installScannerFixtures(page);
  await seedLocalPresets(page, [
    {
      id: 'two-intervals',
      name: 'Two intervals',
      fieldFilters: [patternChip(['hammerBullish'], '1D'), patternChip(['doji'], '1W')],
    },
  ]);
  await page.goto('/scanner');
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Two intervals' });
  const applied = page.getByRole('group', { name: 'Applied filters' });
  await applied
    .getByRole('button', { name: 'Pattern · Hammer - Bullish · 1D', exact: true })
    .click();
  const editor = page.getByRole('dialog', { name: 'Candlestick pattern filter', exact: true });
  await expect(
    editor.getByRole('checkbox', { name: 'Hammer - Bullish', exact: true }),
  ).toBeChecked();

  await applied.getByRole('button', { name: 'Pattern · Doji · 1W', exact: true }).click();
  await expect(editor.getByRole('combobox', { name: 'Candlestick pattern interval' })).toHaveValue(
    '1W',
  );
  await expect(editor.getByRole('checkbox', { name: 'Doji', exact: true })).toBeChecked();
  await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(1);
});
