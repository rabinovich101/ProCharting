import { expect, test, type Page } from '@playwright/test';

import {
  DEFAULT_SCANNER_FILTERS,
  matchesScannerFieldFilter,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../lib/scanner';
import { refuseInvalidScannerRequest } from './support/scanner-request-validation';
import { signInAsTestUser } from './support/session';

/** TradingView's US sectors, in its order: the checklist must offer exactly these rows. */
const SECTORS = [
  'Commercial services',
  'Communications',
  'Consumer durables',
  'Consumer non-durables',
  'Consumer services',
  'Distribution services',
  'Electronic technology',
  'Energy minerals',
  'Finance',
  'Government',
  'Health services',
  'Health technology',
  'Industrial services',
  'Miscellaneous',
  'Non-energy minerals',
  'Process industries',
  'Producer manufacturing',
  'Retail trade',
  'Technology services',
  'Transportation',
  'Utilities',
];

// Rows carry the provider's title case; the checklist sends the picker's sentence case.
const makeRow = (symbol: string, name: string, sector?: string): ScannerRow => ({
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
  ...(sector ? { sector } : {}),
});

const rows = [
  makeRow('AAPL', 'Apple Inc.', 'Technology Services'),
  makeRow('JPM', 'JPMorgan Chase & Co.', 'Finance'),
  makeRow('NVDA', 'NVIDIA Corporation', 'Electronic Technology'),
  makeRow('SPY', 'SPDR S&P 500 ETF Trust'),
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

async function openSectors(page: Page) {
  await page.getByRole('button', { name: 'Add filter', exact: true }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters', exact: true });
  await catalog.getByRole('button', { name: 'Sector', exact: true }).click();
  return page.getByRole('dialog', { name: 'Sector filter', exact: true });
}

/** The sector list the next scan request carries, once one carries a checklist chip. */
const nextSectorRequest = (page: Page) =>
  page
    .waitForRequest((request) => {
      const url = new URL(request.url());
      if (url.pathname !== '/api/scanner') return false;
      const filters = JSON.parse(url.searchParams.get('filters') ?? '[]') as ScannerFieldFilter[];
      return filters.some((filter) => filter.field === 'sector' && Array.isArray(filter.values));
    })
    .then((request) => {
      const filters = JSON.parse(
        new URL(request.url()).searchParams.get('filters') ?? '[]',
      ) as ScannerFieldFilter[];
      return filters.find((filter) => filter.field === 'sector');
    });

const visible = (page: Page, name: string) => page.getByText(name, { exact: true });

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

test('sector checklist ticks several sectors, matches any of them, and persists the list', async ({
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
    await expect(visible(page, 'SPDR S&P 500 ETF Trust')).toBeVisible();

    // A sector's name finds the Sector entry in the catalog, as the one-tap list's rows did.
    await page.getByRole('button', { name: 'Add filter', exact: true }).click();
    const catalog = page.getByRole('dialog', { name: 'Filters', exact: true });
    await catalog.getByRole('searchbox', { name: 'Search available filters' }).fill('finance');
    await expect(catalog.getByRole('button', { name: 'Sector', exact: true })).toBeVisible();
    await catalog.getByRole('button', { name: 'Close filters' }).click();

    const editor = await openSectors(page);
    await expect(editor.getByRole('checkbox')).toHaveCount(SECTORS.length);
    await expect(editor.locator('[aria-label="Sectors"] label')).toHaveText(SECTORS);
    await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(0);

    await editor.getByRole('searchbox', { name: 'Search sectors' }).fill('TECH');
    await expect(editor.getByRole('checkbox')).toHaveCount(3);
    let request = nextSectorRequest(page);
    await editor.getByRole('checkbox', { name: 'Technology services', exact: true }).check();
    expect(await request).toEqual({
      field: 'sector',
      operator: 'is',
      value: '',
      values: ['Technology services'],
    });
    // The menu stays open while the result table follows each tick.
    await expect(editor).toBeVisible();
    await expect(visible(page, 'Apple Inc.')).toBeVisible();
    await expect(visible(page, 'JPMorgan Chase & Co.')).toHaveCount(0);
    await expect(visible(page, 'NVIDIA Corporation')).toHaveCount(0);

    await editor.getByRole('searchbox').fill('fin');
    request = nextSectorRequest(page);
    await editor.getByRole('checkbox', { name: 'Finance', exact: true }).check();
    // Emitted in the list's own order, so one selection is always one query.
    expect((await request)?.values).toEqual(['Finance', 'Technology services']);
    await expect(visible(page, 'JPMorgan Chase & Co.')).toBeVisible();
    await expect(visible(page, 'Apple Inc.')).toBeVisible();
    await expect(visible(page, 'NVIDIA Corporation')).toHaveCount(0);
    await expect(visible(page, 'SPDR S&P 500 ETF Trust')).toHaveCount(0);

    await editor.getByRole('searchbox').fill('');
    await editor.screenshot({ path: testInfo.outputPath('sector-checklist.png') });
    await editor.getByRole('button', { name: 'Close filters' }).click();
    const chip = page.getByRole('button', { name: 'Sector · 2 sectors', exact: true });
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAttribute('title', 'Sector: Finance, Technology services');

    await page.getByRole('textbox', { name: 'Preset name' }).fill('Two sectors');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Preset saved to your account.');
    await page.reload();
    await page
      .getByRole('combobox', { name: 'Saved scanner presets' })
      .selectOption({ label: 'Two sectors' });
    await expect(visible(page, 'JPMorgan Chase & Co.')).toBeVisible();
    await expect(visible(page, 'Apple Inc.')).toBeVisible();
    await expect(visible(page, 'NVIDIA Corporation')).toHaveCount(0);
    await chip.click();
    for (const sector of ['Finance', 'Technology services'])
      await expect(editor.getByRole('checkbox', { name: sector, exact: true })).toBeChecked();
    await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(2);

    await editor.getByRole('searchbox').fill('no sector matches');
    await expect(editor.getByText('No sectors found', { exact: true })).toBeVisible();
    await editor.getByRole('button', { name: 'Select all', exact: true }).click();
    await editor.getByRole('searchbox').fill('');
    await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(SECTORS.length);
    // Every sector ticked still drops a row that has none, so the chip counts rather than says All.
    await expect(page.getByRole('button', { name: 'Sector · 21 sectors', exact: true })).toBeVisible();
    await expect(visible(page, 'NVIDIA Corporation')).toBeVisible();
    await expect(visible(page, 'SPDR S&P 500 ETF Trust')).toHaveCount(0);

    await editor.getByRole('button', { name: 'Clear all', exact: true }).click();
    await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Sector /, exact: false })).toHaveCount(0);
    await expect(visible(page, 'SPDR S&P 500 ETF Trust')).toBeVisible();
    expect(diagnostics.runtimeExceptions).toEqual([]);
    expect(diagnostics.consoleErrors).toEqual([]);
    expect(diagnostics.scannerResponses.length).toBeGreaterThan(0);
    expect(diagnostics.scannerResponses.every((status) => status === 200)).toBe(true);
  } finally {
    await testInfo.attach('sector-devtools', {
      body: JSON.stringify(diagnostics, null, 2),
      contentType: 'application/json',
    });
    await devtools.detach();
  }
});

