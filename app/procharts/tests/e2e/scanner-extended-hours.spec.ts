import { expect, test, type Page, type Route } from '@playwright/test';

import { matchesScannerFieldFilter, type ScannerFieldFilter, type ScannerRow } from '../../lib/scanner';
import { refuseInvalidScannerRequest } from './support/scanner-request-validation';
import { signInAsTestUser } from './support/session';

/**
 * Pre-market values and `price` are TradingView's own `america/scan` values for these symbols on
 * 2026-10-01 at 14:22Z (10:22 ET, regular session, 15-minute delayed): `premarket_close`,
 * `_open`, `_high`, `_low`, `_change`, `_change_abs`, `_change_from_open`,
 * `_change_from_open_abs`, `_gap`, `_volume` and `close`.
 * `change` / `changePercent` are derived from those: previous close = `premarket_close` −
 * `premarket_change_abs`, which reproduces TradingView's `premarket_change` and `premarket_gap`.
 * `high`, `low`, `volume`, `quoteVolume`, `gapPercent` and `volumeChangePercent` were not captured;
 * they are illustrative regular-session values so the table's other columns have something to show.
 */
const rows = [
  {
    id: 'STOCK:AAPL', symbol: 'AAPL', name: 'Apple Inc.', assetGroup: 'stocks', venue: 'stocks',
    market: 'NASDAQ', currency: 'USD', price: 329.23, change: -3.79, changePercent: -1.13807,
    high: 333.1, low: 328.9, volume: 18_400_000, quoteVolume: 6_060_000_000,
    gapPercent: -0.46, volumeChangePercent: -12.4,
    premarketPrice: 330, premarketOpen: 332.68, premarketHigh: 333.74, premarketLow: 330,
    premarketChange: -3.02, premarketChangePercent: -0.90685,
    premarketChangeFromOpen: -2.68, premarketChangeFromOpenPercent: -0.80558,
    premarketGapPercent: -0.1021, premarketVolume: 436_660,
  },
  {
    id: 'STOCK:NVDA', symbol: 'NVDA', name: 'NVIDIA Corporation', assetGroup: 'stocks', venue: 'stocks',
    market: 'NASDAQ', currency: 'USD', price: 230.395, change: 2.015, changePercent: 0.882301,
    high: 231.5, low: 229.2, volume: 62_300_000, quoteVolume: 14_350_000_000,
    gapPercent: 0.75, volumeChangePercent: 8.6,
    premarketPrice: 230.04, premarketOpen: 230.38, premarketHigh: 231.07, premarketLow: 229.5,
    premarketChange: 1.66, premarketChangePercent: 0.72686,
    premarketChangeFromOpen: -0.34, premarketChangeFromOpenPercent: -0.14758,
    premarketGapPercent: 0.87573, premarketVolume: 1_441_516,
    // Illustrative: every post-market column was null for every stock at capture (they are empty
    // during the regular session), so these only exercise the post-market fields.
    postmarketPrice: 231.1, postmarketOpen: 230.5, postmarketHigh: 231.4, postmarketLow: 230.2,
    postmarketChange: 0.705, postmarketChangePercent: 0.306, postmarketVolume: 1_250_000,
  },
  {
    id: 'STOCK:MSFT', symbol: 'MSFT', name: 'Microsoft Corporation', assetGroup: 'stocks', venue: 'stocks',
    market: 'NASDAQ', currency: 'USD', price: 518.13, change: 5.23, changePercent: 1.019692,
    high: 519.4, low: 513.1, volume: 7_900_000, quoteVolume: 4_090_000_000,
    gapPercent: 0.25, volumeChangePercent: 4.1,
    premarketPrice: 519.86, premarketOpen: 511.5674, premarketHigh: 521.34, premarketLow: 511.2,
    premarketChange: 6.96, premarketChangePercent: 1.35699,
    premarketChangeFromOpen: 8.2926, premarketChangeFromOpenPercent: 1.62102,
    premarketGapPercent: -0.25982, premarketVolume: 324_947,
  },
  {
    id: 'STOCK:F', symbol: 'F', name: 'Ford Motor Company', assetGroup: 'stocks', venue: 'stocks',
    market: 'NYSE', currency: 'USD', price: 11.9499, change: -0.1101, changePercent: -0.912935,
    high: 12.05, low: 11.92, volume: 21_500_000, quoteVolume: 257_000_000,
    gapPercent: -0.33, volumeChangePercent: -20.7,
    premarketPrice: 12.01, premarketOpen: 12.03, premarketHigh: 12.08, premarketLow: 12.01,
    premarketChange: -0.05, premarketChangePercent: -0.41459,
    premarketChangeFromOpen: -0.02, premarketChangeFromOpenPercent: -0.16625,
    premarketGapPercent: -0.24876, premarketVolume: 453_458,
  },
  {
    id: 'STOCK:PLTR', symbol: 'PLTR', name: 'Palantir Technologies Inc.', assetGroup: 'stocks',
    venue: 'stocks', market: 'NASDAQ', currency: 'USD', price: 190.855, change: 3.805,
    changePercent: 2.034215, high: 191.6, low: 187.8, volume: 24_100_000,
    quoteVolume: 4_600_000_000, gapPercent: 0.72, volumeChangePercent: 15.2,
    premarketPrice: 190.2, premarketOpen: 187.99, premarketHigh: 190.5, premarketLow: 186.2,
    premarketChange: 3.15, premarketChangePercent: 1.68404,
    premarketChangeFromOpen: 2.21, premarketChangeFromOpenPercent: 1.17559,
    premarketGapPercent: 0.50254, premarketVolume: 256_000,
  },
  {
    // No extended-hours fields at all: this row models one of the ~8,350 of 11,669 stocks whose
    // pre-market columns were null at capture. Its regular-session values are illustrative; JPM's
    // own extended-hours values were not recorded.
    id: 'STOCK:JPM', symbol: 'JPM', name: 'JPMorgan Chase & Co.', assetGroup: 'stocks', venue: 'stocks',
    market: 'NYSE', currency: 'USD', price: 312.5, change: 1.2, changePercent: 0.39,
    high: 314, low: 309, volume: 4_100_000, quoteVolume: 1_280_000_000,
    gapPercent: 0.1, volumeChangePercent: -5,
  },
];

