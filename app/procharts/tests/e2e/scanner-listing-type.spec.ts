import { expect, test, type Page } from '@playwright/test';

import { SCANNER_COUNTRIES } from '../../features/scanner/lib/scanner-countries';
import {
  DEFAULT_SCANNER_FILTERS,
  matchesScannerFieldFilter,
  type ScannerFieldFilter,
  type ScannerListingType,
  type ScannerRow,
} from '../../lib/scanner';
import { refuseInvalidScannerRequest } from './support/scanner-request-validation';
import { signInAsTestUser } from './support/session';

const makeRow = (
  symbol: string,
  name: string,
  country?: string,
  listingType?: ScannerListingType,
): ScannerRow => ({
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
  ...(country ? { country } : {}),
  ...(listingType ? { listingType } : {}),
});

// What each of these is in production: an ordinary share also listed at home, one listed in the
// US alone, two receipts, a US company, and a fund with neither a country nor a listing type.
const rows = [
  makeRow('TSEM', 'Tower Semiconductor Ltd.', 'Israel', 'Dual-listed'),
  makeRow('CHKP', 'Check Point Software Technologies Ltd.', 'Israel', 'US listing only'),
  makeRow('NICE', 'NICE Ltd', 'Israel', 'Depositary receipt'),
  makeRow('TSM', 'Taiwan Semiconductor Manufacturing', 'Taiwan', 'Depositary receipt'),
  makeRow('AAPL', 'Apple Inc.', 'United States', 'US listing only'),
  makeRow('SPY', 'SPDR S&P 500 ETF Trust'),
];
const NAMES = Object.fromEntries(rows.map((row) => [row.symbol, row.name]));