test('a sector chip saved from the one-tap list opens ticked and grows into a list', async ({
  page,
}) => {
  await installScannerFixtures(page);
  await seedLocalPresets(page, [
    {
      id: 'legacy-sector',
      name: 'Legacy sector',
      fieldFilters: [{ field: 'sector', operator: 'is', value: 'Technology services' }],
    },
  ]);
  await page.goto('/scanner');
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Legacy sector' });
  const chip = page.getByRole('button', { name: 'Sector is Technology services', exact: true });
  await expect(chip).toBeVisible();
  // The saved single-value chip still screens: its own rows arrive before anything is ticked.
  await expect(visible(page, 'Apple Inc.')).toBeVisible();
  await expect(visible(page, 'JPMorgan Chase & Co.')).toHaveCount(0);

  await chip.click();
  const editor = page.getByRole('dialog', { name: 'Sector filter', exact: true });
  await expect(
    editor.getByRole('checkbox', { name: 'Technology services', exact: true }),
  ).toBeChecked();
  await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(1);
  const request = nextSectorRequest(page);
  await editor.getByRole('checkbox', { name: 'Finance', exact: true }).check();
  expect(await request).toEqual({
    field: 'sector',
    operator: 'is',
    value: '',
    values: ['Finance', 'Technology services'],
  });
  await page.keyboard.press('Escape');
  // One Sector chip, replaced in place of the saved one rather than added beside it.
  await expect(page.getByRole('button', { name: 'Sector · 2 sectors', exact: true })).toBeVisible();
  await expect(chip).toHaveCount(0);
  await expect(visible(page, 'JPMorgan Chase & Co.')).toBeVisible();
});