const COMPANY_NAMES = rows.map((row) => row.name);

const COMPACT_NUMBER_INPUT_HINT =
  'Use K, M, B, or T for thousands, millions, billions, or trillions.';

/** The 12 Change % bands, copied from `MOVEMENT_PRESETS` in scanner-config.ts. */
const MOVEMENT_BANDS = [
  ['Above 30%', 'Exceptional up'],
  ['Above 20%', 'Very strong up'],
  ['Above 10%', 'Strong up'],
  ['Above 5%', 'Moderate up'],
  ['0% to 5%', 'Weak up'],
  ['Above 0%', 'Up'],
  ['Below 0%', 'Down'],
  ['−5% to 0%', 'Weak down'],
  ['Below −5%', 'Moderate down'],
  ['Below −10%', 'Strong down'],
  ['Below −20%', 'Severe down'],
  ['Below −30%', 'Extreme down'],
] as const;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const fulfillApi = async (route: Route) => {
  const url = new URL(route.request().url());
  if (url.pathname !== '/api/scanner') {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    return;
  }
  if (await refuseInvalidScannerRequest(route, url)) return;
  const fieldFilters = JSON.parse(url.searchParams.get('filters') ?? '[]') as ScannerFieldFilter[];
  // Delegate to the real engine so the mock cannot drift from production semantics.
  const filtered = rows.filter((row) =>
    fieldFilters.every((filter) => matchesScannerFieldFilter(row as unknown as ScannerRow, filter)),
  );
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      rows: filtered, total: filtered.length, offset: 0, limit: 100, updatedAt: Date.now(), warnings: [],
    }),
  });
};

const installMocks = async (page: Page) => {
  await signInAsTestUser(page);
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ status: 200, body: '' }),
  );
  await page.route('**/api/**', fulfillApi);
};

const openScanner = async (page: Page) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();
};