async function installScannerFixtures(page: Page) {
  await signInAsTestUser(page);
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

async function openFilter(page: Page, label: 'Country' | 'Listing type') {
  await page.getByRole('button', { name: 'Add filter', exact: true }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters', exact: true });
  await catalog.getByRole('button', { name: label, exact: true }).click();
  return page.getByRole('dialog', { name: `${label} filter`, exact: true });
}

/** The chip of one field as the next scan request carries it. */
const nextRequestFilter = (page: Page, field: ScannerFieldFilter['field']) => {
  const filtersOf = (url: string) =>
    JSON.parse(new URL(url).searchParams.get('filters') ?? '[]') as ScannerFieldFilter[];
  return page
    .waitForRequest(
      (request) =>
        new URL(request.url()).pathname === '/api/scanner' &&
        filtersOf(request.url()).some(
          (filter) => filter.field === field && Array.isArray(filter.values),
        ),
    )
    .then((request) => filtersOf(request.url()).find((filter) => filter.field === field));
};

/** Asserts exactly these symbols' rows are on screen. */
const expectRows = async (page: Page, symbols: string[]) => {
  for (const row of rows) {
    const cell = page.getByText(row.name, { exact: true });
    if (symbols.includes(row.symbol)) await expect(cell).toBeVisible();
    else await expect(cell).toHaveCount(0);
  }
};

test('country and listing type checklists narrow to dual-listed Israeli shares', async ({
  page,
}, testInfo) => {
  await installScannerFixtures(page);
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  await page.goto('/scanner');
  await expectRows(page, Object.keys(NAMES));
  const table = page.getByRole('table');
  await expect(table.getByRole('columnheader', { name: 'Country', exact: true })).toHaveCount(0);

  // A country's name finds Country in the catalog; "adr" finds Listing type.
  await page.getByRole('button', { name: 'Add filter', exact: true }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters', exact: true });
  const catalogSearch = catalog.getByRole('searchbox', { name: 'Search available filters' });
  await catalogSearch.fill('israel');
  await expect(catalog.getByRole('button', { name: 'Country', exact: true })).toBeVisible();
  await catalogSearch.fill('adr');
  await expect(catalog.getByRole('button', { name: 'Listing type', exact: true })).toBeVisible();
  await catalog.getByRole('button', { name: 'Close filters' }).click();

  const countryEditor = await openFilter(page, 'Country');
  await expect(countryEditor.locator('[aria-label="Countries"] label')).toHaveText([
    ...SCANNER_COUNTRIES,
  ]);
  await countryEditor.getByRole('searchbox', { name: 'Search countries' }).fill('isr');
  await expect(countryEditor.getByRole('checkbox')).toHaveCount(1);
  let request = nextRequestFilter(page, 'country');
  await countryEditor.getByRole('checkbox', { name: 'Israel', exact: true }).check();
  expect(await request).toEqual({ field: 'country', operator: 'is', value: '', values: ['Israel'] });
  await expectRows(page, ['TSEM', 'CHKP', 'NICE']);
  await countryEditor.getByRole('searchbox').fill('');
  await countryEditor.screenshot({ path: testInfo.outputPath('country-checklist.png') });
  await countryEditor.getByRole('button', { name: 'Close filters' }).click();
  await expect(page.getByRole('button', { name: 'Country is Israel', exact: true })).toBeVisible();
  // The applied chip shows what each row matched on.
  await expect(table.getByRole('columnheader', { name: 'Country', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Israel', exact: true })).toHaveCount(3);

  const listingEditor = await openFilter(page, 'Listing type');
  await expect(listingEditor.locator('[aria-label="Types"] label')).toHaveText([
    'Depositary receipt',
    'Dual-listed',
    'US listing only',
  ]);
  request = nextRequestFilter(page, 'listingType');
  await listingEditor.getByRole('checkbox', { name: 'Dual-listed', exact: true }).check();
  expect(await request).toEqual({
    field: 'listingType',
    operator: 'is',
    value: '',
    values: ['Dual-listed'],
  });
  await expectRows(page, ['TSEM']);
  await expect(
    page.getByRole('button', { name: 'Listing type is Dual-listed', exact: true }),
  ).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Listing type', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Dual-listed', exact: true })).toHaveCount(1);

  // A foreign company that also trades at home is the two groups together.
  request = nextRequestFilter(page, 'listingType');
  await listingEditor.getByRole('checkbox', { name: 'Depositary receipt', exact: true }).check();
  expect((await request)?.values).toEqual(['Depositary receipt', 'Dual-listed']);
  await expectRows(page, ['TSEM', 'NICE']);
  await listingEditor.screenshot({ path: testInfo.outputPath('listing-type-checklist.png') });
  await listingEditor.getByRole('button', { name: 'Close filters' }).click();
  const listingChip = page.getByRole('button', { name: 'Listing type · 2 types', exact: true });
  await expect(listingChip).toHaveAttribute(
    'title',
    'Listing type: Depositary receipt, Dual-listed',
  );

  // Every type ticked still leaves out the fund, which has none.
  await listingChip.click();
  await listingEditor.getByRole('button', { name: 'Select all', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Listing type · 3 types', exact: true })).toBeVisible();
  await expectRows(page, ['TSEM', 'CHKP', 'NICE']);
  await listingEditor.getByRole('button', { name: 'Clear all', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Listing type / })).toHaveCount(0);
  await expect(table.getByRole('columnheader', { name: 'Listing type', exact: true })).toHaveCount(0);
  await expectRows(page, ['TSEM', 'CHKP', 'NICE']);
  expect(consoleErrors).toEqual([]);
});

test('all countries but the United States is one chip, and the Overview view shows both columns', async ({
  page,
}) => {
  await installScannerFixtures(page);
  await page.goto('/scanner');
  const editor = await openFilter(page, 'Country');
  await editor.getByRole('button', { name: 'Select all', exact: true }).click();
  await expect(
    page.getByRole('button', { name: `Country · ${SCANNER_COUNTRIES.length} countries`, exact: true }),
  ).toBeVisible();
  const request = nextRequestFilter(page, 'country');
  await editor.getByRole('checkbox', { name: 'United States', exact: true }).uncheck();
  const values = (await request)?.values ?? [];
  expect(values).toHaveLength(SCANNER_COUNTRIES.length - 1);
  expect(values).not.toContain('United States');
  await expectRows(page, ['TSEM', 'CHKP', 'NICE', 'TSM']);
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  const table = page.getByRole('table');
  await expect(table.getByRole('columnheader', { name: 'Country', exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Listing type', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Taiwan', exact: true })).toHaveCount(1);
  await expect(table.getByRole('cell', { name: 'Depositary receipt', exact: true })).toHaveCount(2);
});

test('a free-text country chip saved earlier keeps its condition and its editor', async ({ page }) => {
  await installScannerFixtures(page);
  await page.addInitScript(
    (saved) => window.localStorage.setItem('procharting.scannerPresets', JSON.stringify(saved)),
    [
      {
        id: 'not-us',
        name: 'Not US',
        createdAt: 1,
        updatedAt: 1,
        tableView: 'custom',
        filters: {
          ...DEFAULT_SCANNER_FILTERS,
          fieldFilters: [{ field: 'country', operator: 'isNot', value: 'United States' }],
        },
      },
      {
        id: 'israel',
        name: 'Israel typed',
        createdAt: 2,
        updatedAt: 2,
        tableView: 'custom',
        filters: {
          ...DEFAULT_SCANNER_FILTERS,
          fieldFilters: [{ field: 'country', operator: 'is', value: 'Israel' }],
        },
      },
    ],
  );
  await page.goto('/scanner');
  const presets = page.getByRole('combobox', { name: 'Saved scanner presets' });
  await presets.selectOption({ label: 'Not US' });
  await expectRows(page, ['TSEM', 'CHKP', 'NICE', 'TSM']);
  const applied = page.getByRole('group', { name: 'Applied filters' });
  await applied.getByRole('button').first().click();
  const editor = page.getByRole('dialog', { name: 'Country filter', exact: true });
  // No box could show "is not United States", so ticking one would replace the condition.
  await expect(editor.getByRole('checkbox')).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveValue('isNot');
  await expect(editor.getByRole('textbox', { name: 'Value' })).toHaveValue('United States');
  await page.keyboard.press('Escape');

  // A typed "is Israel" is a listed name, so it opens ticked.
  await presets.selectOption({ label: 'Israel typed' });
  await expectRows(page, ['TSEM', 'CHKP', 'NICE']);
  await applied.getByRole('button', { name: 'Country is Israel', exact: true }).click();
  await expect(editor.getByRole('checkbox', { name: 'Israel', exact: true })).toBeChecked();
  await expect(editor.locator('input[type="checkbox"]:checked')).toHaveCount(1);
});