test('one ticked sector is named, and the compact checklist stays in the viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installScannerFixtures(page);
  await page.goto('/scanner');
  const editor = await openSectors(page);
  await editor.getByRole('checkbox', { name: 'Finance', exact: true }).check();
  await expect(visible(page, 'JPMorgan Chase & Co.')).toBeVisible();
  const bounds = await editor.boundingBox();
  if (!bounds) throw new Error('The sector checklist must be visible');
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
  await expect(editor.getByRole('button', { name: 'Select all', exact: true })).toBeInViewport();
  await page.keyboard.press('Escape');
  const chip = page.getByRole('button', { name: 'Sector is Finance', exact: true });
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute('title', 'Sector is Finance');

  // Unticking the last sector removes the chip rather than leaving an empty one behind.
  await chip.click();
  await editor.getByRole('checkbox', { name: 'Finance', exact: true }).uncheck();
  await expect(chip).toHaveCount(0);
  await expect(visible(page, 'SPDR S&P 500 ETF Trust')).toBeVisible();
});

test('a free-text is-not chip opens in the manual editor, not as an empty checklist', async ({
  page,
}) => {
  await installScannerFixtures(page);
  await seedLocalPresets(page, [
    {
      id: 'sector-exclusion',
      name: 'Not finance',
      fieldFilters: [{ field: 'sector', operator: 'isNot', value: 'Finance' }],
    },
  ]);
  await page.goto('/scanner');
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Not finance' });
  await expect(visible(page, 'Apple Inc.')).toBeVisible();
  await expect(visible(page, 'JPMorgan Chase & Co.')).toHaveCount(0);
  await page.getByRole('group', { name: 'Applied filters' }).getByRole('button').first().click();
  const editor = page.getByRole('dialog', { name: 'Sector filter', exact: true });
  // No box could show "is not Finance", so ticking one would silently replace the condition.
  await expect(editor.getByRole('checkbox')).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveValue('isNot');
  await expect(editor.getByRole('textbox', { name: 'Value' })).toHaveValue('Finance');
});

test('ticking keeps the chip in its place and the open list where it opened', async ({ page }) => {
  await installScannerFixtures(page);
  await seedLocalPresets(page, [
    {
      id: 'sector-then-price',
      name: 'Sector then price',
      fieldFilters: [
        { field: 'sector', operator: 'is', value: 'Finance' },
        { field: 'price', operator: 'gt', value: '10' },
      ],
    },
  ]);
  await page.goto('/scanner');
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Sector then price' });
  const applied = page.getByRole('group', { name: 'Applied filters' });
  await applied.getByRole('button', { name: 'Sector is Finance', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Sector filter', exact: true });
  const opened = await editor.boundingBox();

  await editor.getByRole('checkbox', { name: 'Utilities', exact: true }).check();
  await expect(applied.getByRole('button').first()).toHaveAccessibleName('Sector · 2 sectors');
  expect(await editor.boundingBox()).toEqual(opened);

  // Clearing removes the chip the menu hangs from; the menu stays where it was.
  await editor.getByRole('checkbox', { name: 'Finance', exact: true }).uncheck();
  await editor.getByRole('checkbox', { name: 'Utilities', exact: true }).uncheck();
  await expect(applied.getByRole('button', { name: /^Sector / })).toHaveCount(0);
  await editor.getByRole('searchbox', { name: 'Search sectors' }).fill('ser');
  await expect(editor.getByRole('checkbox')).toHaveCount(6);
  const cleared = await editor.boundingBox();
  expect({ x: cleared?.x, y: cleared?.y }).toEqual({ x: opened?.x, y: opened?.y });
});

test('a screen loaded while the checklist is open shows its own sectors', async ({ page }) => {
  await installScannerFixtures(page);
  await seedLocalPresets(page, [
    {
      id: 'two-sectors',
      name: 'Two sectors',
      fieldFilters: [
        { field: 'sector', operator: 'is', value: '', values: ['Finance', 'Technology services'] },
      ],
    },
    {
      id: 'utilities',
      name: 'Utilities only',
      fieldFilters: [{ field: 'sector', operator: 'is', value: '', values: ['Utilities'] }],
    },
  ]);
  await page.goto('/scanner');
  const presets = page.getByRole('combobox', { name: 'Saved scanner presets' });
  await presets.selectOption({ label: 'Two sectors' });
  await page.getByRole('button', { name: 'Sector · 2 sectors', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Sector filter', exact: true });
  await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(2);

  await presets.selectOption({ label: 'Utilities only' });
  await expect(page.getByRole('button', { name: 'Sector is Utilities', exact: true })).toBeVisible();
  await expect(editor.getByRole('checkbox', { name: 'Utilities', exact: true })).toBeChecked();
  await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(1);
  const request = nextSectorRequest(page);
  await editor.getByRole('checkbox', { name: 'Energy minerals', exact: true }).check();
  expect((await request)?.values).toEqual(['Energy minerals', 'Utilities']);
});