const openCatalog = async (page: Page) => {
  await page.getByRole('button', { name: 'Add filter', exact: true }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters', exact: true });
  await expect(catalog).toBeVisible();
  return catalog;
};

const openEditor = async (page: Page, label: string) => {
  const catalog = await openCatalog(page);
  await catalog.getByRole('button', { name: label, exact: true }).click();
  const editor = page.getByRole('dialog', { name: `${label} filter`, exact: true });
  await expect(editor).toBeVisible();
  return editor;
};

const expectVisibleCompanies = async (page: Page, visible: string[]) => {
  // A new filter empties the table until the debounced refetch lands, so absence is only checked
  // once every expected row is on screen.
  for (const name of visible) await expect(page.getByText(name)).toBeVisible();
  for (const name of COMPANY_NAMES.filter((company) => !visible.includes(company))) {
    await expect(page.getByText(name)).toHaveCount(0);
  }
};

const expectMovementBands = async (page: Page, label: string) => {
  const editor = await openEditor(page, label);
  await expect(editor.locator('[aria-label="Preset conditions"]').getByRole('button')).toHaveCount(
    MOVEMENT_BANDS.length,
  );
  for (const [title, description] of MOVEMENT_BANDS) {
    await expect(
      editor.getByRole('button', { name: new RegExp(`^${escapeRegExp(title)}`) }),
    ).toContainText(description);
  }
  return editor;
};

test('the catalog lists the extended-hours filters under TradingView names', async ({ page }) => {
  await openScanner(page);

  const catalog = await openCatalog(page);
  await expect(
    catalog.getByRole('heading', { name: 'Extended hours · Stocks 17', exact: true }),
  ).toBeVisible();
  for (const name of [
    'Pre-market price',
    'Pre-market open',
    'Pre-market high',
    'Pre-market low',
    'Pre-market change',
    'Pre-market change from open',
    'Pre-market change from open %',
    'Pre-market gap %',
    'Post-market price',
    'Post-market open',
    'Post-market high',
    'Post-market low',
    'Post-market change',
  ]) {
    await expect(catalog.getByRole('button', { name, exact: true })).toBeVisible();
  }
});

test('price fields take USD and percent fields take %, neither with the compact hint', async ({ page }) => {
  await openScanner(page);

  const priceEditor = await openEditor(page, 'Pre-market price');
  // No preset set: the editor opens straight on the condition and value.
  await expect(priceEditor.getByRole('button', { name: 'Manual setup', exact: true })).toHaveCount(0);
  await expect(priceEditor.locator('[data-value-unit]')).toHaveText('USD');
  await expect(priceEditor.locator('[data-value-unit]')).toHaveAttribute('data-value-unit', 'USD');
  await expect(priceEditor.getByText(COMPACT_NUMBER_INPUT_HINT)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(priceEditor).toHaveCount(0);

  const gapEditor = await openEditor(page, 'Pre-market gap %');
  await gapEditor.getByRole('button', { name: 'Manual setup', exact: true }).click();
  await expect(gapEditor.locator('[data-value-unit]')).toHaveAttribute('data-value-unit', '%');
  await expect(gapEditor.locator('[data-value-unit]')).toHaveText('%');
  await expect(gapEditor.getByText(COMPACT_NUMBER_INPUT_HINT)).toHaveCount(0);
});

test('Pre-market gap % opens on the Change % bands, and a band skips symbols without a value', async ({ page }) => {
  await openScanner(page);

  const editor = await expectMovementBands(page, 'Pre-market gap %');
  // "0% to 5%" is inclusive of 0, so a missing gap read as 0 would let JPM through.
  // NVDA +0.88% and PLTR +0.50% pass; AAPL −0.10%, MSFT −0.26% and Ford −0.25% do not.
  await editor.getByRole('button', { name: /^0% to 5%/ }).click();
  await expectVisibleCompanies(page, ['NVIDIA Corporation', 'Palantir Technologies Inc.']);
});

test('Pre-market change % now opens on the Change % bands too', async ({ page }) => {
  await openScanner(page);

  const editor = await expectMovementBands(page, 'Pre-market change %');
  // AAPL −0.91% and Ford −0.41% fell in the pre-market; JPM has no pre-market change.
  await editor.getByRole('button', { name: /^Below 0%/ }).click();
  await expectVisibleCompanies(page, ['Apple Inc.', 'Ford Motor Company']);
});

test('a negative Pre-market gap % keeps only the stocks that gapped down', async ({ page }) => {
  await openScanner(page);

  const editor = await openEditor(page, 'Pre-market gap %');
  await editor.getByRole('button', { name: 'Manual setup', exact: true }).click();
  await editor.getByRole('combobox', { name: 'Condition', exact: true }).selectOption('lt');
  await editor.getByRole('textbox', { name: 'Value', exact: true }).fill('0');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();

  // AAPL −0.10%, MSFT −0.26% and Ford −0.25%; NVDA +0.88%, PLTR +0.50% and JPM (no data) drop out.
  await expectVisibleCompanies(page, ['Apple Inc.', 'Microsoft Corporation', 'Ford Motor Company']);
});

test('Pre-market price screens the last pre-market trade in USD', async ({ page }) => {
  await openScanner(page);

  const editor = await openEditor(page, 'Pre-market price');
  await editor.getByRole('combobox', { name: 'Condition', exact: true }).selectOption('gt');
  await editor.getByRole('textbox', { name: 'Value', exact: true }).fill('300');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();

  // AAPL 330 and MSFT 519.86 pass; NVDA 230.04, PLTR 190.2 and Ford 12.01 do not.
  await expectVisibleCompanies(page, ['Apple Inc.', 'Microsoft Corporation']);
});

test('Post-market price matches only the stock with a post-market trade', async ({ page }) => {
  await openScanner(page);

  const editor = await openEditor(page, 'Post-market price');
  await editor.getByRole('combobox', { name: 'Condition', exact: true }).selectOption('lt');
  await editor.getByRole('textbox', { name: 'Value', exact: true }).fill('1000');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();

  // Every row is under 1000, so a missing post-market price read as 0 would keep all six.
  await expectVisibleCompanies(page, ['NVIDIA Corporation']);
});

test('the Extended hours view shows TradingView columns in order', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openScanner(page);

  await page.getByRole('tab', { name: 'Extended hours', exact: true }).click();
  const table = page.getByRole('region', { name: 'Scanner results', exact: true });
  const headers = table.getByRole('columnheader');
  const labels = [
    'Pre-mkt price',
    'Pre-mkt chg %',
    'Pre-mkt gap %',
    'Pre-mkt vol',
    'Price',
    'Chg %',
    'Gap %',
    'Vol',
    'Vol chg %',
    'Post-mkt price',
    'Post-mkt chg %',
    'Post-mkt vol',
  ];
  await expect(headers).toHaveCount(13);
  // The Symbol header carries the result count as its sublabel.
  await expect(headers.nth(0)).toHaveAccessibleName(/^Symbol/);
  for (const [index, label] of labels.entries()) {
    await expect(headers.nth(index + 1)).toHaveAccessibleName(label);
    await expect(table.getByRole('columnheader', { name: label, exact: true })).toBeVisible();
  }

  // AAPL: real pre-market values, no post-market trade.
  await expect(
    table.getByRole('link', { name: 'Open AAPL chart', exact: true }).getByRole('cell'),
  ).toHaveText([
    /AAPL/, '330.00 USD', '−0.91%', '−0.10%', '436.66K', '329.23 USD', '−1.14%', '−0.46%', '18.4M',
    '−12.40%', '—', '—', '—',
  ]);
  // JPM: no extended-hours data, so every extended-hours cell is a dash rather than 0.
  await expect(
    table.getByRole('link', { name: 'Open JPM chart', exact: true }).getByRole('cell'),
  ).toHaveText([
    /JPM/, '—', '—', '—', '—', '312.50 USD', '+0.39%', '+0.10%', '4.1M', '−5.00%', '—', '—', '—',
  ]);
  // NVDA carries the illustrative post-market values; a signed positive pre-market gap.
  const nvdaCells = table.getByRole('link', { name: 'Open NVDA chart', exact: true }).getByRole('cell');
  await expect(nvdaCells.nth(1)).toHaveText('230.04 USD');
  await expect(nvdaCells.nth(3)).toHaveText('+0.88%');
  await expect(nvdaCells.nth(4)).toHaveText('1.44M');
  await expect(nvdaCells.nth(10)).toHaveText('231.10 USD');
  await expect(nvdaCells.nth(11)).toHaveText('+0.31%');
  await expect(nvdaCells.nth(12)).toHaveText('1.25M');
  // A stock price prints two decimals from 1 up, as TradingView's screener does.
  const fordCells = table.getByRole('link', { name: 'Open F chart', exact: true }).getByRole('cell');
  await expect(fordCells.nth(1)).toHaveText('12.01 USD');
  await expect(fordCells.nth(3)).toHaveText('−0.25%');
  await expect(fordCells.nth(5)).toHaveText('11.95 USD');
});
