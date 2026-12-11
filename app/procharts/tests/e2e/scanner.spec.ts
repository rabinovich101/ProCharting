import { readFile } from 'node:fs/promises';

import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

import {
  DEFAULT_SCANNER_FILTERS,
  matchesScannerFieldFilter,
  parseScannerPresetDefinition,
  serializeScannerPresetDefinition,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../lib/scanner';
import { refuseInvalidScannerRequest } from './support/scanner-request-validation';
import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import { signInAsTestUser } from './support/session';

const rows = [
  {
    id: 'STOCK:AAPL',
    symbol: 'AAPL',
    name: 'Apple Inc.',
    assetGroup: 'stocks',
    venue: 'stocks',
    market: 'NASDAQ',
    currency: 'USD',
    price: 210,
    change: 2.5,
    changePercent: 1.2,
    high: 212,
    low: 205,
    volume: 50_000_000,
    quoteVolume: 10_500_000_000,
    indexIds: ['SP:SPX'],
    marketCap: 3_100_000_000_000,
    sector: 'Technology Services',
    peRatio: 31.5,
    rsi: 48,
    technicals: {
      // These ranges make the requested 80%-below-high and 30%-35%-above-low screens select Apple.
      'High.52W': 1050,
      'High.50W': 220,
      'Low.50W': 160,
      // 10% below the 210 close — the far end of the percentage bands.
      SMA20: 189,
      // SMA 150 sits 6.67% under the close and is 2.08% higher than ten bars ago.
      SMA150: 196,
      'SMA150@0': 196,
      'SMA150@10': 192,
      'SMA12|60': 181,
      'SMA26|60': 180,
      'SMA12[1]|60': 179,
      'SMA26[1]|60': 180,
      'EMA12|60': 181,
      'EMA26|60': 180,
      'EMA12[1]|60': 179,
      'EMA26[1]|60': 180,
      // Latest-bar MACD pivot divergence event: daily sell, no 2h event.
      MPD: -1,
      'MPD|120': 0,
      'MPD|1W': 0,
      // Year-anchored VWAP 190 with a deviation of 5: the upper band at x2 is 200, under the
      // 210 close. The Session VWAP sits at 205, also under it.
      VWAP: 205,
      'VWAP@Y': 190,
      'VWAP.sd@Y': 5,
      // BB(50) on 1h is 10% wide from lower to upper, inside the manual 5%-15% band.
      'BB.upper_50|60': 220,
      'BB.lower_50|60': 200,
      ADX: 18,
      'ADX|1W': 27,
      // RSI crossed up through 30 on this bar, and the weekly reading is higher than the daily.
      'RSI[1]': 28,
      'RSI|1W': 55,
      // A bullish MACD crossover: the level came up through both the signal line and zero.
      'MACD.macd': 1.2,
      'MACD.signal': 0.9,
      'MACD.macd[1]': -0.4,
      'MACD.signal[1]': 0.6,
      // ATR 6.3 on a 210 close is 3%; the weekly 10.5 is 5%, so the weekly is the wider one.
      ATR: 6.3,
      'ATR|1W': 10.5,
      // Supertrend is up on every supported timeframe. Daily and 1h are first-candle flips;
      // the other ages make the all-timeframe result columns prove each series is returned.
      STD: 1,
      STA: 1,
      'STD|1': 1,
      'STA|1': 2,
      'STD|5': 1,
      'STA|5': 3,
      'STD|15': 1,
      'STA|15': 4,
      'STD|30': 1,
      'STA|30': 5,
      'STD|60': 1,
      'STA|60': 1,
      'STD|120': 1,
      'STA|120': 7,
      'STD|240': 1,
      'STA|240': 8,
      'STD|1W': 1,
      'STA|1W': 9,
      'STD|1M': 1,
      'STA|1M': 10,
      // S/R Breaks levels: resistance 1% above the 210 close, support 5% below it. A tighter
      // pivot geometry puts resistance further away, and the weekly series is its own answer
      // again, so both the bars and the timeframe change what the filter reads.
      'SRR@15:15': 212.1,
      'SRS@15:15': 199.5,
      'SRR@5:5': 220.5,
      'SRR@15:15|1W': 214.2,
      // The merged S/R Vol zones the filters read: the strongest on each side, its 1-10 score,
      // and a bitmask of the timeframes that found it (1 = D, 2 = W, 4 = M). The resistance is
      // a daily-only zone rated 4, the support one all three timeframes found, rated 9.
      SRVZR: 214.2,
      'SRVZR.score': 4,
      'SRVZR.tiers': 1,
      SRVZS: 201.6,
      'SRVZS.score': 9,
      'SRVZS.tiers': 7,
      // The per-tier keys the zones replaced. Still written beside them, still read from a row
      // the v9 rebuild has not reached yet.
      SRVR: 214.2,
      'SRVR.score': 4,
      SRVS: 201.6,
      'SRVS.score': 6,
      'SRVR@W': 216.3,
      'SRVR.score@W': 7,
      'SRVS@W': 199.5,
      'SRVS.score@W': 9,
      'SRVR@M': 231,
      'SRVR.score@M': 8,
      'SRVS@M': 189,
      'SRVS.score@M': 10,
      // Nearest Auto Trend Lines: a resistance 5% above the close that price is still under,
      // and a support 5% below it. The `…X` companions are the previous bar's close − line.
      ATLR: 220.5,
      ATLS: 199.5,
      ATLRX: 1.4,
      ATLSX: 8.2,
      'ATLR|1W': 231,
    },
    earningsNextDate: Date.parse('2026-08-01'),
    color: '#a2aaad',
    iconUrl:
      'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"%3E%3Ccircle cx="12" cy="12" r="12" fill="%23000000"/%3E%3C/svg%3E',
  },
  {
    id: 'STOCK:NVDA',
    symbol: 'NVDA',
    name: 'NVIDIA Corporation',
    assetGroup: 'stocks',
    venue: 'stocks',
    market: 'NASDAQ',
    currency: 'USD',
    price: 180,
    change: 6,
    changePercent: 3.45,
    changePercent1w: 2.4,
    changePercent1m: -0.15,
    high: 182,
    low: 174,
    volume: 80_000_000,
    quoteVolume: 14_400_000_000,
    indexIds: ['NASDAQ:NDX'],
    marketCap: 4_200_000_000_000,
    sector: 'Electronic Technology',
    peRatio: 45.6,
    rsi: 61.2,
    technicals: {
      'High.52W': 300,
      'High.50W': 300,
      'Low.50W': 160,
      // Only 1% below the 180 close — hugging price.
      SMA20: 178.2,
      // The same 6.67% under the close as Apple, but a SMA 150 that is 2.33% lower than
      // ten bars ago: the band alone cannot tell the two apart, the slope can.
      SMA150: 168,
      'SMA150@0': 168,
      'SMA150@10': 172,
      'SMA12|60': 179,
      'SMA26|60': 180,
      'SMA12[1]|60': 181,
      'SMA26[1]|60': 180,
      'EMA12|60': 179,
      'EMA26|60': 180,
      'EMA12[1]|60': 181,
      'EMA26[1]|60': 180,
      // NVIDIA's pivot divergence mirrors Apple's, so a buy chip selects the other row.
      MPD: 1,
      'MPD|120': -1,
      'MPD|1W': -1,
      // NVIDIA's wider BB(50) spread falls outside the same 5%-15% comparison.
      'BB.upper_50|60': 220,
      'BB.lower_50|60': 170,
      ADX: 32,
      'ADX|1W': 22,
      // No crossing: RSI was already above 30, and the weekly reading is the higher one.
      'RSI[1]': 44,
      'RSI|1W': 70,
      // The mirror of Apple's: the level came down through both the signal line and zero.
      'MACD.macd': -0.5,
      'MACD.signal': 0.2,
      'MACD.macd[1]': 0.3,
      'MACD.signal[1]': 0.1,
      // ATR 9 on a 180 close is 5%, above Apple's 3%, and above its own weekly 5.4 -> 3%.
      ATR: 9,
      'ATR|1W': 5.4,
      // NVIDIA has already spent five daily candles in its up trend and is down on 1W, so it
      // fails both the first-candle scan and an otherwise-up all-timeframe alignment.
      STD: 1,
      STA: 5,
      'STD|1': 1,
      'STA|1': 2,
      'STD|5': 1,
      'STA|5': 3,
      'STD|15': 1,
      'STA|15': 4,
      'STD|30': 1,
      'STA|30': 5,
      'STD|60': 1,
      'STA|60': 6,
      'STD|120': 1,
      'STA|120': 7,
      'STD|240': 1,
      'STA|240': 8,
      'STD|1W': -1,
      'STA|1W': 2,
      'STD|1M': 1,
      'STA|1M': 10,
      // Already 1% through its resistance, and 10% clear of support.
      'SRR@15:15': 178.2,
      'SRS@15:15': 162,
      // Price is already through its one zone, so this row has a resistance zone and no support
      // at all — the per-tier `SRVS` beside it must not stand in for the support it lacks.
      SRVZR: 176.4,
      'SRVZR.score': 3,
      'SRVZR.tiers': 1,
      SRVR: 176.4,
      'SRVR.score': 3,
      SRVS: 171,
      'SRVS.score': 5,
      // Through its resistance trend line by 1%, and it was under it on the previous bar —
      // the breakout the cross conditions are for.
      ATLR: 178.2,
      ATLS: 162,
      ATLRX: -0.6,
      ATLSX: 14.5,
    },
    earningsNextDate: Date.parse('2026-08-20'),
    color: '#76b900',
    iconUrl: '/missing-asset-logo.svg',
  },
  {
    id: 'BTCUSDT',
    symbol: 'BTCUSDT',
    name: 'Bitcoin / Tether',
    assetGroup: 'spot',
    venue: 'binance-spot',
    market: 'Binance',
    currency: 'USDT',
    price: 65_000,
    change: -1_000,
    changePercent: -1.51,
    high: 67_000,
    low: 64_500,
    volume: 20_000,
    quoteVolume: 1_300_000_000,
    sector: undefined,
    peRatio: undefined,
    rsi: undefined,
    earningsNextDate: undefined,
    color: '#f7931a',
  },
  {
    id: 'INDEX:^GSPC',
    symbol: '^GSPC',
    name: 'S&P 500',
    assetGroup: 'indices',
    venue: 'indices',
    market: 'SNP',
    currency: 'USD',
    price: 6_100,
    change: 20,
    changePercent: 0.33,
    high: 6_120,
    low: 6_050,
    volume: 2_000_000_000,
    quoteVolume: 12_200_000_000_000,
    sector: undefined,
    peRatio: undefined,
    rsi: undefined,
    earningsNextDate: undefined,
    color: '#2962ff',
  },
  {
    id: 'BINANCE_FUTURES:ETHUSDT',
    symbol: 'ETHUSDT',
    name: 'ETH / USDT',
    assetGroup: 'futures',
    venue: 'binance-futures',
    market: 'Binance USD-M',
    currency: 'USDT',
    price: 3_500,
    change: 105,
    changePercent: 3.1,
    high: 3_560,
    low: 3_360,
    volume: 600_000,
    quoteVolume: 2_100_000_000,
    sector: undefined,
    peRatio: undefined,
    rsi: undefined,
    earningsNextDate: undefined,
    color: '#627eea',
  },
] as const;

const fulfillScannerExport = async (route: Route) => {
  const format = new URL(route.request().url()).pathname.endsWith('/pdf') ? 'pdf' : 'csv';
  const filename = `tradingvoo-scanner-test.${format}`;
  await route.fulfill({
    status: 200,
    headers: {
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Type': format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8',
    },
    body:
      format === 'pdf'
        ? '%PDF-1.7\nscanner test report\n%%EOF\n'
        : '\uFEFF"Symbol","Name"\r\n"AAPL","Apple Inc."\r\n',
  });
};

const fulfillApi = async (route: Route) => {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith('/api/scanner/export/')) {
    await route.fallback();
    return;
  }
  if (url.pathname === '/api/scanner') {
    if (await refuseInvalidScannerRequest(route, url)) return;
    const groups = (url.searchParams.get('assets') ?? 'stocks').split(',');
    const indexIds = (url.searchParams.get('indexes') ?? '').split(',').filter(Boolean);
    const query = (url.searchParams.get('query') ?? '').toUpperCase();
    const minChange = Number(url.searchParams.get('minChange') || '-Infinity');
    const fieldFilters = JSON.parse(url.searchParams.get('filters') ?? '[]') as Array<{
      field: string;
      operator: string;
      value: string;
      valueTo?: string;
      length?: string;
      length2?: string;
      timeframe?: string;
      slopeOperator?: string;
      slopeLookback?: string;
    }>;
    const sort = url.searchParams.get('sort') ?? 'quoteVolume';
    const direction = url.searchParams.get('direction') === 'asc' ? 1 : -1;
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 100);
    const filtered = rows
      .filter((row) => groups.includes(row.assetGroup))
      .filter(
        (row) =>
          indexIds.length === 0 ||
          ('indexIds' in row && row.indexIds.some((indexId) => indexIds.includes(indexId))),
      )
      .filter(
        (row) => !query || `${row.symbol} ${row.name} ${row.market}`.toUpperCase().includes(query),
      )
      .filter((row) => row.changePercent >= minChange)
      .filter((row) =>
        // Delegate to the real engine so the mock cannot drift from production semantics.
        fieldFilters.every((filter) =>
          matchesScannerFieldFilter(row as unknown as ScannerRow, filter as ScannerFieldFilter),
        ),
      )
      .sort((left, right) => {
        const leftValue = sort === 'symbol' ? left.symbol : Number(left[sort as keyof typeof left]);
        const rightValue =
          sort === 'symbol' ? right.symbol : Number(right[sort as keyof typeof right]);
        return (
          (typeof leftValue === 'string'
            ? leftValue.localeCompare(String(rightValue))
            : leftValue - Number(rightValue)) * direction
        );
      });
    const total = filtered.length;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rows: filtered.slice(offset, offset + limit),
        total,
        offset,
        limit,
        updatedAt: Date.now(),
        warnings: [],
      }),
    });
    return;
  }

  if (url.pathname === '/api/binance') {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    return;
  }

  if (url.pathname.includes('ticker')) {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ tickers: [] }),
    });
    return;
  }

  await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
};

const installMocks = async (page: Page) => {
  // `/scanner` sits behind `AuthGate`, and the chart page reached from it keeps
  // timeframes and indicators behind an account.
  await signInAsTestUser(page);

  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ status: 200, body: '' }),
  );
  await page.route('**/api/scanner/export/**', fulfillScannerExport);
  await page.route('**/api/**', fulfillApi);
};

const fulfillEmptyScanner = async (route: Route, warnings: string[] = []) => {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      rows: [],
      total: 0,
      offset: 0,
      limit: 100,
      updatedAt: Date.now(),
      warnings,
    }),
  });
};

const addScannerFilter = async (page: Page, filterName: string) => {
  await page.getByRole('button', { name: 'Add filter' }).click();
  await page
    .getByRole('dialog', { name: 'Filters' })
    .getByRole('button', { name: filterName, exact: true })
    .click();
};

/** The one Auto Trend Lines catalog entry, plus the Side control that picks which line. */
const TRENDLINE_FILTER = 'Distance to support/resistance (Auto Trend Lines) %';
const TRENDLINE_DIALOG = `${TRENDLINE_FILTER} filter`;

const addTrendlineFilter = async (page: Page, side: 'resistance' | 'support') => {
  await addScannerFilter(page, TRENDLINE_FILTER);
  if (side === 'support') {
    await page
      .getByRole('dialog', { name: TRENDLINE_DIALOG })
      .getByRole('combobox', { name: 'Side' })
      .selectOption('trendlineSupportDistance');
  }
};

/** The geometry a filter opened from /scanner carries when the chart has no study of its own. */
const SCANNER_TRENDLINE_OPTIONS = {
  pivotBars: 8,
  lookbackBars: 15_000,
  minTouches: 2,
  maxLinesPerSide: 3,
  atrTolerance: 0.4,
  minLengthBars: 0,
  maxLengthBars: 15_000,
};

/**
 * A filter carrying a geometry reads a signed column key -- `ATLR@8:15000:…` rather than the bare
 * `ATLR` a scan on the shipped defaults reads. The fixture's lines stand for "the nearest line"
 * regardless of how it was found, so every Auto Trend Line key is mirrored under that signature
 * instead of being written twice and left to drift.
 */
const TRENDLINE_KEY_SUFFIX = `@${[
  SCANNER_TRENDLINE_OPTIONS.pivotBars,
  SCANNER_TRENDLINE_OPTIONS.lookbackBars,
  SCANNER_TRENDLINE_OPTIONS.minTouches,
  SCANNER_TRENDLINE_OPTIONS.maxLinesPerSide,
  SCANNER_TRENDLINE_OPTIONS.atrTolerance,
  SCANNER_TRENDLINE_OPTIONS.minLengthBars,
  SCANNER_TRENDLINE_OPTIONS.maxLengthBars,
].join(':')}`;

for (const row of rows) {
  const technicals = (row as { technicals?: Record<string, number> }).technicals;
  if (!technicals) continue;
  for (const [key, value] of Object.entries(technicals)) {
    const parts = /^(ATL[A-Z]+)(\|.+)?$/.exec(key);
    if (parts) technicals[`${parts[1]}${TRENDLINE_KEY_SUFFIX}${parts[2] ?? ''}`] = value;
  }
}

/** The geometry a zone filter opened from /scanner carries when the chart has no S/R Vol study. */
const SCANNER_VOLUME_ZONE_OPTIONS = {
  pivotBars: 20,
  maxLevels: 8,
  minScore: 2,
  lookbackBars: 300,
  fibWeightPercent: 30,
  mergePercent: 3.31,
};

/**
 * The zone mirror of `TRENDLINE_KEY_SUFFIX`, with one shape difference: a zone carries no
 * timeframe at all, and the signature lands before the `.score`/`.tiers` tail rather than after
 * it. Without the mirror a filter carrying geometry reads keys no fixture row has, and every
 * zone assertion below would pass on an empty table.
 */
const VOLUME_ZONE_KEY_SUFFIX = `@${[
  SCANNER_VOLUME_ZONE_OPTIONS.pivotBars,
  SCANNER_VOLUME_ZONE_OPTIONS.maxLevels,
  SCANNER_VOLUME_ZONE_OPTIONS.minScore,
  SCANNER_VOLUME_ZONE_OPTIONS.lookbackBars,
  SCANNER_VOLUME_ZONE_OPTIONS.fibWeightPercent,
  SCANNER_VOLUME_ZONE_OPTIONS.mergePercent,
].join(':')}`;

for (const row of rows) {
  const technicals = (row as { technicals?: Record<string, number> }).technicals;
  if (!technicals) continue;
  for (const [key, value] of Object.entries(technicals)) {
    const parts = /^(SRVZ[RS])(\.score|\.tiers)?$/.exec(key);
    if (parts) technicals[`${parts[1]}${VOLUME_ZONE_KEY_SUFFIX}${parts[2] ?? ''}`] = value;
  }
  // The server marks every series it ran the zone maths over, found or not, so a row with no zone
  // on one side reads as searched rather than as not yet computed.
  technicals[`SRVZOK${VOLUME_ZONE_KEY_SUFFIX}`] = 1;
}

test('migrates legacy and current saved-screen definitions', () => {
  const legacyFilters = {
    ...DEFAULT_SCANNER_FILTERS,
    assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
    fieldFilters: [],
  };
  expect(parseScannerPresetDefinition(legacyFilters)).toEqual({
    filters: legacyFilters,
    tableView: 'custom',
  });

  const currentDefinition = { filters: legacyFilters, tableView: 'technicals' as const };
  expect(parseScannerPresetDefinition(currentDefinition)).toEqual(currentDefinition);
  expect(
    serializeScannerPresetDefinition({
      id: 'screen-id',
      name: 'Current screen',
      ...currentDefinition,
      createdAt: 1,
      updatedAt: 2,
    }),
  ).toEqual(currentDefinition);
});

test('loads a legacy local saved screen without a table view', async ({ page }) => {
  await installMocks(page);
  await page.addInitScript(
    ({ filters }) => {
      window.localStorage.setItem(
        'procharting.scannerPresets',
        JSON.stringify([
          {
            id: 'legacy-screen',
            name: 'Legacy screen',
            filters,
            createdAt: 1,
            updatedAt: 2,
          },
        ]),
      );
    },
    {
      filters: {
        ...DEFAULT_SCANNER_FILTERS,
        assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
        query: 'aapl',
        fieldFilters: [],
      },
    },
  );

  await page.goto('/scanner');
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Legacy screen' });
  await expect(page.getByPlaceholder('Search symbols')).toHaveValue('aapl');
  await expect(page.getByRole('tab', { name: 'Custom', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('loads a saved screen without a condition the scanner cannot read, and names it', async ({
  page,
}) => {
  await installMocks(page);
  // `/api/scanner` refuses an unreadable value with a 400, so a screen saved before the editor
  // refused one would otherwise fail every scan it starts.
  const readable = { field: 'price', operator: 'gte', value: '5' };
  await page.addInitScript(
    ({ filters }) => {
      window.localStorage.setItem(
        'procharting.scannerPresets',
        JSON.stringify([
          { id: 'unreadable-cap', name: 'Unreadable cap', filters, createdAt: 1, updatedAt: 2 },
        ]),
      );
    },
    {
      filters: {
        ...DEFAULT_SCANNER_FILTERS,
        assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
        fieldFilters: [{ field: 'marketCap', operator: 'gt', value: '1C' }, readable],
      },
    },
  );

  await page.goto('/scanner');
  const presetRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('filters') === JSON.stringify([readable])
    );
  });
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Unreadable cap' });
  await presetRequest;
  await expect(page.getByRole('status')).toHaveText(
    'Loaded Unreadable cap. Removed a condition the scanner cannot read: Mkt cap "1C".',
  );
  const appliedFilters = page.getByRole('group', { name: 'Applied filters' });
  await expect(
    appliedFilters.getByRole('button', { name: 'Price greater than or equal 5' }),
  ).toBeVisible();
  await expect(appliedFilters.getByRole('button', { name: /Mkt cap/ })).toHaveCount(0);
});

test('preserves legacy moving averages and migrates Relative Volume', async ({ page }) => {
  await installMocks(page);
  await page.addInitScript(
    ({ filters }) => {
      window.localStorage.setItem(
        'procharting.scannerPresets',
        JSON.stringify([
          {
            id: 'legacy-moving-averages',
            name: 'Legacy moving averages',
            filters,
            createdAt: 1,
            updatedAt: 2,
          },
        ]),
      );
    },
    {
      filters: {
        ...DEFAULT_SCANNER_FILTERS,
        assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
        fieldFilters: [
          { field: 'sma20', operator: 'gt', value: '100' },
          { field: 'sma50', operator: 'lt', value: '250' },
          { field: 'relativeVolume10d', operator: 'gte', value: '1.25' },
        ],
      },
    },
  );

  await page.goto('/scanner');
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Legacy moving averages' });
  // Moving averages word their conditions the way TradingView does: above / below.
  await expect(page.getByRole('button', { name: 'SMA 20 1D above 100' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'SMA 50 1D below 250' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Rel vol 1D greater than or equal 1.25' }),
  ).toBeVisible();
});

test('opens from the existing rail icon and scans multiple asset types', async ({ page }) => {
  await installMocks(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Screeners' }).click();
  await expect(page).toHaveURL(/\/scanner$/);

  const stocks = page.getByRole('button', { name: 'Stocks' });
  const spot = page.getByRole('button', { name: 'Spot crypto' });
  await expect(stocks).toHaveAttribute('aria-pressed', 'true');
  await expect(spot).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('thead th').first()).toContainText('2');
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('Bitcoin / Tether')).toHaveCount(0);

  const appleIcon = page.locator('[data-asset-icon="AAPL"]');
  const nvidiaIcon = page.locator('[data-asset-icon="NVDA"]');
  await expect(appleIcon).toContainText('AA');
  await expect(appleIcon.locator('img')).toBeVisible();
  await expect(nvidiaIcon).toContainText('NV');
  await expect(nvidiaIcon.locator('img')).toHaveCSS('display', 'none');

  await spot.click();
  await expect(spot).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Bitcoin / Tether')).toBeVisible();

  await page.getByRole('button', { name: 'Indices', exact: true }).click();
  await page.getByRole('button', { name: 'Perpetual futures' }).click();
  await expect(page.getByRole('button', { name: 'Indices', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Perpetual futures' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.getByPlaceholder('Search symbols').fill('btc');
  await expect(page.getByText('Bitcoin / Tether')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
});

test('filters stocks by one or more searchable indices', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();

  const trigger = page.getByRole('button', { name: 'Choose indices' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Choose indices' });
  const search = dialog.getByRole('searchbox', { name: 'Search indices' });
  await expect(dialog.getByRole('listbox', { name: 'Indices' })).toBeVisible();

  await search.fill('nasdaq 100');
  const nasdaq100 = dialog.getByRole('checkbox', { name: 'NDX - NASDAQ 100' });
  await expect(nasdaq100).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'SPX - S&P 500' })).toHaveCount(0);

  const nasdaqRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('indexes') === 'NASDAQ:NDX'
    );
  });
  await nasdaq100.check();
  expect(new URL((await nasdaqRequest).url()).searchParams.get('indexes')).toBe('NASDAQ:NDX');
  await expect(dialog).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);

  await search.fill('s&p 500');
  const unionRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('indexes') === 'SP:SPX,NASDAQ:NDX'
    );
  });
  await dialog.getByRole('checkbox', { name: 'SPX - S&P 500' }).check();
  await unionRequest;
  await expect(page.getByRole('button', { name: 'Index: 2 selected' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();

  const resetRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return requestUrl.pathname === '/api/scanner' && requestUrl.searchParams.get('indexes') === '';
  });
  await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
  await resetRequest;
  await expect(page.getByRole('button', { name: 'Choose indices' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Choose indices' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});

// The owner's TradingView screen ticks these five; /scanner must send all five and keep them.
const TRADINGVIEW_SCREEN_INDEXES = [
  'SPX - S&P 500',
  'NDX - NASDAQ 100',
  'DJI - Dow Jones Industrial Average',
  'IXIC - NASDAQ Composite',
  'RUT - Russell 2000',
];
const TRADINGVIEW_SCREEN_INDEX_IDS = 'SP:SPX,NASDAQ:NDX,DJ:DJI,NASDAQ:IXIC,TVC:RUT';

const waitForIndexesRequest = (page: Page, indexes: string) =>
  page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' && requestUrl.searchParams.get('indexes') === indexes
    );
  });

test('sends the five indexes of the TradingView screen and keeps them in a saved screen', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  await page.getByRole('button', { name: 'Choose indices' }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose indices' });
  const allFiveRequest = waitForIndexesRequest(page, TRADINGVIEW_SCREEN_INDEX_IDS);
  for (const name of TRADINGVIEW_SCREEN_INDEXES) {
    await dialog.getByRole('checkbox', { name }).check();
  }
  await allFiveRequest;
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Index: 5 selected' })).toBeVisible();

  await page.getByRole('textbox', { name: 'Preset name' }).fill('TradingView five');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toContainText('Preset saved locally');

  await page.reload();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  const reloadedRequest = waitForIndexesRequest(page, TRADINGVIEW_SCREEN_INDEX_IDS);
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'TradingView five' });
  await reloadedRequest;
  await expect(page.getByRole('button', { name: 'Index: 5 selected' })).toBeVisible();
  await page.getByRole('button', { name: 'Index: 5 selected' }).click();
  for (const name of TRADINGVIEW_SCREEN_INDEXES) {
    await expect(dialog.getByRole('checkbox', { name })).toBeChecked();
  }
});

test('moves a saved analyst rating preset from the old 1 to 5 bounds to its band', async ({
  page,
}) => {
  await installMocks(page);
  await page.addInitScript(
    ({ filters }) => {
      window.localStorage.setItem(
        'procharting.scannerPresets',
        JSON.stringify([
          { id: 'rated', name: 'Rated buys', filters, createdAt: 1, updatedAt: 2 },
        ]),
      );
    },
    {
      filters: {
        ...DEFAULT_SCANNER_FILTERS,
        assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
        fieldFilters: [
          {
            field: 'analystRating',
            operator: 'between',
            value: '1.5000000000000002',
            valueTo: '2.5',
          },
        ],
      },
    },
  );

  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  const migratedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      (requestUrl.searchParams.get('filters') ?? '').includes('analystRating')
    );
  });
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Rated buys' });
  const filters = JSON.parse(
    new URL((await migratedRequest).url()).searchParams.get('filters') ?? '[]',
  ) as Array<Record<string, string>>;
  expect(filters.find((filter) => filter.field === 'analystRating')).toEqual({
    field: 'analystRating',
    operator: 'between',
    value: '1.25',
    valueTo: '1.7499999999999998',
  });
  await expect(page.getByRole('button', { name: 'Analyst rating Buy' })).toBeVisible();
});

/** Serves 205 rows in pages of the requested size and records each requested offset. */
const routeLazyScannerRows = async (page: Page) => {
  const requestOffsets: number[] = [];
  const lazyRows = Array.from({ length: 205 }, (_, index) => {
    const number = String(index + 1).padStart(3, '0');
    return {
      ...rows[0],
      id: `STOCK:TEST${number}`,
      symbol: `TEST${number}`,
      name: `Test stock ${number}`,
      price: 205 - index,
      quoteVolume: 20_000_000_000 - index,
      iconUrl: undefined,
    };
  });

  await page.route('**/api/scanner?**', async (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 100);
    requestOffsets.push(offset);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rows: lazyRows.slice(offset, offset + limit),
        total: lazyRows.length,
        offset,
        limit,
        updatedAt: Date.now(),
        warnings: [],
      }),
    });
  });
  return requestOffsets;
};

/**
 * Scrolls the page until the results panel's top is far above the topbar and the rows sideways,
 * then reads the detached header: its top against the topbar's bottom, and each title against
 * the first row under it. elementFromPoint, because toBeVisible passes on a covered title.
 */
const readPinnedHeader = (page: Page, scrollLeft: number | 'end') =>
  page.evaluate(async (target) => {
    const panel = document.querySelector('section[aria-label="Scanner results"]') as HTMLElement;
    const [headTable, bodyTable] = Array.from(panel.querySelectorAll('table'));
    const head = headTable.parentElement as HTMLElement;
    const body = bodyTable.parentElement as HTMLElement;
    const topbar = document.querySelector('main header') as HTMLElement;
    window.scrollTo(0, window.scrollY + panel.getBoundingClientRect().top + 1500);
    body.scrollLeft = target === 'end' ? body.scrollWidth - body.clientWidth : target;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const headBox = head.getBoundingClientRect();
    const firstRowUnderHeader = Array.from(bodyTable.tBodies[0].rows).find(
      (row) => row.getBoundingClientRect().top >= headBox.bottom - 0.5,
    ) as HTMLTableRowElement;
    const headerCells = Array.from((headTable.tHead as HTMLTableSectionElement).rows[0].cells);
    const frozenRight = headerCells[0].getBoundingClientRect().right;
    return {
      panelTopAboveTopbar:
        panel.getBoundingClientRect().top < topbar.getBoundingClientRect().bottom - 1000,
      headerTop: Math.round(headBox.top),
      topbarBottom: Math.round(topbar.getBoundingClientRect().bottom),
      headerScrollLeft: head.scrollLeft,
      bodyScrollLeft: body.scrollLeft,
      misalignedTitles: headerCells.flatMap((cell, index) => {
        const title = cell.getBoundingClientRect();
        const column = firstRowUnderHeader.cells[index].getBoundingClientRect();
        const offset = Math.abs(title.left - column.left) + Math.abs(title.width - column.width);
        return offset > 0.5 ? [cell.textContent ?? ''] : [];
      }),
      coveredTitles: headerCells.flatMap((cell, index) => {
        const box = cell.getBoundingClientRect();
        const left = index === 0 ? box.left : Math.max(box.left, frozenRight);
        const right = Math.min(box.right, headBox.right);
        if (right - left < 1) return [];
        const hit = document.elementFromPoint((left + right) / 2, box.top + box.height / 2);
        return hit?.closest('th') === cell ? [] : [cell.textContent ?? ''];
      }),
    };
  }, scrollLeft);

test('continuously appends scanner results without numbered pages', async ({ page }) => {
  await installMocks(page);
  const requestOffsets = await routeLazyScannerRows(page);

  await page.goto('/scanner');
  const resultRows = page.locator('tbody tr[role="link"]');
  await expect(resultRows).toHaveCount(100);
  expect(requestOffsets).toEqual([0]);
  await expect(page.getByRole('button', { name: /scanner page/i })).toHaveCount(0);
  await expect(page.getByText('100 of 205 results loaded')).toBeVisible();

  await page.getByText('Scroll to load more').scrollIntoViewIfNeeded();
  await expect(resultRows).toHaveCount(200);
  await expect.poll(() => requestOffsets).toEqual([0, 100]);
  await expect(page.getByText('200 of 205 results loaded')).toBeVisible();

  // Deep in the list the titles stay under the 64px topbar, each over its column, after a
  // sideways scroll too; reading them asks for no page.
  for (const scrollLeft of [0, 200, 'end'] as const) {
    const pinnedHeader = await readPinnedHeader(page, scrollLeft);
    expect(pinnedHeader).toEqual({
      panelTopAboveTopbar: true,
      headerTop: 64,
      topbarBottom: 64,
      headerScrollLeft: pinnedHeader.bodyScrollLeft,
      bodyScrollLeft: pinnedHeader.bodyScrollLeft,
      misalignedTitles: [],
      coveredTitles: [],
    });
  }
  expect(requestOffsets).toEqual([0, 100]);

  await page.getByText('Scroll to load more').scrollIntoViewIfNeeded();
  await expect(resultRows).toHaveCount(205);
  await expect.poll(() => requestOffsets).toEqual([0, 100, 200]);
  await expect(page.getByText('205 of 205 results loaded')).toBeVisible();
  await expect(page.getByText('All results loaded')).toBeVisible();
  expect(requestOffsets).toEqual([0, 100, 200]);
});

test('pins the column titles under the phone topbar while the rows scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMocks(page);
  const requestOffsets = await routeLazyScannerRows(page);
  await page.goto('/scanner');
  await expect(page.locator('tbody tr[role="link"]')).toHaveCount(100);

  for (const scrollLeft of [0, 200, 'end'] as const) {
    const pinnedHeader = await readPinnedHeader(page, scrollLeft);
    expect(pinnedHeader).toEqual({
      panelTopAboveTopbar: true,
      headerTop: 48,
      topbarBottom: 48,
      headerScrollLeft: pinnedHeader.bodyScrollLeft,
      bodyScrollLeft: pinnedHeader.bodyScrollLeft,
      misalignedTitles: [],
      coveredTitles: [],
    });
  }
  // A swipe on the titles moves the rows too, and the rows lead again once they are scrolled.
  const followed = await page.evaluate(async () => {
    const [headTable, bodyTable] = Array.from(
      document.querySelectorAll('section[aria-label="Scanner results"] table'),
    );
    const head = headTable.parentElement as HTMLElement;
    const body = bodyTable.parentElement as HTMLElement;
    const nextFrames = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    head.scrollLeft = 120;
    await nextFrames();
    const headLed = { head: head.scrollLeft, body: body.scrollLeft };
    body.scrollLeft = 40;
    await nextFrames();
    return { headLed, bodyLed: { head: head.scrollLeft, body: body.scrollLeft } };
  });
  expect(followed).toEqual({ headLed: { head: 120, body: 120 }, bodyLed: { head: 40, body: 40 } });
  expect(requestOffsets).toEqual([0]);
});

test('shows the normal empty state and clears it immediately when filters reset', async ({
  page,
}) => {
  await installMocks(page);
  let requestCount = 0;
  let releaseDelayedResponse!: () => void;
  const delayedResponse = new Promise<void>((resolve) => {
    releaseDelayedResponse = resolve;
  });
  await page.route('**/api/scanner?**', async (route) => {
    requestCount += 1;
    if (requestCount === 2) await delayedResponse;
    await fulfillEmptyScanner(route);
  });

  await page.goto('/scanner');
  const resultsPanel = page.getByRole('region', { name: 'Scanner results' });
  const normalEmptyState = resultsPanel.getByText('No assets match', { exact: true });
  const resetFilters = resultsPanel.getByRole('button', { name: 'Reset filters' });
  await expect(normalEmptyState).toBeVisible();
  await expect(resetFilters).toBeVisible();
  await expect(resultsPanel.getByRole('button', { name: 'Try again' })).toHaveCount(0);

  try {
    await resetFilters.click();
    await expect(resultsPanel.locator('[aria-busy]')).toHaveAttribute('aria-busy', 'true');
    await expect(resultsPanel.locator('tbody tr').first()).toBeVisible();
    await expect(normalEmptyState).toHaveCount(0);
  } finally {
    releaseDelayedResponse();
  }

  await expect(normalEmptyState).toBeVisible();
  await expect(resultsPanel.locator('[aria-busy]')).toHaveAttribute('aria-busy', 'false');
});

test('downloads the current scanner result set as CSV and PDF', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  const csvRequestPromise = page.waitForRequest(
    (request) => new URL(request.url()).pathname === '/api/scanner/export/csv',
  );
  const csvDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export scanner results as CSV' }).click();
  const [csvRequest, csvDownload] = await Promise.all([csvRequestPromise, csvDownloadPromise]);
  const payload = csvRequest.postDataJSON() as {
    columns: Array<{ key: string }>;
    filters: typeof DEFAULT_SCANNER_FILTERS;
    title: string;
    view: string;
  };
  expect(csvRequest.method()).toBe('POST');
  expect(csvRequest.headers().authorization).toBe('Bearer e2e-access-token');
  expect(payload.filters).toEqual(DEFAULT_SCANNER_FILTERS);
  expect(payload.title).toBe('All markets');
  expect(payload.view).toBe('custom');
  expect(payload.columns.map((column) => column.key)).toEqual(
    expect.arrayContaining(['symbol', 'name', 'sector']),
  );
  expect(csvDownload.suggestedFilename()).toBe('tradingvoo-scanner-test.csv');
  const csvPath = await csvDownload.path();
  expect(csvPath).not.toBeNull();
  expect(await readFile(csvPath!, 'utf8')).toContain('"AAPL","Apple Inc."');
  await expect(page.locator('span[aria-live="polite"]')).toHaveText(
    'CSV scanner results downloaded.',
  );

  const pdfRequestPromise = page.waitForRequest(
    (request) => new URL(request.url()).pathname === '/api/scanner/export/pdf',
  );
  const pdfDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export scanner results as PDF' }).click();
  const [, pdfDownload] = await Promise.all([pdfRequestPromise, pdfDownloadPromise]);
  expect(pdfDownload.suggestedFilename()).toBe('tradingvoo-scanner-test.pdf');
  const pdfPath = await pdfDownload.path();
  expect(pdfPath).not.toBeNull();
  expect((await readFile(pdfPath!)).subarray(0, 5).toString('ascii')).toBe('%PDF-');
  await expect(page.locator('span[aria-live="polite"]')).toHaveText(
    'PDF scanner results downloaded.',
  );
});

const scannerErrorResponses = [
  {
    name: 'structured API error',
    contentType: 'application/json',
    body: JSON.stringify({
      error: { code: 'UNAVAILABLE', message: 'All selected markets must be available.' },
    }),
    message: 'All selected markets must be available.',
  },
  {
    name: 'legacy API error',
    contentType: 'application/json',
    body: JSON.stringify({ error: 'All selected markets must be available.' }),
    message: 'All selected markets must be available.',
  },
  {
    name: 'HTML proxy error',
    contentType: 'text/html',
    body: '<html><body>Bad gateway</body></html>',
    message: null,
  },
] as const;

for (const errorResponse of scannerErrorResponses) {
  test(`shows scanner failure text for ${errorResponse.name}`, async ({ page }) => {
    await installMocks(page);
    await page.route('**/api/scanner?**', (route) =>
      route.fulfill({
        status: 503,
        contentType: errorResponse.contentType,
        body: errorResponse.body,
      }),
    );

    await page.goto('/scanner');
    await expect(page.getByText('Scanner unavailable', { exact: true })).toBeVisible();
    await expect(
      page.getByText(errorResponse.message ?? 'Scanner data could not be loaded.', { exact: true }),
    ).toBeVisible();
    await expect(page.locator('tbody tr[role="link"]')).toHaveCount(0);
  });

  test(`recovers scanner export controls after ${errorResponse.name}`, async ({ page }) => {
    await installMocks(page);
    await page.route('**/api/scanner/export/csv', (route) =>
      route.fulfill({
        status: 503,
        contentType: errorResponse.contentType,
        body: errorResponse.body,
      }),
    );
    let downloads = 0;
    page.on('download', () => {
      downloads += 1;
    });
    await page.goto('/scanner');
    const csvButton = page.getByRole('button', { name: 'Export scanner results as CSV' });
    await csvButton.click();

    await expect(page.getByText('Export unavailable', { exact: true }).locator('..')).toContainText(
      `Export unavailable${errorResponse.message ?? 'Scanner export failed with HTTP 503.'}`,
    );
    await expect(csvButton).toBeEnabled();
    await expect(csvButton).toHaveAttribute('aria-busy', 'false');
    expect(downloads).toBe(0);
  });
}

test('shows the related unit for every manual technical value', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  const compactNumberHint = 'Use K, M, B, or T for thousands, millions, billions, or trillions.';
  const fields: ReadonlyArray<readonly [string, string | null, boolean]> = [
    ['Change %', '%', false],
    ['Price', 'USD', false],
    ['Volume', 'units', true],
    ['Relative volume', 'x', false],
    ['Revenue', 'USD', true],
    ['P/E ratio (TTM)', 'x', false],
    ['Average True Range (ATR)', 'USD', false],
    ['Average True Range Percent (ATR %)', '%', false],
    ['Average Directional Index (ADX)', '0–100', false],
    ['Bollinger Bands', 'USD', false],
    ['Donchian Channels', 'USD', false],
    ['Exponential Moving Average (EMA)', 'USD', false],
    ['Hull Moving Average (HMA)', 'USD', false],
    ['Ichimoku Cloud', 'USD', false],
    ['Keltner Channels', 'USD', false],
    // An oscillator's level has no unit — the reference screener leaves these blank, and
    // "0–100" would be a range dressed up as one.
    ['Moving Average Convergence Divergence (MACD)', null, false],
    ['Parabolic SAR', 'USD', false],
    ['Relative Strength Index (RSI)', null, false],
    ['Simple Moving Average (SMA)', 'USD', false],
    ['Volume-Weighted Average Price (VWAP)', 'USD', false],
    ['Volume-Weighted Moving Average (VWMA)', 'USD', false],
  ];

  for (const [field, unit, showsCompactNumberHint] of fields) {
    await addScannerFilter(page, field);
    const editor = page.getByRole('dialog', { name: `${field} filter` });
    const manualSetup = editor.getByRole('button', { name: 'Manual setup', exact: true });
    if ((await manualSetup.count()) > 0) await manualSetup.click();

    await expect(editor.getByRole('textbox', { name: 'Value', exact: true })).toHaveAttribute(
      'placeholder',
      'Enter value',
    );
    if (unit === null) {
      await expect(editor.locator('[data-value-unit]')).toHaveCount(0);
    } else {
      await expect(editor.locator(`[data-value-unit="${unit}"]`)).toHaveText(unit);
    }
    if (showsCompactNumberHint) {
      await expect(editor.getByText(compactNumberHint, { exact: true })).toBeVisible();
    } else {
      await expect(editor.getByText(compactNumberHint, { exact: true })).toHaveCount(0);
    }
    await editor.getByRole('button', { name: 'Close filters' }).click();
  }
});

test('filters, saves a preset, and opens the selected chart', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  await page.getByRole('button', { name: 'Add filter' }).click();
  const filterCatalog = page.getByRole('dialog', { name: 'Filters' });
  await expect(filterCatalog).toBeVisible();
  await filterCatalog.getByRole('button', { name: 'Change %', exact: true }).click();
  const changeEditor = page.getByRole('dialog', { name: 'Change % filter' });
  await changeEditor.getByRole('button', { name: 'Manual setup' }).click();
  await changeEditor.getByRole('textbox').fill('2');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Chg % greater than or equal 2')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);

  await page.getByRole('textbox', { name: 'Preset name' }).fill('Momentum stocks');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toContainText('Preset saved locally');

  const savedScreens = page.getByRole('combobox', { name: 'Saved scanner presets' });
  const originalPresetId = await savedScreens.inputValue();
  expect(originalPresetId).not.toBe('');

  await page.getByRole('button', { name: 'More scanner views' }).click();
  await expect(savedScreens).toHaveValue(originalPresetId);
  await expect(page.getByRole('status')).toContainText('Unsaved changes');

  await page.getByRole('button', { name: 'Reset options' }).click();
  await expect(savedScreens).toHaveValue(originalPresetId);
  await expect(page.getByText('Chg % greater than or equal 2')).toHaveCount(0);

  await page.getByRole('button', { name: 'Spot crypto' }).click();
  await expect(savedScreens).toHaveValue(originalPresetId);
  await expect(page.getByRole('button', { name: 'Spot crypto' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.getByRole('textbox', { name: 'Preset name' }).fill('Momentum leaders');
  await expect(savedScreens).toHaveValue(originalPresetId);

  await page.getByRole('button', { name: 'Add filter' }).click();
  const updatedFilterCatalog = page.getByRole('dialog', { name: 'Filters' });
  await updatedFilterCatalog.getByRole('button', { name: 'Change %', exact: true }).click();
  const updatedChangeEditor = page.getByRole('dialog', { name: 'Change % filter' });
  await updatedChangeEditor.getByRole('button', { name: 'Manual setup' }).click();
  await updatedChangeEditor.getByRole('textbox').fill('2');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(savedScreens).toHaveValue(originalPresetId);

  await page.getByPlaceholder('Search symbols').fill('nvda');
  await page.getByRole('tab', { name: 'Valuation', exact: true }).click();
  const enterpriseValueSortRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('sort') === 'enterpriseValue' &&
      requestUrl.searchParams.get('direction') === 'desc'
    );
  });
  const enterpriseValueHeader = page.getByRole('columnheader', {
    name: 'Enterprise value',
    exact: true,
  });
  await enterpriseValueHeader
    .getByRole('button', { name: 'Enterprise value', exact: true })
    .click();
  await enterpriseValueSortRequest;
  await expect(enterpriseValueHeader).toHaveAttribute('aria-sort', 'descending');
  await page
    .getByRole('columnheader', { name: 'Price', exact: true })
    .getByRole('button', { name: 'Price', exact: true })
    .click();
  await expect(savedScreens).toHaveValue(originalPresetId);
  await expect(page.getByRole('status')).toContainText('Unsaved changes');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toContainText('Preset saved locally');

  const storedScreens = await page.evaluate(() =>
    JSON.parse(window.localStorage.getItem('procharting.scannerPresets') ?? '[]'),
  );
  expect(storedScreens).toHaveLength(1);
  expect(storedScreens[0]).toMatchObject({
    id: originalPresetId,
    name: 'Momentum leaders',
    tableView: 'valuation',
    filters: {
      assetGroups: ['stocks', 'spot'],
      query: 'nvda',
      fieldFilters: [{ field: 'changePercent', operator: 'gte', value: '2' }],
      sort: 'price',
      direction: 'desc',
    },
  });

  await page.reload();
  const restoredRequestPromise = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' && requestUrl.searchParams.get('query') === 'nvda'
    );
  });
  await savedScreens.selectOption({ label: 'Momentum leaders' });
  const restoredRequestUrl = new URL((await restoredRequestPromise).url());
  expect(restoredRequestUrl.searchParams.get('assets')).toBe('stocks,spot');
  expect(restoredRequestUrl.searchParams.get('sort')).toBe('price');
  expect(restoredRequestUrl.searchParams.get('direction')).toBe('desc');
  expect(JSON.parse(restoredRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    { field: 'changePercent', operator: 'gte', value: '2' },
  ]);
  await expect(page.getByRole('heading', { name: 'Momentum leaders' })).toBeVisible();
  await expect(page.getByPlaceholder('Search symbols')).toHaveValue('nvda');
  await expect(page.getByRole('button', { name: 'Spot crypto' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByText('Chg % greater than or equal 2')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Valuation', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('columnheader', { name: 'Enterprise value' })).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await page.getByRole('link', { name: 'Open NVDA chart' }).click();
  await expect(page).toHaveURL(/\?symbol=STOCK%3ANVDA$/);
});

test('opens subject-specific preset menus from the filter catalog', async ({ page }) => {
  test.setTimeout(60_000);
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Change %');
  const changeEditor = page.getByRole('dialog', { name: 'Change % filter' });
  await expect(changeEditor).toHaveAttribute('id', 'scanner-filter-dialog');
  await expect(changeEditor.getByText('Price change %', { exact: true })).toBeVisible();
  await expect(changeEditor.locator('span').getByText('1 day', { exact: true })).toBeVisible();
  const aboveFive = changeEditor.getByRole('button').filter({ hasText: 'Above 5%' });
  await expect(aboveFive.getByText('Above 5%', { exact: true })).toBeVisible();
  await expect(aboveFive.getByText('Moderate up', { exact: true })).toBeVisible();

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'changePercent');
  });
  await aboveFive.click();
  const appliedFilters = JSON.parse(
    new URL((await appliedRequest).url()).searchParams.get('filters') ?? '[]',
  );
  expect(appliedFilters).toEqual([{ field: 'changePercent', operator: 'gt', value: '5' }]);
  await expect(page.getByRole('button', { name: 'Chg % greater than 5' })).toBeVisible();

  await addScannerFilter(page, 'Market capitalization');
  const marketCapEditor = page.getByRole('dialog', { name: 'Market capitalization filter' });
  await expect(marketCapEditor.getByText('200 B and above', { exact: true })).toBeVisible();
  await expect(marketCapEditor.getByText('50 M and below', { exact: true })).toBeVisible();
  await expect(
    marketCapEditor.getByRole('button', { name: 'Manual setup', exact: true }),
  ).toBeVisible();
  await marketCapEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'P/E ratio (TTM)');
  const peEditor = page.getByRole('dialog', { name: 'P/E ratio (TTM) filter' });
  await expect(peEditor.getByText('Price to earnings ratio', { exact: true })).toBeVisible();
  await expect(peEditor.getByText('TTM', { exact: true })).toBeVisible();
  await expect(peEditor.getByText('50 and above', { exact: true })).toBeVisible();
  await expect(peEditor.getByText('0 to 5', { exact: true })).toBeVisible();
  const peSearch = peEditor.getByRole('searchbox', { name: 'Search conditions' });
  await expect(peSearch).toBeFocused();
  await peSearch.press('Tab');
  await expect(peEditor.getByRole('button').filter({ hasText: '50 and above' })).toBeFocused();
  await peEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Diluted EPS growth %');
  const epsEditor = page.getByRole('dialog', { name: 'Diluted EPS growth % filter' });
  await expect(
    epsEditor.getByText('Earnings per share diluted growth %', { exact: true }),
  ).toBeVisible();
  await expect(epsEditor.getByText('TTM YoY', { exact: true })).toBeVisible();
  await expect(epsEditor.getByText('Above 50%', { exact: true })).toBeVisible();
  await expect(epsEditor.getByText('Below 0%', { exact: true })).toBeVisible();
  await epsEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Dividend yield %');
  const dividendEditor = page.getByRole('dialog', { name: 'Dividend yield % filter' });
  await expect(dividendEditor.getByText('Trailing 12 months', { exact: true })).toBeVisible();
  await expect(dividendEditor.getByText('Above 15%', { exact: true })).toBeVisible();
  await expect(dividendEditor.getByText('0%', { exact: true })).toBeVisible();
  await dividendEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Sector');
  const sectorEditor = page.getByRole('dialog', { name: 'Sector filter' });
  await expect(
    sectorEditor.getByRole('checkbox', { name: 'Technology services', exact: true }),
  ).toBeVisible();
  await sectorEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Analyst rating');
  const ratingEditor = page.getByRole('dialog', { name: 'Analyst rating filter' });
  await expect(ratingEditor.getByRole('button', { name: 'Strong buy', exact: true })).toBeVisible();
  await expect(ratingEditor.getByRole('button', { name: 'No rating', exact: true })).toBeVisible();
  await ratingEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Performance (1M)');
  const performanceEditor = page.getByRole('dialog', { name: 'Performance (1M) filter' });
  await expect(performanceEditor.getByText('Performance %', { exact: true })).toBeVisible();
  await expect(performanceEditor.getByText('1 month', { exact: true })).toBeVisible();
  await expect(performanceEditor.getByText('Above 30%', { exact: true })).toBeVisible();
  await performanceEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Revenue growth %');
  const revenueEditor = page.getByRole('dialog', { name: 'Revenue growth % filter' });
  await expect(revenueEditor.getByText('TTM YoY', { exact: true })).toBeVisible();
  await expect(revenueEditor.getByText('−50% to −25%', { exact: true })).toBeVisible();
  await revenueEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Return on equity %');
  const roeEditor = page.getByRole('dialog', { name: 'Return on equity % filter' });
  await expect(roeEditor.getByText('Trailing 12 months', { exact: true })).toBeVisible();
  await expect(roeEditor.getByText('0% and below', { exact: true })).toBeVisible();
  await roeEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Beta (1Y)');
  const betaEditor = page.getByRole('dialog', { name: 'Beta (1Y) filter' });
  await expect(betaEditor.getByText('1 year', { exact: true })).toBeVisible();
  await expect(betaEditor.getByText('Above 1.5', { exact: true })).toBeVisible();
  await expect(betaEditor.getByText('Below 0', { exact: true })).toBeVisible();
  await betaEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Most recent earnings date');
  const earningsEditor = page.getByRole('dialog', { name: 'Most recent earnings date filter' });
  await expect(
    earningsEditor.getByRole('button', { name: 'Current trading day', exact: true }),
  ).toBeVisible();
  await expect(
    earningsEditor.getByRole('button', { name: 'Previous 5 days', exact: true }),
  ).toBeVisible();
  await expect(
    earningsEditor.getByRole('button', { name: 'Custom date range', exact: true }),
  ).toBeVisible();
  await earningsEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Next earnings date');
  const upcomingEditor = page.getByRole('dialog', { name: 'Next earnings date filter' });
  await expect(upcomingEditor.getByText('Upcoming earnings date', { exact: true })).toBeVisible();
  await expect(upcomingEditor.getByRole('button', { name: 'Next day', exact: true })).toBeVisible();
  await expect(
    upcomingEditor.getByRole('button', { name: 'Next week', exact: true }),
  ).toBeVisible();
  await upcomingEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Price');
  const priceEditor = page.getByRole('dialog', { name: 'Price filter' });
  const priceConditions = priceEditor.locator('[aria-label="Preset conditions"]');
  await expect(priceConditions.getByRole('button')).toHaveCount(4);
  for (const preset of ['Above 100', '10 to 100', '10 and below', '5 and below']) {
    await expect(priceConditions.getByText(preset, { exact: true })).toBeVisible();
  }
  await expect(
    priceEditor.getByRole('button', { name: 'Manual setup', exact: true }),
  ).toBeVisible();
});

test('applies categorical, missing-rating, and relative earnings presets', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  const waitForField = (field: string) =>
    page.waitForRequest((request) => {
      const requestUrl = new URL(request.url());
      if (requestUrl.pathname !== '/api/scanner') return false;
      const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
        field?: string;
      }>;
      return filters.some((filter) => filter.field === field);
    });

  await addScannerFilter(page, 'Sector');
  const sectorRequest = waitForField('sector');
  const sectorEditor = page.getByRole('dialog', { name: 'Sector filter' });
  await sectorEditor.getByRole('checkbox', { name: 'Technology services', exact: true }).check();
  const sectorFilters = JSON.parse(
    new URL((await sectorRequest).url()).searchParams.get('filters') ?? '[]',
  );
  expect(sectorFilters).toEqual([
    { field: 'sector', operator: 'is', value: '', values: ['Technology services'] },
  ]);
  await expect(page.getByRole('button', { name: 'Sector is Technology services' })).toBeVisible();
  // A checklist stays open while ticking, unlike the one-tap lists below.
  await sectorEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Analyst rating');
  const buyRatingRequest = waitForField('analystRating');
  await page
    .getByRole('dialog', { name: 'Analyst rating filter' })
    .getByRole('button', { name: 'Buy', exact: true })
    .click();
  const buyRatingFilters = JSON.parse(
    new URL((await buyRatingRequest).url()).searchParams.get('filters') ?? '[]',
  ) as Array<Record<string, string>>;
  expect(buyRatingFilters.find((filter) => filter.field === 'analystRating')).toEqual({
    field: 'analystRating',
    operator: 'between',
    value: '1.25',
    valueTo: '1.7499999999999998',
  });
  await expect(page.getByRole('button', { name: 'Analyst rating Buy' })).toBeVisible();

  await page.getByRole('button', { name: 'Analyst rating Buy' }).click();
  const missingRatingRequest = waitForField('analystRating');
  await page
    .getByRole('dialog', { name: 'Analyst rating filter' })
    .getByRole('button', { name: 'No rating', exact: true })
    .click();
  const missingRatingFilters = JSON.parse(
    new URL((await missingRatingRequest).url()).searchParams.get('filters') ?? '[]',
  ) as Array<Record<string, string>>;
  expect(missingRatingFilters.find((filter) => filter.field === 'analystRating')).toEqual({
    field: 'analystRating',
    operator: 'missing',
    value: '',
  });
  await expect(page.getByRole('button', { name: 'Analyst rating no rating' })).toBeVisible();

  await addScannerFilter(page, 'Most recent earnings date');
  const earningsRequest = waitForField('earningsDate');
  await page
    .getByRole('dialog', { name: 'Most recent earnings date filter' })
    .getByRole('button', { name: 'Previous 5 days', exact: true })
    .click();
  const earningsFilters = JSON.parse(
    new URL((await earningsRequest).url()).searchParams.get('filters') ?? '[]',
  ) as Array<Record<string, string>>;
  const earningsFilter = earningsFilters.find((filter) => filter.field === 'earningsDate');
  expect(earningsFilter).toMatchObject({ field: 'earningsDate', operator: 'between' });
  expect(earningsFilter?.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(earningsFilter?.valueTo).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(
    (Date.parse(`${earningsFilter?.valueTo}T00:00:00Z`) -
      Date.parse(`${earningsFilter?.value}T00:00:00Z`)) /
      86_400_000,
  ).toBe(4);
});

test('returns catalog-created contextual filters directly to the filter list', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  const addFilterButton = page.getByRole('button', { name: 'Add filter', exact: true });
  await addFilterButton.click();
  await expect(addFilterButton).toHaveAttribute('aria-expanded', 'true');
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  await catalog.getByRole('button', { name: 'P/E ratio (TTM)', exact: true }).click();

  const editor = page.getByRole('dialog', { name: 'P/E ratio (TTM) filter' });
  await expect(editor.getByText('50 and above', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toBeVisible();
  await editor.getByRole('button', { name: 'Back to preset conditions' }).click();
  await expect(editor.getByText('50 and above', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Back to filter list' }).click();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
  await expect(addFilterButton).toHaveAttribute('aria-expanded', 'true');
});

test('accepts compact suffixes in numeric filters', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Market capitalization');
  const editor = page.getByRole('dialog', { name: 'Market capitalization filter' });
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  const value = editor.getByRole('textbox', { name: 'Value' });
  await expect(value).toHaveAttribute('placeholder', 'Enter value');
  await expect(editor.locator('[data-value-unit="USD"]')).toHaveText('USD');
  await expect(
    editor.getByText('Use K, M, B, or T for thousands, millions, billions, or trillions.'),
  ).toBeVisible();
  await value.fill('4T');
  await editor.getByRole('button', { name: 'Apply' }).click();

  await expect(page.getByText('Mkt cap greater than or equal 4T')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
});

test('refuses a value the scan cannot read and writes quantities compactly', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Market capitalization');
  const editor = page.getByRole('dialog', { name: 'Market capitalization filter' });
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  const value = editor.getByRole('textbox', { name: 'Value' });
  const apply = editor.getByRole('button', { name: 'Apply' });

  // Unreadable text keeps what was typed, says which bound is wrong, and cannot be applied.
  await value.fill('1C');
  await expect(value).toHaveAttribute('aria-invalid', 'true');
  await expect(editor.getByRole('alert')).toHaveText('Value must be a number.');
  await expect(apply).toBeDisabled();
  await expect(value).toHaveValue('1C');

  // A plain number reads compactly once the field is left, trillions included.
  await value.fill('1000000000');
  await expect(value).not.toHaveAttribute('aria-invalid');
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await expect(apply).toBeEnabled();
  await value.press('Tab');
  await expect(value).toHaveValue('1B');
  await value.fill('4000000000000');
  await value.blur();
  await expect(value).toHaveValue('4T');

  // A Between whose To is unreadable is refused rather than matching nothing.
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  const from = editor.getByRole('textbox', { name: 'From', exact: true });
  const to = editor.getByRole('textbox', { name: 'To', exact: true });
  await expect(from).toHaveValue('4T');
  await to.fill('5C');
  await expect(to).toHaveAttribute('aria-invalid', 'true');
  await expect(from).not.toHaveAttribute('aria-invalid');
  await expect(editor.getByRole('alert')).toHaveText('To must be a number.');
  await expect(apply).toBeDisabled();

  // Apply writes the compact form itself: a click event with no pointer-down never blurs the field.
  await to.fill('5000000000000');
  await apply.dispatchEvent('click');
  await expect(page.getByRole('button', { name: 'Mkt cap 4T–5T' })).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
});

test('refuses an unreadable percentage band bound', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  await page
    .getByRole('dialog', { name: 'Filters' })
    .getByRole('button', { name: 'Simple Moving Average (SMA)', exact: true })
    .click();
  const editor = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('abovePercent');
  const from = editor.getByRole('textbox', { name: 'From percent' });
  const to = editor.getByRole('textbox', { name: 'To percent' });
  const apply = editor.getByRole('button', { name: 'Apply' });

  // A typed percent sign is not part of the number; the field already carries it.
  await from.fill('5%');
  await expect(from).toHaveAttribute('aria-invalid', 'true');
  await expect(editor.getByRole('alert')).toHaveText('From % must be a number.');
  await expect(apply).toBeDisabled();

  // An open band is still valid, but an unreadable upper bound is not silently dropped.
  await from.fill('5');
  await expect(apply).toBeEnabled();
  await to.fill('1O');
  await expect(to).toHaveAttribute('aria-invalid', 'true');
  await expect(editor.getByRole('alert')).toHaveText('To % must be a number.');
  await expect(apply).toBeDisabled();
  await to.fill('10');
  await expect(apply).toBeEnabled();

  // An open-ended preset tapped next does not inherit the To left in the manual editor.
  await to.fill('20%');
  await editor.getByRole('button', { name: 'Back to preset conditions' }).click();
  await editor
    .getByLabel('Preset conditions')
    .getByRole('button', { name: /^Above Price by 10% or more / })
    .click();
  await expect(
    page.getByLabel('Applied filters').getByRole('button', { name: /by 10% or more$/ }),
  ).toBeVisible();
});

test('keeps a price as typed rather than writing it compactly', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Price');
  const editor = page.getByRole('dialog', { name: 'Price filter' });
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  const value = editor.getByRole('textbox', { name: 'Value' });
  await value.fill('1000');
  await value.blur();
  await expect(value).toHaveValue('1000');
});

test('discovers canonical indicator names and restores indicator parameters', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  const canonicalNames = [
    'Simple Moving Average (SMA)',
    'SMA Cross',
    'Exponential Moving Average (EMA)',
    'EMA Cross',
    'Relative Strength Index (RSI)',
    'Moving Average Convergence Divergence (MACD)',
    'Average Directional Index (ADX)',
    'Supertrend',
    'Average True Range (ATR)',
    'Average True Range Percent (ATR %)',
    'Distance to resistance (S/R Vol) %',
    'Distance to support (S/R Vol) %',
    'Distance to support/resistance (Auto Trend Lines) %',
    'Relative volume',
  ];
  for (const name of canonicalNames) {
    await expect(catalog.getByRole('button', { name, exact: true })).toHaveCount(1);
  }
  await expect(
    catalog.getByRole('button', {
      name: /^(?:Simple Moving Average|Exponential Moving Average|Relative Strength Index|RSI) \(\d+\)$/i,
    }),
  ).toHaveCount(0);
  await expect(catalog.getByRole('button', { name: 'Relative volume (10D)' })).toHaveCount(0);

  const search = catalog.getByRole('searchbox', { name: 'Search available filters' });
  await search.fill('Average True Range');
  await expect(
    catalog.getByRole('button', { name: 'Average True Range (ATR)', exact: true }),
  ).toBeVisible();
  await expect(
    catalog.getByRole('button', { name: 'Average True Range Percent (ATR %)', exact: true }),
  ).toBeVisible();

  await search.fill('');
  await catalog.getByRole('button', { name: 'Simple Moving Average (SMA)', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  const length = editor.getByRole('combobox', { name: 'Length' });
  const timeframe = editor.getByRole('combobox', { name: 'Timeframe' });
  await expect(length).toHaveValue('20');
  await expect(timeframe).toHaveValue('1D');
  await length.selectOption('50');
  await timeframe.selectOption('60');
  // A moving average opens on its preset conditions; typed values live under Manual setup.
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('gt');
  await editor.getByRole('textbox', { name: 'Value' }).fill('190');

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'sma');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    { field: 'sma', operator: 'gt', value: '190', length: '50', timeframe: '60' },
  ]);

  // Conditions read the way TradingView words them inside a moving-average filter.
  await page.getByRole('button', { name: /SMA 50.*above 190/i }).click();
  const restoredEditor = page.getByRole('dialog', {
    name: 'Simple Moving Average (SMA) filter',
  });
  // A typed value came from Manual setup, so editing reopens there rather than on presets.
  await expect(restoredEditor.getByRole('combobox', { name: 'Length' })).toHaveValue('50');
  await expect(restoredEditor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('60');
  await expect(restoredEditor.getByRole('combobox', { name: 'Condition' })).toHaveValue('gt');
  await expect(restoredEditor.getByRole('textbox', { name: 'Value' })).toHaveValue('190');
});

test('screens Change % on a non-default timeframe', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Change %');
  const editor = page.getByRole('dialog', { name: 'Change % filter' });
  const timeframe = editor.getByRole('combobox', { name: 'Timeframe' });
  await expect(timeframe).toHaveValue('1D');
  await timeframe.selectOption('1W');
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('gte');
  await editor.getByRole('textbox', { name: 'Value' }).fill('2');

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'changePercent');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    { field: 'changePercent', operator: 'gte', value: '2', timeframe: '1W' },
  ]);

  // The chip carries the timeframe, and reopening the editor restores it.
  await page.getByRole('button', { name: /Chg % 1W greater than or equal 2/ }).click();
  const restoredEditor = page.getByRole('dialog', { name: 'Change % filter' });
  await expect(restoredEditor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('1W');
  await expect(restoredEditor.getByRole('combobox', { name: 'Condition' })).toHaveValue('gte');
  await expect(restoredEditor.getByRole('textbox', { name: 'Value' })).toHaveValue('2');
  await restoredEditor.getByRole('button', { name: 'Close filters' }).click();

  // The active chip adds its own sortable column to the custom view. The static weekly
  // performance column is sortable too, so select the filter-derived column by its identity.
  const resultsPanel = page.getByRole('region', { name: 'Scanner results' });
  const weeklyHeader = resultsPanel.locator('thead button[data-sort="change|1W"]');
  await expect(weeklyHeader).toBeVisible();

  const sortedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('sort') === 'change|1W'
    );
  });
  await weeklyHeader.click();
  await sortedRequest;
});

test('the Custom view shows and sorts TradingView’s Chg % 1W and 1M', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  // Not the rolling Perf.W / Perf.1M of the Performance view: the row's changePercent1w / 1m.
  const resultsPanel = page.getByRole('region', { name: 'Scanner results' });
  const nvda = resultsPanel.locator('tbody tr', { hasText: 'NVDA' });
  await expect(nvda).toContainText('+2.40%');
  await expect(nvda).toContainText('\u22120.15%');

  for (const [sort, sublabel] of [
    ['changePercent1w', '1W'],
    ['changePercent1m', '1M'],
  ] as const) {
    const header = resultsPanel.locator(`thead button[data-sort="${sort}"]`);
    await expect(header).toContainText(`Chg %${sublabel}`);
    const sortedRequest = page.waitForRequest((request) => {
      const requestUrl = new URL(request.url());
      return requestUrl.pathname === '/api/scanner' && requestUrl.searchParams.get('sort') === sort;
    });
    await header.click();
    await sortedRequest;
  }
});

test('screens Gap % on a non-default timeframe', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Gap %');
  const editor = page.getByRole('dialog', { name: 'Gap % filter' });
  const timeframe = editor.getByRole('combobox', { name: 'Timeframe' });
  await expect(timeframe).toHaveValue('1D');
  await timeframe.selectOption('1W');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('gte');
  await editor.getByRole('textbox', { name: 'Value' }).fill('1');

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'gapPercent');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    { field: 'gapPercent', operator: 'gte', value: '1', timeframe: '1W' },
  ]);

  // The chip carries the timeframe, and reopening the editor restores it.
  await page.getByRole('button', { name: /Gap % 1W greater than or equal 1/ }).click();
  const restoredEditor = page.getByRole('dialog', { name: 'Gap % filter' });
  await expect(restoredEditor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('1W');
  await expect(restoredEditor.getByRole('combobox', { name: 'Condition' })).toHaveValue('gte');
  await expect(restoredEditor.getByRole('textbox', { name: 'Value' })).toHaveValue('1');
  await restoredEditor.getByRole('button', { name: 'Close filters' }).click();

  // The weekly chip adds its own sortable `gap|1W` column beside the daily Gap % column.
  const resultsPanel = page.getByRole('region', { name: 'Scanner results' });
  const weeklyHeader = resultsPanel.locator('thead button[data-sort="gap|1W"]');
  await expect(weeklyHeader).toBeVisible();

  const sortedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' && requestUrl.searchParams.get('sort') === 'gap|1W'
    );
  });
  await weeklyHeader.click();
  await sortedRequest;
});

test('builds and restores a Bollinger Bands comparison from the filter catalog', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  const search = catalog.getByRole('searchbox', { name: 'Search available filters' });
  for (const indicator of [
    'Donchian Channels',
    'Keltner Channels',
    'Ichimoku Cloud',
    'Parabolic SAR',
  ]) {
    await search.fill(indicator);
    await expect(catalog.getByRole('button', { name: indicator, exact: true })).toBeVisible();
  }
  await search.fill('Bollinger');
  const bollingerFilter = catalog.getByRole('button', { name: 'Bollinger Bands', exact: true });
  await expect(bollingerFilter).toBeVisible();
  await bollingerFilter.click();

  const editor = page.getByRole('dialog', { name: 'Bollinger Bands filter' });
  const presets = editor.getByLabel('Preset conditions');
  const presetTitles = [
    'Upper below Price',
    'Upper below Price by 0% to 5%',
    'Upper crosses down Price',
    'Basis below Price',
    'Basis above Price',
    'Lower crosses up Price',
    'Lower above Price by 0% to 5%',
    'Lower above Price',
    'Upper above Lower by 100% or more',
    'Upper above Lower by 0% to 20%',
  ];
  for (const title of presetTitles) {
    await expect(presets.getByText(title, { exact: true })).toBeVisible();
  }
  await expect(presets.getByText('Overbought re-entry', { exact: true })).toBeVisible();
  await expect(presets.getByText('Oversold re-entry', { exact: true })).toBeVisible();
  // Each preset names its plot, so the one-tap list offers only Length and Timeframe, and those
  // sit under the title.
  const parameters = editor.getByLabel('Indicator parameters');
  await expect(parameters.getByRole('combobox')).toHaveCount(2);
  await expect(editor.getByRole('combobox', { name: 'Plot' })).toHaveCount(0);

  await parameters.getByRole('combobox', { name: 'Length' }).selectOption('50');
  await parameters.getByRole('combobox', { name: 'Timeframe' }).selectOption('60');
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  // A new condition opens on Basis / Above or equal / Value, as the reference does.
  await expect(editor.getByRole('combobox', { name: 'Plot' })).toHaveValue('basis');
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveValue('gte');
  await expect(editor.getByRole('combobox', { name: 'Target', exact: true })).toHaveValue('value');
  await expect(editor.getByRole('textbox', { name: 'Value' })).toHaveAttribute(
    'placeholder',
    'Enter value',
  );
  await editor.getByRole('combobox', { name: 'Plot' }).selectOption('upper');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('abovePercent');
  await editor
    .getByRole('combobox', { name: 'Target', exact: true })
    .selectOption('bollingerBands');
  await editor.getByRole('combobox', { name: 'Target length' }).selectOption('50');
  await editor.getByRole('combobox', { name: 'Target line' }).selectOption('lower');
  await editor.getByRole('textbox', { name: 'From percent' }).fill('5');
  await editor.getByRole('textbox', { name: 'To percent' }).fill('15');

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'bollingerBands');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    {
      field: 'bollingerBands',
      operator: 'abovePercent',
      value: '5',
      length: '50',
      line: 'upper',
      timeframe: '60',
      target: 'bollingerBands',
      targetLength: '50',
      targetLine: 'lower',
      valueTo: '15',
    },
  ]);

  const chip = page.getByRole('button', {
    name: 'BB 50 upper 1h above BB 50 lower by 5%–15%',
  });
  await expect(chip).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  await chip.click();
  const restored = page.getByRole('dialog', { name: 'Bollinger Bands filter' });
  await expect(restored.getByRole('combobox', { name: 'Length', exact: true })).toHaveValue('50');
  await expect(restored.getByRole('combobox', { name: 'Timeframe', exact: true })).toHaveValue(
    '60',
  );
  await expect(restored.getByRole('combobox', { name: 'Plot' })).toHaveValue('upper');
  await expect(restored.getByRole('combobox', { name: 'Condition' })).toHaveValue('abovePercent');
  await expect(restored.getByRole('combobox', { name: 'Target', exact: true })).toHaveValue(
    'bollingerBands',
  );
  await expect(restored.getByRole('combobox', { name: 'Target length' })).toHaveValue('50');
  await expect(restored.getByRole('combobox', { name: 'Target line' })).toHaveValue('lower');
  await expect(restored.getByRole('textbox', { name: 'From percent' })).toHaveValue('5');
  await expect(restored.getByRole('textbox', { name: 'To percent' })).toHaveValue('15');
});

test('screens price against an anchored VWAP band and restores its settings', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Volume-Weighted Average Price (VWAP)');
  const editor = page.getByRole('dialog', { name: 'Volume-Weighted Average Price (VWAP) filter' });
  await expect(editor.getByLabel('Preset conditions').getByRole('button')).toHaveText([
    'Price above VWAPBullish bias',
    'Price below VWAPBearish bias',
    'Price crosses up VWAPBullish crossover',
    'Price crosses down VWAPBearish crossover',
    'Price above Upper BandStretched above the band',
    'Price below Lower BandStretched below the band',
    'Price crosses up Upper BandUpside breakout',
    'Price crosses down Lower BandDownside breakdown',
  ]);
  // The list states the settings a tap applies; each preset picks its own plot.
  await expect(editor.getByText('Session anchor · bands at 1 standard deviation')).toBeVisible();
  await expect(editor.getByRole('combobox', { name: 'Plot' })).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('1D');

  await editor.getByRole('button', { name: 'Manual setup' }).click();
  await expect(editor.getByText('Manual setup', { exact: true })).toBeVisible();
  await editor.getByRole('combobox', { name: 'Plot' }).selectOption('upper');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('lt');
  await editor.getByRole('combobox', { name: 'Target', exact: true }).selectOption('price');
  const settings = editor.locator('summary').filter({ hasText: 'VWAP settings' });
  await expect(settings).toContainText('Defaults');
  await settings.click();
  await expect(editor.getByRole('note', { name: 'Source (H + L + C)/3' })).toBeVisible();
  const anchor = editor.getByRole('combobox', { name: 'Anchor Period' });
  // toBeDisabled() retargets an <option> inside a <label> to the label's <select>, which is
  // enabled, so the options' own state is read through :disabled.
  await expect(anchor.locator('option:disabled')).toHaveText(['Dividends', 'Splits']);
  await anchor.selectOption('year');
  await expect(settings).toContainText('Custom');

  const multiplier = editor.getByRole('spinbutton', { name: 'Bands Multiplier' });
  const apply = editor.getByRole('button', { name: 'Apply' });
  await multiplier.fill('-1');
  await expect(editor.getByRole('alert')).toHaveText('Bands Multiplier: enter 0 or more.');
  await expect(apply).toBeDisabled();
  // Off-step values are valid: 0.5 is only the stepper's increment.
  await multiplier.fill('0.3');
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await expect(apply).toBeEnabled();
  await multiplier.fill('2');
  await expect(
    editor.getByText(
      'Upper Band is VWAP plus 2 standard deviations, anchored at the first bar of each year.',
    ),
  ).toBeVisible();

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'vwap');
  });
  await apply.click();
  const appliedUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedUrl.searchParams.get('filters') ?? '[]')).toEqual([
    {
      field: 'vwap',
      operator: 'lt',
      value: '',
      line: 'upper',
      timeframe: '1D',
      target: 'price',
      vwapOptions: { anchor: 'year', bandsMode: 'stdev', bandMultiplier: 2 },
    },
  ]);
  const chip = page.getByRole('button', { name: 'VWAP Year upper ×2 1D below price' });
  await expect(chip).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  await page.getByRole('textbox', { name: 'Preset name' }).fill('Stretched above the yearly band');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Preset saved locally');
  const presetId = await page.getByRole('combobox', { name: 'Saved scanner presets' }).inputValue();
  await page.reload();
  await page.getByRole('combobox', { name: 'Saved scanner presets' }).selectOption(presetId);
  await expect(chip).toBeVisible();
  await chip.click();
  // The chip's condition is a preset, so it reopens there with its own settings stated.
  await expect(editor.getByText('Year anchor · bands at 2 standard deviations')).toBeVisible();
  await expect(editor.getByRole('button', { name: /Price above Upper Band/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  await expect(editor.getByRole('combobox', { name: 'Plot' })).toHaveValue('upper');
  await expect(editor.getByRole('combobox', { name: 'Anchor Period' })).toHaveValue('year');
  await expect(editor.getByRole('spinbutton', { name: 'Bands Multiplier' })).toHaveValue('2');
  await editor.getByRole('button', { name: 'Reset defaults' }).click();
  await expect(editor.getByRole('combobox', { name: 'Anchor Period' })).toHaveValue('session');
  await expect(editor.locator('summary').filter({ hasText: 'VWAP settings' })).toContainText(
    'Defaults',
  );
});

test('a VWAP chip saved before the settings existed keeps screening the Session VWAP', async ({
  page,
}) => {
  await installMocks(page);
  const legacyChip = { field: 'vwap', operator: 'lt', value: '', target: 'price', timeframe: '1D' };
  await page.addInitScript(
    ({ filters }) => {
      window.localStorage.setItem(
        'procharting.scannerPresets',
        JSON.stringify([
          { id: 'legacy-vwap', name: 'Legacy VWAP', filters, createdAt: 1, updatedAt: 2 },
        ]),
      );
    },
    {
      filters: {
        ...DEFAULT_SCANNER_FILTERS,
        assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
        fieldFilters: [legacyChip],
      },
    },
  );
  await page.goto('/scanner');
  const restoredRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      (requestUrl.searchParams.get('filters') ?? '').includes('vwap')
    );
  });
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Legacy VWAP' });
  expect(
    JSON.parse(new URL((await restoredRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([legacyChip]);
  const chip = page.getByRole('button', { name: 'VWAP Session 1D below price' });
  await expect(chip).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await chip.click();
  const editor = page.getByRole('dialog', { name: 'Volume-Weighted Average Price (VWAP) filter' });
  await expect(editor.getByRole('button', { name: /Price above VWAP/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('applies a TradingView preset condition from the moving-average filter', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  await page
    .getByRole('dialog', { name: 'Filters' })
    .getByRole('button', { name: 'Simple Moving Average (SMA)', exact: true })
    .click();

  const editor = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await editor.getByRole('combobox', { name: 'Length' }).selectOption('50');
  await editor.getByRole('combobox', { name: 'Timeframe' }).selectOption('60');

  // The reference list: bias/deviation presets against Price, then crosses against the two
  // nearest standard lengths — with 50 selected those are 200 and 100.
  const presets = editor.getByLabel('Preset conditions');
  await expect(presets.getByRole('button', { name: /^Below Price Bullish bias$/ })).toBeVisible();
  await expect(
    presets.getByRole('button', { name: /^Above Price by 10% or more Large bearish deviation$/ }),
  ).toBeVisible();
  await expect(
    presets.getByRole('button', { name: /^Crosses down SMA, 200 Death cross$/ }),
  ).toBeVisible();
  await expect(
    presets.getByRole('button', { name: /^Below SMA, 100 Bearish alignment$/ }),
  ).toBeVisible();

  await editor.getByRole('searchbox', { name: 'Search conditions' }).fill('golden');
  const goldenCross = presets.getByRole('button', { name: /^Crosses up SMA, 200 Golden cross$/ });
  await expect(presets.getByRole('button')).toHaveCount(1);

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'sma');
  });
  await goldenCross.click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    {
      field: 'sma',
      operator: 'crossesUp',
      value: '',
      length: '50',
      timeframe: '60',
      target: 'sma',
      targetLength: '200',
    },
  ]);

  const chip = page.getByRole('button', { name: 'SMA 50 1h crosses up SMA 200' });
  await expect(chip).toBeVisible();

  // Reopening a preset-built filter lands back on the preset list, not on Manual setup.
  await chip.click();
  const restored = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await expect(restored.getByRole('button', { name: 'Manual setup' })).toBeVisible();
  await expect(restored.getByRole('combobox', { name: 'Condition' })).toHaveCount(0);
});

test('compares a moving average against another series in manual setup', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  await page
    .getByRole('dialog', { name: 'Filters' })
    .getByRole('button', { name: 'Exponential Moving Average (EMA)', exact: true })
    .click();

  const editor = page.getByRole('dialog', { name: 'Exponential Moving Average (EMA) filter' });
  await editor.getByRole('combobox', { name: 'Length' }).selectOption('12');
  await editor.getByRole('combobox', { name: 'Timeframe' }).selectOption('60');
  await editor.getByRole('button', { name: 'Manual setup' }).click();

  // Picking a cross switches the target off "Value" — a cross needs a series on both sides.
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('crossesUp');
  await expect(editor.getByRole('combobox', { name: 'Target' })).toHaveValue('price');
  await expect(editor.getByRole('textbox', { name: 'Value' })).toHaveCount(0);
  await editor.getByRole('combobox', { name: 'Target' }).selectOption('ema');
  await editor.getByRole('combobox', { name: 'Target length' }).selectOption('26');

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'ema');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    {
      field: 'ema',
      operator: 'crossesUp',
      value: '',
      length: '12',
      timeframe: '60',
      target: 'ema',
      targetLength: '26',
    },
  ]);

  // The mock rows carry EMA12/EMA26 on 1h: Apple crossed up, NVIDIA crossed down.
  await expect(page.getByRole('button', { name: 'EMA 12 1h crosses up EMA 26' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // The back arrow returns to the presets before leaving the filter.
  await page.getByRole('button', { name: 'EMA 12 1h crosses up EMA 26' }).click();
  const restored = page.getByRole('dialog', { name: 'Exponential Moving Average (EMA) filter' });
  await expect(restored.getByRole('combobox', { name: 'Condition' })).toHaveValue('crossesUp');
  await restored.getByRole('button', { name: 'Back to preset conditions' }).click();
  await expect(restored.getByRole('button', { name: 'Manual setup' })).toBeVisible();
});

test('a Between moving-average condition offers only a typed Value target', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  await page
    .getByRole('dialog', { name: 'Filters' })
    .getByRole('button', { name: 'Simple Moving Average (SMA)', exact: true })
    .click();
  const editor = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  const target = editor.getByRole('combobox', { name: 'Target' });
  const targetValues = () =>
    target.locator('option').evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value),
    );
  await expect.poll(targetValues).toContain('price');

  // A range is two typed bounds. Offering Price here used to commit a Between that keeps its To
  // and compares a series, a filter `/api/scanner` refuses on every scan until it is removed.
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await expect.poll(targetValues).toEqual(['value']);
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('10');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('20');

  const appliedRequest = page.waitForResponse((response) => {
    const requestUrl = new URL(response.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      (requestUrl.searchParams.get('filters') ?? '').includes('"between"')
    );
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const applied = await appliedRequest;
  expect(applied.status()).toBe(200);
  expect(JSON.parse(new URL(applied.url()).searchParams.get('filters') ?? '[]')).toEqual([
    { field: 'sma', operator: 'between', value: '10', length: '20', timeframe: '1D', valueTo: '20' },
  ]);
});

test('types the percentage bounds of a Below % moving-average filter', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  await page
    .getByRole('dialog', { name: 'Filters' })
    .getByRole('button', { name: 'Simple Moving Average (SMA)', exact: true })
    .click();

  const editor = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  // The band is typed, not chosen off a list, and still needs a series to measure against.
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('belowPercent');
  await expect(editor.getByRole('combobox', { name: 'Target' })).toHaveValue('price');
  await expect(editor.getByRole('combobox', { name: 'Percentage' })).toHaveCount(0);
  const from = editor.getByRole('textbox', { name: 'From percent' });
  const to = editor.getByRole('textbox', { name: 'To percent' });
  await expect(from).toHaveValue('');
  await expect(to).toHaveValue('');
  await expect(editor.getByRole('button', { name: 'Apply' })).toBeDisabled();

  // A band no preset ever offered, with a fractional bound.
  await from.fill('8.5');
  await to.fill('12.25');

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'sma');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    {
      field: 'sma',
      operator: 'belowPercent',
      value: '8.5',
      length: '20',
      timeframe: '1D',
      target: 'price',
      valueTo: '12.25',
    },
  ]);

  // Apple's SMA 20 sits 10% under price, NVIDIA's only 1%.
  const chip = page.getByRole('button', { name: 'SMA 20 1D below price by 8.5%–12.25%' });
  await expect(chip).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // Reopening keeps the typed bounds; clearing the upper one leaves it open-ended.
  await chip.click();
  const restored = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await expect(restored.getByRole('combobox', { name: 'Condition' })).toHaveValue('belowPercent');
  await expect(restored.getByRole('textbox', { name: 'From percent' })).toHaveValue('8.5');
  await expect(restored.getByRole('textbox', { name: 'To percent' })).toHaveValue('12.25');
  await restored.getByRole('textbox', { name: 'From percent' }).fill('0.5');
  await restored.getByRole('textbox', { name: 'To percent' }).fill('');
  await restored.getByRole('button', { name: 'Apply' }).click();

  await expect(
    page.getByRole('button', { name: 'SMA 20 1D below price by 0.5% or more' }),
  ).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
});

test('screens an SMA that sits under price and is rising over a typed lookback', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  await page
    .getByRole('dialog', { name: 'Filters' })
    .getByRole('button', { name: 'Simple Moving Average (SMA)', exact: true })
    .click();

  const editor = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await editor.getByRole('button', { name: 'Manual setup' }).click();
  await editor.getByRole('combobox', { name: 'Length' }).selectOption('150');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('belowPercent');
  await editor.getByRole('textbox', { name: 'From percent' }).fill('5');
  await editor.getByRole('textbox', { name: 'To percent' }).fill('10');

  // Both stocks sit 6.67% under price, so the band alone keeps them both.
  await editor.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();

  // The slope is the second condition on the same chip: higher than it was ten bars ago.
  await page.getByRole('button', { name: 'SMA 150 1D below price by 5%–10%' }).click();
  const slopeEditor = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  const slopeCondition = slopeEditor.getByRole('combobox', { name: 'Slope' });
  await expect(slopeCondition).toHaveValue('');
  await slopeCondition.selectOption('gt');
  // Choosing a condition offers a lookback rather than demanding one blind.
  const barsAgo = slopeEditor.getByRole('textbox', { name: 'Bars ago' });
  await expect(barsAgo).toHaveValue('10');
  await expect(slopeEditor.getByRole('textbox', { name: 'Slope move from' })).toHaveCount(0);

  const slopeRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      slopeLookback?: string;
    }>;
    return filters.some((filter) => filter.slopeLookback !== undefined);
  });
  await slopeEditor.getByRole('button', { name: 'Apply' }).click();
  expect(
    JSON.parse(new URL((await slopeRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'sma',
      operator: 'belowPercent',
      value: '5',
      length: '150',
      timeframe: '1D',
      target: 'price',
      valueTo: '10',
      slopeOperator: 'gt',
      slopeLookback: '10',
    },
  ]);

  // NVIDIA clears the same band but its SMA 150 is falling, so the slope drops it.
  const slopedChip = page.getByRole('button', {
    name: 'SMA 150 1D below price by 5%–10% and higher than 10 bars ago',
  });
  await expect(slopedChip).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // The lookback is typed, so any number works: over 20 bars neither average is resolved.
  await slopedChip.click();
  const reopened = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await expect(reopened.getByRole('combobox', { name: 'Slope' })).toHaveValue('gt');
  await expect(reopened.getByRole('textbox', { name: 'Bars ago' })).toHaveValue('10');
  await reopened.getByRole('textbox', { name: 'Bars ago' }).fill('20');
  await reopened.getByRole('button', { name: 'Apply' }).click();
  await expect(
    page.getByRole('button', {
      name: 'SMA 150 1D below price by 5%–10% and higher than 20 bars ago',
    }),
  ).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);

  // A percentage slope measures the move itself: Apple rose 2.08%, NVIDIA fell 2.33%.
  await page
    .getByRole('button', { name: 'SMA 150 1D below price by 5%–10% and higher than 20 bars ago' })
    .click();
  const banded = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await banded.getByRole('textbox', { name: 'Bars ago' }).fill('10');
  await banded.getByRole('combobox', { name: 'Slope' }).selectOption('belowPercent');
  await banded.getByRole('textbox', { name: 'Slope move from' }).fill('2');
  await banded.getByRole('button', { name: 'Apply' }).click();
  await expect(
    page.getByRole('button', {
      name: 'SMA 150 1D below price by 5%–10% and down 2% or more over 10 bars',
    }),
  ).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
});

test('screens how close price is to its S/R Breaks levels, in percent', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  // The distance to the break above is a rail chip, since finding a setup before it fires is
  // the whole point of bringing the indicator here.
  await addScannerFilter(page, 'Distance to resistance (S/R Breaks) %');
  const editor = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Breaks) % filter',
  });
  // The pivot geometry opens on the indicator's own defaults.
  await expect(editor.getByRole('textbox', { name: 'Left bars' })).toHaveValue('15');
  await expect(editor.getByRole('textbox', { name: 'Right bars' })).toHaveValue('15');
  await expect(
    editor.getByText('rebuilt from 1D bars exactly as the S/R Breaks indicator draws it'),
  ).toBeVisible();

  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('2');

  const request = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'srResistanceDistance');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  expect(JSON.parse(new URL((await request).url()).searchParams.get('filters') ?? '[]')).toEqual([
    {
      field: 'srResistanceDistance',
      operator: 'between',
      value: '0',
      valueTo: '2',
      length: '15',
      length2: '15',
      timeframe: '1D',
    },
  ]);

  // Apple is 1% under its resistance; NVIDIA is already 1% through its own, so a band that
  // starts at zero drops it.
  await expect(page.getByRole('button', { name: '% to R 15/15 1D 0–2' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);
  // And the hit shows how close it actually is, next to the symbol.
  const resistanceHeader = page.getByRole('columnheader', { name: '% to R 15/15 1D' });
  await expect(resistanceHeader).toBeVisible();
  await expect(page.getByRole('cell', { name: '+1.00%' })).toBeVisible();
  const resistanceSortRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('sort') === 'level:srResistanceDistance:15:15:1D' &&
      requestUrl.searchParams.get('direction') === 'desc'
    );
  });
  await resistanceHeader.getByRole('button', { name: '% to R 15/15 1D' }).click();
  await resistanceSortRequest;
  await expect(resistanceHeader).toHaveAttribute('aria-sort', 'descending');

  // Negative bounds are how "already broke out" is asked for, and they swap the two.
  await page.getByRole('button', { name: '% to R 15/15 1D 0–2' }).click();
  const broken = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Breaks) % filter',
  });
  await broken.getByRole('textbox', { name: 'From', exact: true }).fill('-2');
  await broken.getByRole('textbox', { name: 'To', exact: true }).fill('0');
  await broken.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);

  // The pivot bars are part of the question: on a 5/5 geometry Apple's resistance is 5% away,
  // so the same band that caught it before no longer does.
  await page.getByRole('button', { name: '% to R 15/15 1D -2–0' }).click();
  const tighter = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Breaks) % filter',
  });
  await tighter.getByRole('textbox', { name: 'Left bars' }).fill('5');
  await tighter.getByRole('textbox', { name: 'Right bars' }).fill('5');
  await tighter.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await tighter.getByRole('textbox', { name: 'To', exact: true }).fill('2');
  await tighter.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('button', { name: '% to R 5/5 1D 0–2' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // Pivot bars have to be whole bars, and the editor says so rather than applying nonsense.
  await page.getByRole('button', { name: '% to R 5/5 1D 0–2' }).click();
  const invalid = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Breaks) % filter',
  });
  await invalid.getByRole('textbox', { name: 'Left bars' }).fill('0');
  await expect(invalid.getByText('Left and right bars must be whole bars, 1–100.')).toBeVisible();
  await expect(invalid.getByRole('button', { name: 'Apply' })).toBeDisabled();
});

test('screens the native ADX value on the selected timeframe', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Average Directional Index (ADX)');
  const editor = page.getByRole('dialog', { name: 'Average Directional Index (ADX) filter' });
  await expect(editor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('1D');
  await expect(editor.getByRole('combobox', { name: 'Length' })).toHaveCount(0);
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('gte');
  await editor.getByRole('textbox', { name: 'Value' }).fill('25');
  await editor.getByRole('button', { name: 'Apply' }).click();

  await expect(page.getByRole('button', { name: 'ADX 1D greater than or equal 25' })).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);

  await page.getByRole('button', { name: 'ADX 1D greater than or equal 25' }).click();
  const reopened = page.getByRole('dialog', {
    name: 'Average Directional Index (ADX) filter',
  });
  await reopened.getByRole('combobox', { name: 'Timeframe' }).selectOption('1W');
  await reopened.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('button', { name: 'ADX 1W greater than or equal 25' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);
});

test('the RSI panel offers the reference presets, conditions and self-comparison', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Relative Strength Index (RSI)');
  const editor = page.getByRole('dialog', { name: 'Relative Strength Index (RSI) filter' });
  await expect(editor.getByText('Relative strength index', { exact: true })).toBeVisible();
  await expect(editor.getByRole('combobox', { name: 'Length' })).toHaveValue('14');
  await expect(editor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('1D');

  // The one-tap list, in the reference's own order and wording.
  const presets = editor.getByLabel('Preset conditions').getByRole('button');
  await expect(presets).toHaveText([
    'Above 90Extremely overbought',
    'Above 80Strong overbought',
    'Above 70Overbought',
    'Above 60Slightly overbought',
    'Below 40Slightly oversold',
    'Below 30Oversold',
    'Below 20Strong oversold',
    'Below 10Extremely oversold',
  ]);

  // "Below 30" one tap: Apple's 48 stays out, NVIDIA's 61.2 too, so nothing matches.
  await presets.filter({ hasText: 'Below 30' }).click();
  await expect(page.getByRole('button', { name: 'RSI 14 1D below 30' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // Manual setup carries the full twelve conditions and the two targets the field offers.
  await page.getByRole('button', { name: 'RSI 14 1D below 30' }).click();
  const manual = page.getByRole('dialog', { name: 'Relative Strength Index (RSI) filter' });
  await manual.getByRole('button', { name: 'Manual setup', exact: true }).click();
  await expect(manual.getByRole('combobox', { name: 'Condition' }).locator('option')).toHaveText([
    'Above',
    'Above or equal',
    'Below',
    'Below or equal',
    'Crosses',
    'Crosses up',
    'Crosses down',
    'Between',
    'Outside',
    'Equal',
    'Above %',
    'Below %',
  ]);

  // Crossing a typed level, not another series: only Apple came up through 30.
  await manual.getByRole('combobox', { name: 'Condition' }).selectOption('crossesUp');
  await expect(
    manual.getByRole('combobox', { name: 'Target', exact: true }).locator('option'),
  ).toHaveText(['Value', 'Relative strength index']);
  await manual.getByRole('textbox', { name: 'Value', exact: true }).fill('30');
  await manual.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // The daily reading against the same symbol's weekly one, each on its own interval.
  await page.getByRole('button', { name: /^RSI 14 1D crosses up 30/ }).click();
  const compare = page.getByRole('dialog', { name: 'Relative Strength Index (RSI) filter' });
  await compare.getByRole('combobox', { name: 'Condition' }).selectOption('lt');
  await compare.getByRole('combobox', { name: 'Target', exact: true }).selectOption('rsi');
  await expect(compare.getByRole('combobox', { name: 'Target length' })).toHaveValue('14');
  const targetTimeframe = compare.getByRole('combobox', { name: 'Target timeframe' });
  await expect(targetTimeframe).toHaveValue('1D');
  await targetTimeframe.selectOption('1W');
  const request = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('filters')?.includes('targetTimeframe') === true
    );
  });
  await compare.getByRole('button', { name: 'Apply' }).click();
  expect(
    JSON.parse(new URL((await request).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'rsi',
      operator: 'lt',
      value: '',
      length: '14',
      timeframe: '1D',
      target: 'rsi',
      targetLength: '14',
      targetTimeframe: '1W',
    },
  ]);
  // Both symbols sit under their own weekly RSI.
  await expect(page.getByRole('button', { name: 'RSI 14 1D below RSI 14 1W' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
});

test('a one-tap preset drops the target picked in Manual setup', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  const sentFilters = (field: string) =>
    page
      .waitForRequest((candidate) => {
        const requestUrl = new URL(candidate.url());
        if (requestUrl.pathname !== '/api/scanner') return false;
        const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
          field?: string;
        }>;
        return filters.some((filter) => filter.field === field);
      })
      .then((request) => JSON.parse(new URL(request.url()).searchParams.get('filters') ?? '[]'));

  // A target left in Manual setup would turn "Above 70" into RSI above its own RSI.
  await addScannerFilter(page, 'Relative Strength Index (RSI)');
  const rsiEditor = page.getByRole('dialog', { name: 'Relative Strength Index (RSI) filter' });
  await rsiEditor.getByRole('button', { name: 'Manual setup', exact: true }).click();
  await rsiEditor.getByRole('combobox', { name: 'Target', exact: true }).selectOption('rsi');
  await rsiEditor.getByRole('button', { name: 'Back to preset conditions' }).click();
  const rsiRequest = sentFilters('rsi');
  await rsiEditor
    .getByLabel('Preset conditions')
    .getByRole('button')
    .filter({ hasText: 'Above 70' })
    .click();
  const rsiFilter = { field: 'rsi', operator: 'gt', value: '70', length: '14', timeframe: '1D' };
  expect(await rsiRequest).toEqual([rsiFilter]);
  await expect(page.getByRole('button', { name: 'RSI 14 1D above 70' })).toBeVisible();

  // A preset that names its own target keeps it, on the filter's own interval rather than the
  // target timeframe left in Manual setup.
  await addScannerFilter(page, 'Simple Moving Average (SMA)');
  const smaEditor = page.getByRole('dialog', { name: 'Simple Moving Average (SMA) filter' });
  await smaEditor.getByRole('button', { name: 'Manual setup', exact: true }).click();
  await smaEditor.getByRole('combobox', { name: 'Target', exact: true }).selectOption('sma');
  await smaEditor.getByRole('combobox', { name: 'Target timeframe' }).selectOption('1W');
  await smaEditor.getByRole('button', { name: 'Back to preset conditions' }).click();
  const smaRequest = sentFilters('sma');
  await smaEditor
    .getByLabel('Preset conditions')
    .getByRole('button', { name: /^Crosses up SMA, 200 Golden cross$/ })
    .click();
  expect(await smaRequest).toEqual([
    rsiFilter,
    {
      field: 'sma',
      operator: 'crossesUp',
      value: '',
      length: '20',
      timeframe: '1D',
      target: 'sma',
      targetLength: '200',
    },
  ]);
  await expect(page.getByRole('button', { name: 'SMA 20 1D crosses up SMA 200' })).toBeVisible();
});

test('the MACD panel offers both plots, its crossover presets and fixed parameters', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Moving Average Convergence Divergence (MACD)');
  const editor = page.getByRole('dialog', {
    name: 'Moving Average Convergence Divergence (MACD) filter',
  });
  // The periods are stated, not offered: the snapshot serves the chart's shipped 12/26/9 only.
  await expect(
    editor.getByRole('combobox', { name: 'Length', exact: true }),
  ).toHaveCount(0);
  await expect(
    editor
      .getByRole('note', { name: 'Moving Average Convergence Divergence (MACD) parameters' })
      .getByText('12, 26'),
  ).toBeVisible();
  await expect(editor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('1D');

  const presets = editor.getByLabel('Preset conditions').getByRole('button');
  await expect(presets).toHaveText([
    'Level above 0Bullish momentum',
    'Level crosses up 0Bullish zero-line crossover',
    'Level crosses up SignalBullish signal-line crossover',
    'Level crosses down SignalBearish signal-line crossover',
    'Level crosses down 0Bearish zero-line crossover',
    'Level below 0Bearish momentum',
  ]);

  // Apple's level came up through its signal line; NVIDIA's went the other way.
  const crossoverRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('filters')?.includes('targetLine') === true
    );
  });
  await presets.filter({ hasText: 'Level crosses up Signal' }).click();
  expect(
    JSON.parse(new URL((await crossoverRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'macd',
      operator: 'crossesUp',
      value: '',
      line: 'level',
      timeframe: '1D',
      target: 'macd',
      targetLine: 'signal',
    },
  ]);
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // The signal line is a source in its own right, not only a comparison target.
  await page.getByRole('button', { name: /^MACD level 1D crosses up MACD/ }).click();
  const manual = page.getByRole('dialog', {
    name: 'Moving Average Convergence Divergence (MACD) filter',
  });
  await manual.getByRole('button', { name: 'Manual setup', exact: true }).click();
  const plot = manual.getByRole('combobox', { name: 'Plot' });
  await expect(plot.locator('option')).toHaveText(['Level', 'Signal']);
  await expect(plot).toHaveValue('level');
  await plot.selectOption('signal');
  await manual.getByRole('combobox', { name: 'Condition' }).selectOption('lt');
  await manual.getByRole('combobox', { name: 'Target', exact: true }).selectOption('value');
  await manual.getByRole('textbox', { name: 'Value', exact: true }).fill('0.5');
  await manual.getByRole('button', { name: 'Apply' }).click();
  // NVIDIA's signal line is 0.2, Apple's is 0.9.
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
});

test('the ATR % panel offers its percentage presets and its five conditions', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Average True Range Percent (ATR %)');
  const editor = page.getByRole('dialog', { name: 'Average True Range Percent (ATR %) filter' });
  await expect(editor.getByRole('combobox', { name: 'Length' })).toHaveValue('14');
  const presets = editor.getByLabel('Preset conditions').getByRole('button');
  await expect(presets).toHaveText([
    'Above 1%',
    'Above 2%',
    'Above 5%',
    'Above 10%',
    'Above 20%',
    'Above 50%',
    'Above 100%',
  ]);

  // Apple's daily ATR is 3% of its close and NVIDIA's is 5%, so 2% keeps both and 10% neither.
  await presets.filter({ hasText: 'Above 2%' }).click();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();

  // ATR % is the short list: no crossover and no percentage band, but Outside is its own.
  await page.getByRole('button', { name: 'ATR % 14 1D above 2' }).click();
  const manual = page.getByRole('dialog', { name: 'Average True Range Percent (ATR %) filter' });
  await manual.getByRole('button', { name: 'Manual setup', exact: true }).click();
  await expect(manual.getByRole('combobox', { name: 'Condition' }).locator('option')).toHaveText([
    'Above',
    'Below',
    'Between',
    'Outside',
    'Equal',
  ]);
  await expect(
    manual.getByRole('combobox', { name: 'Target', exact: true }).locator('option'),
  ).toHaveText(['Value', 'Average true range %']);
  await expect(manual.locator('[data-value-unit="%"]')).toHaveText('%');

  // Only NVIDIA's daily volatility runs above its own weekly.
  await manual.getByRole('combobox', { name: 'Target', exact: true }).selectOption('atrPercent');
  await manual.getByRole('combobox', { name: 'Target timeframe' }).selectOption('1W');
  await manual.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('button', { name: 'ATR % 14 1D above ATR % 14 1W' })).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
});

test('filters MACD pivot divergence buy and sell signals confirming now', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'MACD Divergence');
  const editor = page.getByRole('dialog', { name: 'MACD Divergence filter' });
  const signal = editor.getByRole('combobox', { name: 'MACD Divergence signal' });
  const timeframe = editor.getByRole('combobox', { name: 'MACD Divergence timeframe' });
  await expect(signal).toHaveValue('buy');
  await expect(signal).toBeFocused();
  await expect(signal.locator('option')).toHaveText(['Buy signal now', 'Sell signal now']);
  await expect(timeframe).toHaveValue('1D');
  await expect(timeframe.locator('option')).toHaveText([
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
  expect(
    await timeframe
      .locator('option')
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
  ).toEqual(['1', '5', '15', '30', '60', '120', '240', '1D', '1W', '1M']);
  // The chip explains the pivot rule it screens.
  await expect(editor.getByText(/lower price low against a higher MACD low/)).toBeVisible();

  const sellRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('filters')?.includes('macdDivergence') === true
    );
  });
  await signal.selectOption('sell');
  await editor.getByRole('button', { name: 'Apply' }).click();
  expect(JSON.parse(new URL((await sellRequest).url()).searchParams.get('filters') ?? '[]')).toEqual([
    { field: 'macdDivergence', operator: 'is', value: 'sell', timeframe: '1D' },
  ]);

  // Apple's daily pivot signal is a sell; NVIDIA's is a buy.
  const sellChip = page.getByRole('button', {
    name: 'MACD Divergence 1D · Sell signal now',
    exact: true,
  });
  await expect(sellChip).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // A second chip on another timeframe is its own filter rather than an edit of the first.
  await addScannerFilter(page, 'MACD Divergence');
  const secondEditor = page.getByRole('dialog', { name: 'MACD Divergence filter' });
  await secondEditor.getByRole('combobox', { name: 'MACD Divergence signal' }).selectOption('sell');
  await secondEditor
    .getByRole('combobox', { name: 'MACD Divergence timeframe' })
    .selectOption('120');
  const bothRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.length === 2;
  });
  await secondEditor.getByRole('button', { name: 'Apply' }).click();
  expect(JSON.parse(new URL((await bothRequest).url()).searchParams.get('filters') ?? '[]')).toEqual([
    { field: 'macdDivergence', operator: 'is', value: 'sell', timeframe: '1D' },
    { field: 'macdDivergence', operator: 'is', value: 'sell', timeframe: '120' },
  ]);

  const twoHourChip = page.getByRole('button', {
    name: 'MACD Divergence 2h · Sell signal now',
    exact: true,
  });
  await expect(sellChip).toBeVisible();
  await expect(twoHourChip).toBeVisible();
  // Apple has the daily sell but no 2h event, NVIDIA the reverse, so neither row survives both.
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // Removing one chip must leave the other untouched.
  const removeDailyRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      timeframe?: string;
    }>;
    return filters.length === 1 && filters[0]?.timeframe === '120';
  });
  await page
    .getByRole('button', {
      name: 'Remove MACD Divergence filter · 1D · Sell signal now',
      exact: true,
    })
    .click();
  await removeDailyRequest;
  await expect(sellChip).toHaveCount(0);
  await expect(twoHourChip).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
});

test('screens the first Supertrend candle and an all-timeframe alignment', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  await catalog.getByRole('button', { name: 'Supertrend', exact: true }).click();

  const editor = page.getByRole('dialog', { name: 'Supertrend filter' });
  const direction = editor.getByRole('combobox', { name: 'Supertrend direction' });
  const timeframe = editor.getByRole('combobox', { name: 'Supertrend timeframe' });
  const trendState = editor.getByRole('combobox', { name: 'Trend state' });
  await expect(direction).toHaveValue('up');
  await expect(direction.locator('option')).toHaveText(['Up trend', 'Down trend']);
  await expect(timeframe.locator('option')).toHaveCount(11);
  await expect(timeframe.getByRole('option', { name: 'All timeframes', exact: true })).toHaveCount(
    1,
  );
  await expect(trendState.locator('option')).toHaveText([
    'Current trend',
    'First candle after flip',
    'Exact candles since flip',
  ]);
  await trendState.selectOption({ label: 'Exact candles since flip' });
  const exactCandles = editor.getByLabel('Candles since flip');
  await exactCandles.fill('101');
  await expect(exactCandles).toHaveAttribute('aria-invalid', 'true');
  await expect(editor.getByText('Enter a whole number from 1 to 100.')).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await exactCandles.fill('7');
  await expect(exactCandles).toHaveValue('7');
  await expect(exactCandles).toHaveAttribute('aria-invalid', 'false');
  await timeframe.selectOption('60');
  await trendState.selectOption({ label: 'First candle after flip' });

  const firstCandleRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'supertrend');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  expect(
    JSON.parse(new URL((await firstCandleRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'supertrend',
      operator: 'is',
      value: 'up',
      timeframe: '60',
      trendAge: '1',
    },
  ]);

  const firstCandleChip = page.getByRole('button', {
    name: 'Supertrend 1h up · first candle',
  });
  await expect(firstCandleChip).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Supertrend.*1h Direction/ })).toBeVisible();
  const trendAgeHeader = page.getByRole('columnheader', { name: /Trend age.*1h Candles/ });
  await expect(trendAgeHeader).toBeVisible();
  const appleRow = page.locator('tbody tr[role="link"]').filter({ hasText: 'Apple Inc.' });
  await expect(appleRow.getByRole('cell', { name: 'Up', exact: true })).toBeVisible();
  await expect(appleRow.getByRole('cell', { name: '1', exact: true })).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  const trendAgeSortRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('sort') === 'STA|60' &&
      requestUrl.searchParams.get('direction') === 'desc'
    );
  });
  await trendAgeHeader.getByRole('button', { name: /Trend age.*1h Candles/ }).click();
  await trendAgeSortRequest;
  await expect(trendAgeHeader).toHaveAttribute('aria-sort', 'descending');

  await firstCandleChip.click();
  const reopened = page.getByRole('dialog', { name: 'Supertrend filter' });
  await expect(
    reopened.getByRole('combobox', { name: 'Supertrend timeframe' }).locator('option:checked'),
  ).toHaveText('1 hour');
  await expect(
    reopened.getByRole('combobox', { name: 'Trend state' }).locator('option:checked'),
  ).toHaveText('First candle after flip');

  const allTimeframesRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      allTimeframes?: boolean;
    }>;
    return filters.some((filter) => filter.allTimeframes);
  });
  await reopened
    .getByRole('combobox', { name: 'Supertrend timeframe' })
    .selectOption({ label: 'All timeframes' });
  await reopened.getByRole('button', { name: 'Apply' }).click();
  expect(
    JSON.parse(new URL((await allTimeframesRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'supertrend',
      operator: 'is',
      value: 'up',
      allTimeframes: true,
    },
  ]);

  await expect(page.getByRole('button', { name: 'Supertrend all timeframes up' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Supertrend.*Direction/ })).toHaveCount(10);
  await expect(page.getByRole('columnheader', { name: /Trend age.*Candles/ })).toHaveCount(10);
  await expect(appleRow.getByRole('cell', { name: 'Up', exact: true })).toHaveCount(10);
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);
});

test('screens distance to the strongest S/R Vol zone, floored by its 1-10 strength', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Distance to resistance (S/R Vol) %');
  const editor = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Vol) % filter',
  });
  // The chip's one parameter is how strong a zone it will accept, on the market-wide 1-10 scale.
  const strength = editor.getByRole('combobox', { name: 'Min strength' });
  await expect(strength).toHaveValue('1');
  await expect(strength.locator('option')).toHaveText([
    'Any zone',
    '2 or stronger',
    '3 or stronger',
    '4 or stronger',
    '5 or stronger (above average)',
    '6 or stronger',
    '7 or stronger',
    '8 or stronger (strong)',
    '9 or stronger',
    '10 only (strongest)',
  ]);
  // A zone is merged from all three timeframes at once, so the chip has no timeframe to pick.
  await expect(editor.getByRole('combobox', { name: 'Timeframe' })).toHaveCount(0);
  await expect(editor.getByRole('textbox', { name: 'Left bars' })).toHaveCount(0);
  // One-tap conditions open first; the typed condition is one click behind them.
  await expect(editor.getByRole('button', { name: /Within 2% of the zone/ })).toBeVisible();
  await editor.getByRole('button', { name: 'Adjust condition' }).click();
  await expect(editor.getByText('raise the minimum strength')).toBeVisible();
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('3');

  const request = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'srVolumeResistanceDistance');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  expect(JSON.parse(new URL((await request).url()).searchParams.get('filters') ?? '[]')).toEqual([
    {
      field: 'srVolumeResistanceDistance',
      operator: 'between',
      value: '0',
      valueTo: '3',
      minStrength: '1',
      volumeZoneOptions: SCANNER_VOLUME_ZONE_OPTIONS,
    },
  ]);

  // Apple's strongest resistance zone is 2% up and rated 4, found by the daily timeframe alone.
  await expect(page.getByRole('button', { name: 'Vol % to R 0–3' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Vol % to R' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Level strength' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '+2.00%' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '4 D', exact: true })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // The floor qualifies the row rather than moving the level: a 4 cannot answer a chip asking 5.
  await page.getByRole('button', { name: 'Vol % to R 0–3' }).click();
  const floored = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Vol) % filter',
  });
  await floored.getByRole('combobox', { name: 'Min strength' }).selectOption('5');
  await expect(floored.getByText('rates below 5 are excluded')).toBeVisible();
  const flooredRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      minStrength?: string;
    }>;
    return filters.some((filter) => filter.minStrength === '5');
  });
  await floored.getByRole('button', { name: 'Apply' }).click();
  expect(
    JSON.parse(new URL((await flooredRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'srVolumeResistanceDistance',
      operator: 'between',
      value: '0',
      valueTo: '3',
      minStrength: '5',
      volumeZoneOptions: SCANNER_VOLUME_ZONE_OPTIONS,
    },
  ]);
  await expect(page.getByRole('button', { name: 'Vol % to R ≥5 0–3' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Level strength ≥5' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);

  // A break screen still finds the name price has already gone through.
  await page.getByRole('button', { name: 'Vol % to R ≥5 0–3' }).click();
  const broken = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Vol) % filter',
  });
  await broken.getByRole('combobox', { name: 'Min strength' }).selectOption('1');
  await broken.getByRole('textbox', { name: 'From', exact: true }).fill('-3');
  await broken.getByRole('textbox', { name: 'To', exact: true }).fill('0');
  await broken.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('button', { name: 'Vol % to R -3–0' })).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByRole('cell', { name: '3 D', exact: true })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
});

test('screens the S/R Vol support zone from a one-tap condition, under the strength floor', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Distance to support (S/R Vol) %');
  const editor = page.getByRole('dialog', {
    name: 'Distance to support (S/R Vol) % filter',
  });
  // The same bands the Auto Trend Line chip offers, minus the two a zone cannot answer: a zone
  // has no bar-level cross column, and `near`/`touches` are trend-line-only at validation.
  await expect(editor.getByLabel('Preset conditions').getByRole('button')).toHaveText([
    'Near the zone within 1%Either side of the zone',
    'Near the zone within 2%Either side of the zone',
    'Within 1% of the zoneAbout to test it',
    'Within 2% of the zoneApproaching',
    'Within 5% of the zoneIn range',
    'Just crossed the zoneUp to 3% past',
    '1% to 5% past the zoneCross has run',
    'Has not reached itZone still ahead',
  ]);
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveCount(0);

  const bandRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'srVolumeSupportDistance');
  });
  await editor.getByRole('button', { name: /Within 5% of the zone/ }).click();
  expect(
    JSON.parse(new URL((await bandRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'srVolumeSupportDistance',
      operator: 'between',
      value: '0',
      valueTo: '5',
      minStrength: '1',
      volumeZoneOptions: SCANNER_VOLUME_ZONE_OPTIONS,
    },
  ]);

  // Apple's support zone sits 4% below the close, rated 9 and found by all three timeframes.
  await expect(page.getByRole('button', { name: 'Vol % to S 0–5' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Vol % to S' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '+4.00%' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '9 DWM', exact: true })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  // NVIDIA carries a resistance zone and no support, so it has no support to answer with.
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // Reopening lands back on the list with the tapped condition marked, not in the typed editor.
  await page.getByRole('button', { name: 'Vol % to S 0–5' }).click();
  const reopened = page.getByRole('dialog', {
    name: 'Distance to support (S/R Vol) % filter',
  });
  await expect(reopened.getByRole('button', { name: /Within 5% of the zone/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // The floor is a separate control, and it applies to whichever condition was tapped.
  const flooredRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      minStrength?: string;
    }>;
    return filters.some((filter) => filter.minStrength === '10');
  });
  await reopened.getByRole('combobox', { name: 'Min strength' }).selectOption('10');
  await reopened.getByRole('button', { name: /Within 5% of the zone/ }).click();
  expect(
    JSON.parse(new URL((await flooredRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'srVolumeSupportDistance',
      operator: 'between',
      value: '0',
      valueTo: '5',
      minStrength: '10',
      volumeZoneOptions: SCANNER_VOLUME_ZONE_OPTIONS,
    },
  ]);
  await expect(page.getByRole('button', { name: 'Vol % to S ≥10 0–5' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);

  // Adjust condition opens the typed editor on the tapped band, and goes back to the list.
  await page.getByRole('button', { name: 'Vol % to S ≥10 0–5' }).click();
  const manual = page.getByRole('dialog', {
    name: 'Distance to support (S/R Vol) % filter',
  });
  await manual.getByRole('button', { name: 'Adjust condition' }).click();
  await expect(manual.getByRole('combobox', { name: 'Condition' })).toHaveValue('between');
  await expect(manual.getByRole('textbox', { name: 'From', exact: true })).toHaveValue('0');
  await expect(manual.getByRole('textbox', { name: 'To', exact: true })).toHaveValue('5');
  await manual.getByRole('button', { name: 'Back to preset conditions' }).click();
  await expect(manual.getByRole('button', { name: /Just crossed the zone/ })).toBeVisible();
});

test('loads a saved screen whose S/R Vol chip carries the timeframe the field used to offer', async ({
  page,
}) => {
  await installMocks(page);
  // The editor used to write the timeframe the levels were rebuilt on, intraday values included,
  // before the tiers replaced it and the zones replaced the tiers. Refusing one now does not
  // screen anything out: it deletes the chip, and takes the whole saved screen with it, because
  // a preset is only loaded when every filter in it validates.
  await page.addInitScript(
    ({ filters }) => {
      window.localStorage.setItem(
        'procharting.scannerPresets',
        JSON.stringify([
          {
            id: 'legacy-volume-level',
            name: 'Legacy S/R Vol screen',
            filters,
            createdAt: 1,
            updatedAt: 2,
          },
        ]),
      );
    },
    {
      filters: {
        ...DEFAULT_SCANNER_FILTERS,
        assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
        fieldFilters: [
          {
            field: 'srVolumeSupportDistance',
            operator: 'between',
            value: '0',
            valueTo: '5',
            timeframe: '60',
          },
        ],
      },
    },
  );

  await page.goto('/scanner');
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Legacy S/R Vol screen' });

  // An hourly value names no zone strength, so the chip screens on every zone, as it reads.
  await expect(page.getByRole('button', { name: 'Vol % to S 0–5' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Vol % to S' })).toBeVisible();
  // Apple's support zone sits 4% below the close, rated 9 and found by all three timeframes.
  await expect(page.getByRole('cell', { name: '+4.00%' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '9 DWM', exact: true })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  // NVIDIA's row carries a resistance zone and no support, so it has no support to answer with:
  // the deprecated per-tier `SRVS` written beside the zones is not one.
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);
});

test('screens distance to the nearest Auto Trend Line, and the break itself', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addTrendlineFilter(page, 'resistance');
  const editor = page.getByRole('dialog', { name: TRENDLINE_DIALOG });
  // One-tap conditions stay available alongside the adjustable geometry editor.
  await expect(editor.getByRole('button', { name: /Within 2% of the line/ })).toBeVisible();
  await expect(editor.getByRole('textbox', { name: 'Left bars' })).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('1D');

  const bandRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'trendlineResistanceDistance');
  });
  await editor.getByRole('button', { name: /Within 5% of the line/ }).click();
  expect(
    JSON.parse(new URL((await bandRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'trendlineResistanceDistance',
      operator: 'between',
      value: '0',
      valueTo: '5',
      timeframe: '1D',
      trendlineOptions: SCANNER_TRENDLINE_OPTIONS,
    },
  ]);

  await expect(page.getByRole('button', { name: 'Trend % to R 1D 0–5' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Trend % to R 1D' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '+5.00%' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  // The breakout condition takes no number at all, and finds the row that crossed instead.
  await page.getByRole('button', { name: 'Trend % to R 1D 0–5' }).click();
  const reopened = page.getByRole('dialog', { name: TRENDLINE_DIALOG });
  const crossRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      operator?: string;
    }>;
    return filters.some((filter) => filter.operator === 'crossesUp');
  });
  await reopened.getByRole('button', { name: /Breaking out now/ }).click();
  expect(
    JSON.parse(new URL((await crossRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'trendlineResistanceDistance',
      operator: 'crossesUp',
      value: '',
      timeframe: '1D',
      trendlineOptions: SCANNER_TRENDLINE_OPTIONS,
    },
  ]);

  await expect(page.getByRole('button', { name: 'Trend % to R 1D crosses up' })).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
  // The column still quotes the distance, so a breakout says how far past the line it already is.
  await expect(page.getByRole('cell', { name: '−1.00%' })).toBeVisible();

  // Manual setup exposes the crosses beside the numeric conditions, and drops the value inputs.
  await page.getByRole('button', { name: 'Trend % to R 1D crosses up' }).click();
  const manual = page.getByRole('dialog', { name: TRENDLINE_DIALOG });
  await manual.getByRole('button', { name: 'Adjust condition & trend lines' }).click();
  await expect(manual.getByRole('combobox', { name: 'Condition' })).toHaveValue('crossesUp');
  await expect(manual.getByRole('textbox', { name: 'Value', exact: true })).toHaveCount(0);
  await manual.getByRole('combobox', { name: 'Condition' }).selectOption('lt');
  await expect(manual.getByRole('textbox', { name: 'Value', exact: true })).toBeVisible();
});

test('offers one Auto Trend Line filter whose Side control picks the line', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  // One catalog entry, reachable by either word, because the side is a control inside it.
  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  await expect(catalog.getByRole('button', { name: TRENDLINE_FILTER, exact: true })).toHaveCount(1);
  const search = catalog.getByRole('searchbox', { name: 'Search available filters' });
  for (const needle of ['support', 'resistance', 'Auto Trend Lines']) {
    await search.fill(needle);
    await expect(catalog.getByRole('button', { name: TRENDLINE_FILTER, exact: true })).toHaveCount(
      1,
    );
  }
  await search.fill('');
  await catalog.getByRole('button', { name: TRENDLINE_FILTER, exact: true }).click();

  const editor = page.getByRole('dialog', { name: TRENDLINE_DIALOG });
  await expect(editor).toContainText('Distance to the resistance trend line');
  await expect(editor.getByRole('combobox', { name: 'Side' })).toHaveValue(
    'trendlineResistanceDistance',
  );
  await editor.getByRole('combobox', { name: 'Side' }).selectOption('trendlineSupportDistance');
  // The heading and the one-tap list follow the side, so the two are never out of step.
  await expect(editor).toContainText('Distance to the support trend line');
  await expect(editor.getByRole('button', { name: /Breaking down now/ })).toBeVisible();
  await expect(editor.getByRole('button', { name: /Breaking out now/ })).toHaveCount(0);

  const supportRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'trendlineSupportDistance');
  });
  await editor.getByRole('button', { name: /Within 2% of the line/ }).click();
  expect(
    JSON.parse(new URL((await supportRequest).url()).searchParams.get('filters') ?? '[]'),
  ).toEqual([
    {
      field: 'trendlineSupportDistance',
      operator: 'between',
      value: '0',
      valueTo: '2',
      timeframe: '1D',
      trendlineOptions: SCANNER_TRENDLINE_OPTIONS,
    },
  ]);
  // The geometry /scanner hands out is not "custom" to the person it handed it to.
  const chip = page
    .getByRole('group', { name: 'Applied filters' })
    .locator('button[title]')
    .first();
  expect(await chip.getAttribute('title')).not.toContain('Custom settings');

  // One row stands for both sides, so a support chip still ticks it.
  await page.getByRole('button', { name: 'Add filter' }).click();
  await expect(
    page
      .getByRole('dialog', { name: 'Filters' })
      .getByRole('button', { name: TRENDLINE_FILTER, exact: true })
      .locator('svg'),
  ).toHaveCount(1);
  await page.getByRole('button', { name: 'Close filters' }).click();

  // Flipping the side on a saved chip swaps it rather than leaving two.
  await chip.click();
  await editor.getByRole('combobox', { name: 'Side' }).selectOption('trendlineResistanceDistance');
  await editor.getByRole('button', { name: /Within 2% of the line/ }).click();
  await expect(
    page.getByRole('group', { name: 'Applied filters' }).locator('button[title]'),
  ).toHaveCount(1);
  await expect(page.getByRole('columnheader', { name: 'Trend % to R 1D' })).toBeVisible();
});

test('picks the Auto Trend Line side from inside the manual editor too', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addTrendlineFilter(page, 'resistance');
  const editor = page.getByRole('dialog', { name: TRENDLINE_DIALOG });
  await editor.getByRole('button', { name: 'Adjust condition & trend lines' }).click();
  await editor.getByRole('combobox', { name: 'Side' }).selectOption('trendlineSupportDistance');
  await expect(editor).toContainText('support line');
  // Settings typed before the side changed survive it: the editor is not remounted.
  if (!(await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).isVisible())) {
    await editor.locator('summary').filter({ hasText: 'Trend line settings' }).click();
  }
  await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).fill('7');
  await editor.getByRole('combobox', { name: 'Side' }).selectOption('trendlineResistanceDistance');
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveValue(
    '7',
  );
  await editor.getByRole('combobox', { name: 'Side' }).selectOption('trendlineSupportDistance');

  const scanRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === '/api/scanner' &&
      url.searchParams.get('filters')?.includes('trendlineSupportDistance') === true
    );
  });
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  const sent = JSON.parse(new URL((await scanRequest).url()).searchParams.get('filters') ?? '[]');
  expect(sent).toEqual([
    {
      field: 'trendlineSupportDistance',
      operator: 'near',
      value: '1',
      timeframe: '1D',
      trendlineOptions: { ...SCANNER_TRENDLINE_OPTIONS, pivotBars: 7 },
    },
  ]);
});

test('lays the S/R editor out like every other three-parameter filter', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  /** The row's size and its inset inside its own popover — the two chips anchor at different x. */
  const parameterRow = async (dialog: string, row: string) => {
    const box = await page.getByRole('dialog', { name: dialog }).locator(row).boundingBox();
    const shell = await page.getByRole('dialog', { name: dialog }).boundingBox();
    return { width: Math.round(box!.width), inset: Math.round(box!.x - shell!.x) };
  };

  // The reference: EMA Cross carries the same three parameters and has always fitted.
  await addScannerFilter(page, 'EMA Cross');
  const reference = await parameterRow('EMA Cross filter', '[aria-label="Indicator parameters"]');
  await page.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Distance to support (S/R Breaks) %');
  const editor = page.getByRole('dialog', {
    name: 'Distance to support (S/R Breaks) % filter',
  });
  const parameters = editor.locator('[aria-label="Pivot parameters"]');
  await expect(parameters).toBeVisible();

  // Left bars / Right bars / Timeframe occupy the same row the reference does, rather than
  // pushing it wider than the popover can show.
  expect(
    await parameterRow(
      'Distance to support (S/R Breaks) % filter',
      '[aria-label="Pivot parameters"]',
    ),
  ).toEqual(reference);

  // Nothing inside the popover may reach past its clipped edges — the symptom of an
  // overflowing row is a hint or a label sliced off rather than an obviously broken box.
  const overflow = await editor.evaluate((node) => {
    const shell = node.getBoundingClientRect();
    return [...node.querySelectorAll('*')]
      .map((child) => {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return null;
        const left = Math.round(shell.left - rect.left);
        const right = Math.round(rect.right - shell.right);
        return left > 1 || right > 1
          ? { text: (child.textContent ?? '').trim().slice(0, 28), left, right }
          : null;
      })
      .filter(Boolean);
  });
  expect(overflow).toEqual([]);

  // The three fields share the row evenly and line up, the way the reference ones do.
  const fields = await parameters.evaluate((node) =>
    [...node.querySelectorAll('label')].map((label) => {
      const rect = label.getBoundingClientRect();
      const control = label.querySelector('input, select')!.getBoundingClientRect();
      return {
        width: Math.round(rect.width),
        controlTop: Math.round(control.top),
        controlHeight: Math.round(control.height),
        controlWidth: Math.round(control.width),
      };
    }),
  );
  expect(fields).toHaveLength(3);
  expect(new Set(fields.map((field) => field.width)).size).toBe(1);
  expect(new Set(fields.map((field) => field.controlTop)).size).toBe(1);
  expect(new Set(fields.map((field) => field.controlHeight)).size).toBe(1);
  // Each control fills its own field: an unstyled input keeps its intrinsic width instead.
  fields.forEach((field) => expect(field.controlWidth).toBe(field.width));

  // The popover narrows with the viewport, so the row has to keep shrinking with it.
  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await editor.evaluate((node) => {
    const shell = node.getBoundingClientRect();
    const row = node.querySelector('[aria-label="Pivot parameters"]')!.getBoundingClientRect();
    return { fits: row.width <= shell.width, shell: Math.round(shell.width) };
  });
  expect(narrow.shell).toBeLessThan(390);
  expect(narrow.fits).toBe(true);
});

test('rebuilds the S/R levels on the chosen timeframe', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Distance to resistance (S/R Breaks) %');
  const editor = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Breaks) % filter',
  });
  const timeframe = editor.getByRole('combobox', { name: 'Timeframe' });
  await expect(timeframe).toHaveValue('1D');
  await timeframe.selectOption('1W');
  await expect(editor.getByText('rebuilt from 1W bars')).toBeVisible();

  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('2');

  const request = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
      timeframe?: string;
    }>;
    return filters.some(
      (filter) => filter.field === 'srResistanceDistance' && filter.timeframe === '1W',
    );
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  await request;

  // Apple's weekly resistance is 2% above price where its daily one is 1%, so the weekly chip
  // reads the weekly series and not the daily one that shares its geometry.
  await expect(page.getByRole('button', { name: '% to R 15/15 1W 0–2' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: '% to R 15/15 1W' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '+2.00%' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  // Reopening restores the timeframe rather than snapping back to daily.
  await page.getByRole('button', { name: '% to R 15/15 1W 0–2' }).click();
  const reopened = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Breaks) % filter',
  });
  await expect(reopened.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('1W');

  // Dropping back to daily re-reads the daily series on the same chip: 1% rather than 2%, so
  // a band that stops at 1.5% keeps the name on the weekly and loses it on the daily.
  await reopened.getByRole('combobox', { name: 'Timeframe' }).selectOption('1D');
  await reopened.getByRole('textbox', { name: 'To', exact: true }).fill('1.5');
  await reopened.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('button', { name: '% to R 15/15 1D 0–1.5' })).toBeVisible();
  await expect(page.getByRole('button', { name: '% to R 15/15 1W 0–2' })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: '+1.00%' })).toBeVisible();
});

test('filters the latest EMA cross by direction and restores both lengths', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  await catalog.getByRole('button', { name: 'EMA Cross', exact: true }).click();

  const editor = page.getByRole('dialog', { name: 'EMA Cross filter' });
  const fastLength = editor.getByRole('combobox', { name: 'Fast length' });
  const slowLength = editor.getByRole('combobox', { name: 'Slow length' });
  const timeframe = editor.getByRole('combobox', { name: 'Timeframe' });
  const direction = editor.getByRole('combobox', { name: 'Direction' });
  await expect(fastLength).toHaveValue('9');
  await expect(slowLength).toHaveValue('21');
  await expect(timeframe).toHaveValue('1D');
  await expect(direction).toHaveValue('up');
  await expect(direction.locator('option')).toHaveText(['Crossed up', 'Crossed down']);
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveCount(0);
  await expect(editor.getByRole('textbox', { name: 'Value' })).toHaveCount(0);

  await fastLength.selectOption('12');
  await slowLength.selectOption('26');
  await timeframe.selectOption('60');
  await direction.selectOption('down');

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'emaCross');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    {
      field: 'emaCross',
      operator: 'is',
      value: 'down',
      length: '12',
      length2: '26',
      timeframe: '60',
    },
  ]);

  const appliedChip = page.getByRole('button', {
    name: 'EMA Cross 12/26 1h crossed down',
  });
  await expect(appliedChip).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);

  await appliedChip.click();
  const restoredEditor = page.getByRole('dialog', { name: 'EMA Cross filter' });
  await expect(restoredEditor.getByRole('combobox', { name: 'Fast length' })).toHaveValue('12');
  await expect(restoredEditor.getByRole('combobox', { name: 'Slow length' })).toHaveValue('26');
  await expect(restoredEditor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('60');
  await expect(restoredEditor.getByRole('combobox', { name: 'Direction' })).toHaveValue('down');
  await restoredEditor.getByRole('combobox', { name: 'Direction' }).selectOption('up');
  await restoredEditor.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('button', { name: 'EMA Cross 12/26 1h crossed up' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'EMA Cross 12/26 1h crossed up' }).click();
  const mobileEditor = page.getByRole('dialog', { name: 'EMA Cross filter' });
  const editorBox = await mobileEditor.boundingBox();
  expect(editorBox?.width).toBeLessThanOrEqual(390);
  await expect(mobileEditor.getByRole('combobox', { name: 'Fast length' })).toBeVisible();
  await expect(mobileEditor.getByRole('combobox', { name: 'Slow length' })).toBeVisible();
  await expect(mobileEditor.getByRole('combobox', { name: 'Direction' })).toBeVisible();
});

test('filters the latest SMA cross by direction and restores both lengths', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  await catalog.getByRole('button', { name: 'SMA Cross', exact: true }).click();

  const editor = page.getByRole('dialog', { name: 'SMA Cross filter' });
  const fastLength = editor.getByRole('combobox', { name: 'Fast length' });
  const slowLength = editor.getByRole('combobox', { name: 'Slow length' });
  const timeframe = editor.getByRole('combobox', { name: 'Timeframe' });
  const direction = editor.getByRole('combobox', { name: 'Direction' });
  await expect(fastLength).toHaveValue('9');
  await expect(slowLength).toHaveValue('21');
  await expect(timeframe).toHaveValue('1D');
  await expect(direction).toHaveValue('up');

  await fastLength.selectOption('12');
  await slowLength.selectOption('26');
  await timeframe.selectOption('60');
  await direction.selectOption('down');

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'smaCross');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    {
      field: 'smaCross',
      operator: 'is',
      value: 'down',
      length: '12',
      length2: '26',
      timeframe: '60',
    },
  ]);

  const appliedChip = page.getByRole('button', {
    name: 'SMA Cross 12/26 1h crossed down',
  });
  await expect(appliedChip).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);

  await appliedChip.click();
  const restoredEditor = page.getByRole('dialog', { name: 'SMA Cross filter' });
  await expect(restoredEditor.getByRole('combobox', { name: 'Fast length' })).toHaveValue('12');
  await expect(restoredEditor.getByRole('combobox', { name: 'Slow length' })).toHaveValue('26');
  await expect(restoredEditor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('60');
  await expect(restoredEditor.getByRole('combobox', { name: 'Direction' })).toHaveValue('down');
});

test('uses the TradingView-style Relative Volume timeframe flow', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Relative volume');
  const editor = page.getByRole('dialog', { name: 'Relative volume filter' });
  await expect(editor).toBeVisible();
  await expect(editor.getByText('Relative volume (10D)')).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Length' })).toHaveCount(0);

  const timeframe = editor.getByRole('combobox', { name: 'Timeframe' });
  await expect(timeframe).toHaveValue('1D');
  await expect(timeframe.locator('option')).toHaveText([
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
  await timeframe.selectOption('60');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('gte');
  await editor.getByRole('textbox', { name: 'Value' }).fill('1.5');

  const appliedRequest = page.waitForRequest((request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/scanner') return false;
    const filters = JSON.parse(requestUrl.searchParams.get('filters') ?? '[]') as Array<{
      field?: string;
    }>;
    return filters.some((filter) => filter.field === 'relativeVolume');
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  const appliedRequestUrl = new URL((await appliedRequest).url());
  expect(JSON.parse(appliedRequestUrl.searchParams.get('filters') ?? '[]')).toEqual([
    { field: 'relativeVolume', operator: 'gte', value: '1.5', timeframe: '60' },
  ]);

  await page.getByRole('button', { name: /Rel vol 1h.*greater than or equal 1.5/i }).click();
  const restoredEditor = page.getByRole('dialog', { name: 'Relative volume filter' });
  await expect(restoredEditor.getByRole('combobox', { name: 'Timeframe' })).toHaveValue('60');
  await expect(restoredEditor.getByRole('combobox', { name: 'Condition' })).toHaveValue('gte');
  await expect(restoredEditor.getByRole('textbox', { name: 'Value' })).toHaveValue('1.5');
});

test('keeps the filter catalog stable, removable, and inside every viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1918, height: 939 });
  await installMocks(page);
  await page.goto('/scanner');

  const dialogOpeners = page.locator('button[aria-controls="scanner-filter-dialog"]');
  const addFilter = page.getByRole('button', { name: 'Add filter' });
  const addBefore = await addFilter.boundingBox();
  // Add filter and Strategies, the two first-lane controls that open the filter panel.
  await expect(dialogOpeners).toHaveCount(2);
  await expect(page.getByLabel('Applied filters')).toHaveCount(0);

  await addFilter.click();
  const catalogSearch = page.getByRole('searchbox', { name: 'Search available filters' });
  await expect(catalogSearch).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(addFilter).toBeFocused();

  const longMarket = 'NASDAQ primary market with an intentionally long applied condition summary';
  await addScannerFilter(page, 'Market');
  await page.getByRole('dialog', { name: 'Market filter' }).getByRole('textbox').fill(longMarket);
  await page.getByRole('button', { name: 'Apply' }).click();

  const marketFilter = page.getByRole('button', { name: `Market is ${longMarket}` });
  await expect(marketFilter).toBeVisible();
  await expect(dialogOpeners).toHaveCount(3);
  const addAfter = await addFilter.boundingBox();
  expect(Math.round(addAfter!.x)).toBe(Math.round(addBefore!.x));
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);

  await addFilter.click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  for (const viewport of [
    { width: 1918, height: 939 },
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
    { width: 1024, height: 768 },
    { width: 1024, height: 320 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(catalog).toBeVisible();
    await expect
      .poll(async () => {
        const box = await catalog.boundingBox();
        const inset = viewport.width <= 720 ? 12 : 20;
        return Boolean(
          box &&
            box.x >= inset - 1 &&
            box.x + box.width <= viewport.width - inset + 1 &&
            box.y >= inset - 1 &&
            box.y + box.height <= viewport.height - inset + 1,
        );
      })
      .toBe(true);
    expect(
      await page.evaluate(() => ({
        fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        scrollX: window.scrollX,
      })),
    ).toEqual({ fits: true, scrollX: 0 });
  }

  await page.keyboard.press('Escape');
  await expect(catalog).toHaveCount(0);
  await expect(addFilter).toBeFocused();

  await page.setViewportSize({ width: 1918, height: 939 });
  await marketFilter.click();
  const editor = page.getByRole('dialog', { name: 'Market filter' });
  await expect(editor).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(marketFilter).toBeFocused();

  const removeMarket = page.getByRole('button', { name: 'Remove Market filter' });
  await removeMarket.focus();
  await removeMarket.press('Enter');
  await expect(page.getByLabel('Applied filters')).toHaveCount(0);
  await expect(dialogOpeners).toHaveCount(2);
  await expect(addFilter).toBeFocused();

  await addScannerFilter(page, 'Market');
  await page.getByRole('dialog', { name: 'Market filter' }).getByRole('textbox').fill('NASDAQ');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('button', { name: 'Market is NASDAQ' })).toBeVisible();
});

/**
 * Scrolls the results table sideways and reads the frozen Symbol column. A header cell counts as
 * covered when a point in the part of it right of the frozen body cell does not hit it: that is
 * what a Symbol header wider than its column does to Price and Chg %. elementFromPoint, because
 * toBeVisible passes on a cell another cell is painted over.
 */
const readFrozenSymbolColumn = (page: Page, scrollLeft: number | 'end') =>
  page.evaluate(async (target) => {
    // The header is its own table above the rows' viewport (design/DESIGN.md § Scanner pinned
    // header) and follows the rows sideways.
    const [headTable, bodyTable] = Array.from(
      document.querySelectorAll<HTMLTableElement>('section[aria-label="Scanner results"] table'),
    );
    const tableViewport = bodyTable.parentElement as HTMLElement;
    tableViewport.scrollLeft =
      target === 'end' ? tableViewport.scrollWidth - tableViewport.clientWidth : target;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const viewportBox = tableViewport.getBoundingClientRect();
    const headerCells = Array.from(headTable.querySelectorAll<HTMLElement>('thead th'));
    const symbolCell = bodyTable.querySelector<HTMLElement>('tbody tr td') as HTMLElement;
    const symbolCellBox = symbolCell.getBoundingClientRect();
    const coveredHeaders = headerCells.slice(1).flatMap((headerCell) => {
      const box = headerCell.getBoundingClientRect();
      const left = Math.max(box.left, symbolCellBox.right);
      const right = Math.min(box.right, viewportBox.right);
      if (right - left < 1) return [];
      const hit = document.elementFromPoint((left + right) / 2, box.top + box.height / 2);
      return hit?.closest('th') === headerCell ? [] : [headerCell.textContent ?? ''];
    });
    return {
      headerWidth: headerCells[0].offsetWidth,
      symbolCellWidth: symbolCell.offsetWidth,
      headerOffset: headerCells[0].getBoundingClientRect().left - viewportBox.left,
      symbolCellOffset: symbolCellBox.left - viewportBox.left,
      coveredHeaders,
    };
  }, scrollLeft);

test('keeps the frozen Symbol column and its header one width on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();

  for (const scrollLeft of ['end', 0] as const) {
    expect(await readFrozenSymbolColumn(page, scrollLeft)).toEqual({
      headerWidth: 330,
      symbolCellWidth: 330,
      headerOffset: 0,
      symbolCellOffset: 0,
      coveredHeaders: [],
    });
  }
});

test('keeps scanner controls and results usable on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMocks(page);
  await page.goto('/scanner');

  await expect(page.getByRole('heading', { name: 'All markets' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stocks' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export scanner results as CSV' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export scanner results as PDF' })).toBeVisible();

  const layout = await page.evaluate(() => {
    const table = document.querySelector('table');
    const tableViewport = table?.parentElement;
    const filterRow = document.querySelector('input[type="search"]')?.parentElement?.parentElement;
    return {
      pageFitsViewport: document.documentElement.scrollWidth <= window.innerWidth,
      tableScrolls: Boolean(tableViewport && tableViewport.scrollWidth > tableViewport.clientWidth),
      filtersFit: Boolean(filterRow && filterRow.scrollWidth <= filterRow.clientWidth),
    };
  });

  expect(layout).toEqual({ pageFitsViewport: true, tableScrolls: true, filtersFit: true });
  // TradingView's phone screener freezes a 194px Symbol column. Scrolled sideways, the column
  // stays at the left edge and every header that scrolls past it stays readable.
  for (const scrollLeft of [200, 'end', 0] as const) {
    expect(await readFrozenSymbolColumn(page, scrollLeft)).toEqual({
      headerWidth: 194,
      symbolCellWidth: 194,
      headerOffset: 0,
      symbolCellOffset: 0,
      coveredHeaders: [],
    });
  }
  await page.getByRole('button', { name: 'Add filter' }).click();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
  await page.getByRole('button', { name: 'Close filters' }).click();
  await addScannerFilter(page, 'Relative volume');
  const relativeVolumeEditor = page.getByRole('dialog', { name: 'Relative volume filter' });
  await expect(relativeVolumeEditor.getByRole('combobox', { name: 'Timeframe' })).toBeVisible();
  await expect(relativeVolumeEditor.getByRole('combobox', { name: 'Length' })).toHaveCount(0);
  const editorBox = await relativeVolumeEditor.boundingBox();
  expect(editorBox?.width).toBeLessThanOrEqual(390);
  await relativeVolumeEditor.getByRole('button', { name: 'Close filters' }).click();

  await addScannerFilter(page, 'Price');
  const priceEditor = page.getByRole('dialog', { name: 'Price filter' });
  await expect(priceEditor.getByText('Above 100', { exact: true })).toBeVisible();
  await expect(
    priceEditor.getByRole('button', { name: 'Manual setup', exact: true }),
  ).toBeVisible();
  const priceEditorBox = await priceEditor.boundingBox();
  expect(priceEditorBox?.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('uses the light theme and supports filter discovery, editing, and removal', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await expect(page.locator('main')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  const initialFilterOpeners = page.locator('button[aria-controls="scanner-filter-dialog"]');
  await expect(initialFilterOpeners).toHaveCount(2);
  await expect(initialFilterOpeners.nth(0)).toHaveAccessibleName('Add filter');
  await expect(initialFilterOpeners.nth(1)).toHaveAccessibleName('Strategies');
  await expect(page.getByLabel('Applied filters')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Valuation', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: 'Enterprise value' })).toBeVisible();
  await page.getByRole('tab', { name: 'Custom', exact: true }).click();
  const density = await page.evaluate(() => ({
    headerHeight: document.querySelector('thead tr')?.getBoundingClientRect().height,
    rowHeight: document.querySelector('tbody tr')?.getBoundingClientRect().height,
  }));
  expect(density.headerHeight).toBeLessThanOrEqual(49);
  expect(density.rowHeight).toBeLessThanOrEqual(42);
  await page.getByRole('button', { name: 'Add filter' }).click();
  const filterCatalog = page.getByRole('dialog', { name: 'Filters' });
  await expect(filterCatalog.getByRole('button', { name: 'P/E ratio (TTM)' })).toBeVisible();
  await expect(filterCatalog.getByRole('button', { name: 'Relative volume' })).toBeVisible();
  await expect(filterCatalog.getByRole('heading', { name: /Technicals · Stocks/ })).toBeVisible();
  await expect(filterCatalog.getByRole('heading', { name: /Valuation · Stocks/ })).toBeVisible();
  await expect(filterCatalog.getByRole('heading', { name: /Growth · Stocks/ })).toBeVisible();
  await expect(filterCatalog.getByRole('heading', { name: /Dividends · Stocks/ })).toBeVisible();
  await filterCatalog.getByRole('searchbox', { name: 'Search available filters' }).fill('market');
  await expect(filterCatalog.getByRole('button', { name: 'Market', exact: true })).toBeVisible();
  await expect(filterCatalog.getByRole('button', { name: 'Price', exact: true })).toHaveCount(0);
  await filterCatalog.getByRole('button', { name: 'Market', exact: true }).click();
  await page.getByRole('textbox', { name: 'Value' }).fill('NASDAQ');
  await page.getByRole('button', { name: 'Apply' }).click();

  await expect(page.getByText('Market is NASDAQ')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await page.getByRole('button', { name: 'Remove Market filter' }).click();
  await expect(page.getByText('Market is NASDAQ')).toHaveCount(0);

  await page.getByRole('button', { name: 'Add filter' }).click();
  const valuationCatalog = page.getByRole('dialog', { name: 'Filters' });
  await valuationCatalog.getByRole('searchbox', { name: 'Search available filters' }).fill('P/E');
  await valuationCatalog.getByRole('button', { name: 'P/E ratio (TTM)' }).click();
  await page.getByRole('button', { name: 'Manual setup' }).click();
  await page.getByRole('combobox', { name: 'Condition' }).selectOption('lt');
  await page.getByRole('textbox', { name: 'Value' }).fill('40');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('P/E less than 40')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);
});

test('opens in the chart theme and follows a theme saved in another tab', async ({ page }) => {
  const presentationKey = 'procharting.chartPresentation:v1';
  const presentation = (theme: 'dark' | 'light') =>
    JSON.stringify({ theme, panes: [{ symbol: 'BTCUSDT', timeframe: '1d' }] });
  await installMocks(page);
  await page.addInitScript(
    ([key, value]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    },
    [presentationKey, presentation('dark')] as const,
  );
  await page.goto('/scanner');

  const shell = page.locator('main');
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(shell).toHaveAttribute('data-theme', 'dark');
  await expect(shell).toHaveCSS('background-color', 'rgb(31, 22, 51)');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCSS(
    'background-color',
    'rgb(194, 239, 78)',
  );

  // The chart root's canvas layout is undone: the document scrolls under a sticky topbar.
  await page.mouse.wheel(0, 400);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect((await page.locator('header').first().boundingBox())?.y).toBe(0);

  const chartTab = await page.context().newPage();
  await chartTab.goto('/favicon.ico');
  await chartTab.evaluate(([key, value]) => window.localStorage.setItem(key, value), [
    presentationKey,
    presentation('light'),
  ] as const);
  await expect(shell).toHaveAttribute('data-theme', 'light');
  await expect(shell).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await chartTab.close();
});

/**
 * A knowingly partial result must never be presented as the whole answer. The engine truncates the
 * conditions it rebuilds per scan when they are expensive, and before this the footer went on saying
 * "All results loaded" underneath a banner saying the opposite -- the footer being the line users
 * actually read.
 */
const fulfillPartialScanner = async (
  route: Route,
  localSeries: { candidates: number; evaluated: number; complete: boolean },
  warnings: string[] = [],
) => {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      rows: [
        {
          id: 'stocks:AAPL',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          assetGroup: 'stocks',
          venue: 'NASDAQ',
          price: 100,
          changePercent: 1,
          volume: 1000,
          quoteVolume: 100000,
        },
      ],
      total: 1,
      offset: 0,
      limit: 100,
      updatedAt: Date.now(),
      warnings,
      localSeries,
    }),
  });
};

test('reports a partial search instead of claiming every result is loaded', async ({ page }) => {
  await installMocks(page);
  await page.route('**/api/scanner?**', (route) =>
    fulfillPartialScanner(route, { candidates: 4812, evaluated: 600, complete: false }, [
      'These conditions were evaluated on the 600 most-traded of 4,812 candidates. Narrow the other filters to cover the rest.',
      'Fundamental data is 3 minutes old.',
    ]),
  );

  await page.goto('/scanner');
  await expect(page.locator('tbody tr[role="link"]')).toHaveCount(1);

  // The shortfall is stated with both numbers, so "600" means something.
  const partial = page.getByText(/most-traded of 4,812 candidates/);
  await expect(partial).toBeVisible();
  await expect(page.getByText('Partial search', { exact: true })).toBeVisible();
  await expect(page.getByText(/Narrow the other filters to cover the rest/)).toBeVisible();

  // The footer must not contradict it.
  await expect(page.getByText('All results loaded')).toHaveCount(0);
  await expect(page.getByText('From a partial search')).toBeVisible();

  // Data age is a different kind of statement and no longer shares the warning's bar.
  await expect(page.getByText('Fundamental data is 3 minutes old.')).toBeVisible();
});

test('keeps the complete footer when the search covered the whole universe', async ({ page }) => {
  await installMocks(page);
  await page.route('**/api/scanner?**', (route) =>
    fulfillPartialScanner(route, { candidates: 4812, evaluated: 4812, complete: true }),
  );

  await page.goto('/scanner');
  await expect(page.locator('tbody tr[role="link"]')).toHaveCount(1);
  await expect(page.getByText('All results loaded')).toBeVisible();
  await expect(page.getByText('Partial search', { exact: true })).toHaveCount(0);
});

const supportCalculationCases = [
  {
    name: 'Auto Trend Lines support',
    field: 'trendlineSupportDistance',
    warning:
      'Auto trend lines are being calculated for 4 of 4 candidates. Results are incomplete until the snapshot refresh finishes.',
  },
  {
    name: 'S/R Vol support',
    field: 'srVolumeSupportDistance',
    warning:
      'S/R Vol zones are being calculated for these settings on 4 of 4 candidates. Results are incomplete until the snapshot refresh finishes.',
  },
] as const;

for (const support of supportCalculationCases) {
  test(`distinguishes ${support.name} missing calculations from completed empty results and service failure`, async ({
    page,
  }, testInfo) => {
    await installMocks(page);
    await page.route('**/rest/v1/scanner_presets**', (route) => route.fulfill({ json: [] }));
    let state: 'incomplete' | 'complete' | 'unavailable' = 'incomplete';
    const diagnostics = {
      runtimeExceptions: [] as string[],
      consoleErrors: [] as string[],
      networkFailures: [] as string[],
      scannerResponses: [] as Array<{ status: number; filters: ScannerFieldFilter[] }>,
    };
    const devtools = await page.context().newCDPSession(page);
    devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      diagnostics.runtimeExceptions.push(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      );
    });
    devtools.on('Runtime.consoleAPICalled', (event) => {
      if (event.type === 'error') {
        diagnostics.consoleErrors.push(
          event.args.map((argument) => argument.value ?? argument.description ?? '').join(' '),
        );
      }
    });
    devtools.on('Network.loadingFailed', (event) => {
      if (!event.canceled) diagnostics.networkFailures.push(event.errorText);
    });
    devtools.on('Network.responseReceived', ({ response }) => {
      const url = new URL(response.url);
      if (url.pathname === '/api/scanner') {
        diagnostics.scannerResponses.push({
          status: response.status,
          filters: JSON.parse(url.searchParams.get('filters') ?? '[]') as ScannerFieldFilter[],
        });
      }
    });
    await devtools.send('Runtime.enable');
    await devtools.send('Network.enable');
    await page.route('**/api/scanner?**', async (route) => {
      const url = new URL(route.request().url());
      const filters = JSON.parse(url.searchParams.get('filters') ?? '[]') as ScannerFieldFilter[];
      const hasSupportFilter = filters.some((filter) => filter.field === support.field);
      if (hasSupportFilter && state === 'unavailable') {
        await route.fulfill({
          status: 503,
          json: { error: { code: 'UNAVAILABLE', message: 'Support calculations are unavailable.' } },
        });
        return;
      }
      const complete = !hasSupportFilter || state === 'complete';
      await route.fulfill({
        json: {
          rows: [],
          total: 0,
          offset: 0,
          limit: 100,
          updatedAt: Date.now(),
          warnings: complete ? [] : [support.warning],
          localSeries: { candidates: 4, evaluated: complete ? 4 : 0, complete },
        },
      });
    });
    try {
      await page.goto('/scanner');
      await expect(page.getByText('No assets match', { exact: true })).toBeVisible();
      if (support.field === 'trendlineSupportDistance') {
        await addTrendlineFilter(page, 'support');
        await page
          .getByRole('dialog', { name: TRENDLINE_DIALOG })
          .getByRole('button', { name: /Near line within 1%/ })
          .click();
      } else {
        await addScannerFilter(page, 'Distance to support (S/R Vol) %');
        await page
          .getByRole('dialog', { name: 'Distance to support (S/R Vol) % filter' })
          .getByRole('button', { name: /^Near the zone within 1%/ })
          .click();
      }
      await expect(page.getByRole('status').getByText(support.warning, { exact: true })).toBeVisible();
      await expect(page.getByText('No assets match', { exact: true })).toBeVisible();
      await expect(page.getByText('Scanner unavailable', { exact: true })).toHaveCount(0);
      await expect(page.getByText('All results loaded', { exact: true })).toHaveCount(0);

      state = 'complete';
      await page.getByRole('button', { name: 'Refresh scanner', exact: true }).click();
      await expect(page.getByText('No assets match', { exact: true })).toBeVisible();
      await expect(page.getByText(support.warning, { exact: true })).toHaveCount(0);
      await expect(page.getByText('Incomplete results', { exact: true })).toHaveCount(0);
      await expect(page.getByText('Scanner unavailable', { exact: true })).toHaveCount(0);

      state = 'unavailable';
      await page.getByRole('button', { name: 'Refresh scanner', exact: true }).click();
      await expect(page.getByText('Scanner unavailable', { exact: true })).toBeVisible();
      await expect(
        page.getByText('Support calculations are unavailable.', { exact: true }),
      ).toBeVisible();
      await expect(page.getByText('No assets match', { exact: true })).toHaveCount(0);
      await expect(page.locator('tbody tr[role="link"]')).toHaveCount(0);
      const supportResponses = diagnostics.scannerResponses.filter(({ filters }) =>
        filters.some((filter) => filter.field === support.field),
      );
      expect(supportResponses.map(({ status }) => status)).toEqual([200, 200, 503]);
      expect(diagnostics.runtimeExceptions).toEqual([]);
      expect(diagnostics.consoleErrors).toEqual([]);
      expect(diagnostics.networkFailures).toEqual([]);
    } finally {
      await testInfo.attach(`${support.field}-devtools`, {
        body: JSON.stringify(diagnostics, null, 2),
        contentType: 'application/json',
      });
      await devtools.detach().catch((error: unknown) => {
        if (!page.isClosed()) throw error;
      });
    }
  });
}

type SubmittedScannerFilter = Record<string, string>;

const collectSubmittedFilters = (page: Page) => {
  const submitted: SubmittedScannerFilter[][] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/scanner') {
      submitted.push(JSON.parse(url.searchParams.get('filters') ?? '[]'));
    }
  });
  return submitted;
};

const openExtremeCustom = async (page: Page, event: 'New high' | 'New low') => {
  await addScannerFilter(page, event);
  const editor = page.locator('#scanner-filter-dialog');
  await editor.getByRole('button', { name: 'Custom…', exact: true }).click();
  return editor;
};

test('offers only New high and New low with TradingView periods and Custom', async ({ page }) => {
  await installMocks(page);
  const submitted = collectSubmittedFilters(page);
  await page.goto('/scanner');
  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  await expect(
    catalog.getByRole('button', { name: /^% (of|below|above).* (high|low)$/ }),
  ).toHaveCount(0);
  await catalog.getByRole('searchbox', { name: 'Search available filters' }).fill('52');
  await expect(catalog.getByRole('button', { name: 'New high', exact: true })).toBeVisible();
  await expect(catalog.getByRole('button', { name: 'New low', exact: true })).toBeVisible();
  await catalog.getByRole('button', { name: 'New high', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'New high filter' });
  await expect(editor.getByRole('button', { name: 'Apply' })).toHaveCount(0);
  await expect(editor.locator('button[aria-pressed]')).toHaveText([
    '52 weeks',
    '1 month',
    '3 months',
    '6 months',
    'All Time',
  ]);
  await expect(editor.getByRole('button', { name: 'Custom…', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'All Time', exact: true }).click();
  await expect
    .poll(() => submitted.at(-1))
    .toEqual([{ field: 'newHigh', operator: 'is', value: 'All' }]);
  const chip = page.getByRole('button', { name: 'New high All Time', exact: true });
  await chip.click();
  await expect(editor.getByRole('button', { name: 'All Time', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Remove New high filter', exact: true }).click();

  await addScannerFilter(page, 'New low');
  await page
    .getByRole('dialog', { name: 'New low filter' })
    .getByRole('button', { name: '1 month', exact: true })
    .click();
  await expect
    .poll(() => submitted.at(-1))
    .toEqual([{ field: 'newLow', operator: 'is', value: '1M' }]);
});

for (const body of ['null', '{}']) {
  test(`recovers custom filters from a malformed successful scanner response ${body}`, async ({
    page,
  }) => {
    await installMocks(page);
    const malformedScanner = (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body,
      });
    await page.route('**/api/scanner?**', malformedScanner);
    const runtimeErrors: string[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    await page.goto('/scanner');
    await expect(page.getByText('Scanner unavailable', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add filter' })).toBeVisible();
    await expect(
      page.getByText('Something went wrong loading this view.', { exact: true }),
    ).toHaveCount(0);
    await page.unroute('**/api/scanner?**', malformedScanner);
    const editor = await openExtremeCustom(page, 'New high');
    await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('80');
    await editor.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
    await expect(page.getByText('Scanner unavailable', { exact: true })).toHaveCount(0);
    expect(runtimeErrors).toEqual([]);
  });
}

test('keeps the scanner usable when applying a custom filter aborts an older response body', async ({
  page,
}) => {
  await installMocks(page);
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    let holdNextScannerBody = true;
    window.fetch = async (input, init) => {
      const response = await originalFetch(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (holdNextScannerBody && new URL(url, window.location.href).pathname === '/api/scanner') {
        holdNextScannerBody = false;
        response.json = () =>
          new Promise((_resolve, reject) => {
            const signal = init?.signal;
            const abort = () =>
              reject(new DOMException('The response body was aborted.', 'AbortError'));
            document.documentElement.dataset.scannerReadHeld = 'true';
            if (signal?.aborted) abort();
            else signal?.addEventListener('abort', abort, { once: true });
          });
      }
      return response;
    };
  });
  const runtimeErrors: string[] = [];
  page.on('pageerror', (error) => runtimeErrors.push(error.message));
  await page.goto('/scanner');
  await expect(page.locator('html')).toHaveAttribute('data-scanner-read-held', 'true');
  const editor = await openExtremeCustom(page, 'New high');
  await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('80');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open NVDA chart' })).toHaveCount(0);
  await expect(page.getByText('Scanner unavailable', { exact: true })).toHaveCount(0);
  expect(runtimeErrors).toEqual([]);
});

for (const example of [
  {
    event: 'New high',
    field: 'newHigh',
    direction: 'percentOffHigh',
    count: '52',
    operator: 'gte',
    value: '80',
    valueTo: undefined,
    side: 'below',
  },
  {
    event: 'New low',
    field: 'newLow',
    direction: 'percentAboveLow',
    count: '50',
    operator: 'between',
    value: '30',
    valueTo: '35',
    side: 'above',
  },
] as const) {
  test(`customizes ${example.event} to the requested percentage screen and replaces its preset`, async ({
    page,
  }) => {
    await installMocks(page);
    const submitted = collectSubmittedFilters(page);
    await page.goto('/scanner');
    await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open NVDA chart' })).toBeVisible();
    await addScannerFilter(page, example.event);
    const editor = page.locator('#scanner-filter-dialog');
    await editor.getByRole('button', { name: '52 weeks', exact: true }).click();
    await expect
      .poll(() => submitted.at(-1))
      .toEqual([{ field: example.field, operator: 'is', value: '52W' }]);
    await page.getByRole('button', { name: `${example.event} 52 weeks`, exact: true }).click();
    await editor.getByRole('button', { name: 'Custom…', exact: true }).click();
    await expect(editor.getByRole('textbox', { name: 'Period', exact: true })).toHaveValue('52');
    await expect(editor.getByRole('combobox', { name: 'Period unit' })).toHaveValue('W');
    await expect(editor.getByRole('combobox', { name: 'Measure' })).toHaveCount(0);
    await expect(editor.getByRole('combobox', { name: 'Direction' })).toHaveValue(
      example.direction,
    );
    await editor.getByRole('textbox', { name: 'Period', exact: true }).fill(example.count);
    await editor.getByRole('combobox', { name: 'Condition' }).selectOption(example.operator);
    if (example.valueTo) {
      await editor.getByRole('textbox', { name: 'From', exact: true }).fill(example.value);
      await editor.getByRole('textbox', { name: 'To', exact: true }).fill(example.valueTo);
    } else {
      await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill(example.value);
    }
    await editor.getByRole('button', { name: 'Apply', exact: true }).click();
    const expected = {
      field: example.direction,
      operator: example.operator,
      value: example.value,
      ...(example.valueTo ? { valueTo: example.valueTo } : {}),
      length: `${example.count}W`,
    };
    await expect.poll(() => submitted.at(-1)).toEqual([expected]);
    await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open NVDA chart' })).toHaveCount(0);
    const chip = page.getByLabel('Applied filters').getByRole('button', {
      name: new RegExp(
        `^${example.event}.*${example.count} weeks.*${example.value}.*% ${example.side}$`,
      ),
    });
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(editor.getByRole('textbox', { name: 'Period', exact: true })).toHaveValue(
      example.count,
    );
    await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveValue(example.operator);
    await expect(
      editor.getByRole('textbox', { name: example.valueTo ? 'From' : 'Percentage', exact: true }),
    ).toHaveValue(example.value);
    if (example.valueTo) {
      await expect(editor.getByRole('textbox', { name: 'To', exact: true })).toHaveValue(
        example.valueTo,
      );
    }
    // Editing a draft and dismissing it must not silently alter the saved screen.
    await editor.getByRole('textbox', { name: 'Period', exact: true }).fill('10');
    await page.keyboard.press('Escape');
    await chip.click();
    await expect(editor.getByRole('textbox', { name: 'Period', exact: true })).toHaveValue(
      example.count,
    );
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: `Remove ${example.event} filter`, exact: true }).click();
    await expect(page.getByLabel('Applied filters')).toHaveCount(0);
    await expect.poll(() => submitted.at(-1)).toEqual([]);
    await expect(page.getByRole('link', { name: 'Open NVDA chart' })).toBeVisible();
  });
}

test('combines separate periods of New high and removes only the chosen condition', async ({
  page,
}) => {
  await installMocks(page);
  const submitted = collectSubmittedFilters(page);
  await page.goto('/scanner');
  const editor = await openExtremeCustom(page, 'New high');
  await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('80');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
  await openExtremeCustom(page, 'New high');
  await editor.getByRole('textbox', { name: 'Period', exact: true }).fill('50');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('lte');
  await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('3');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect
    .poll(() => submitted.at(-1))
    .toEqual([
      { field: 'percentOffHigh', operator: 'gte', value: '80', length: '52W' },
      { field: 'percentOffHigh', operator: 'lte', value: '3', length: '50W' },
    ]);
  await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^New high ·/ })).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove New high filter', exact: true }).nth(1).click();
  await expect
    .poll(() => submitted.at(-1))
    .toEqual([{ field: 'percentOffHigh', operator: 'gte', value: '80', length: '52W' }]);
  await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
});

for (const direction of [
  { event: 'New high', field: 'percentOffHigh', label: 'Below high' },
  { event: 'New low', field: 'percentAboveLow', label: 'Above low' },
] as const) {
  for (const condition of [
    { operator: 'lt', label: 'Less than' },
    { operator: 'lte', label: 'At most' },
    { operator: 'eq', label: 'Equal to' },
    { operator: 'gte', label: 'At least' },
    { operator: 'gt', label: 'Greater than' },
    { operator: 'between', label: 'Between' },
  ] as const) {
    test(`submits ${condition.label.toLowerCase()} percentages ${direction.label.toLowerCase()}`, async ({
      page,
    }) => {
      await installMocks(page);
      const submitted = collectSubmittedFilters(page);
      await page.goto('/scanner');
      const editor = await openExtremeCustom(page, direction.event);
      await editor
        .getByRole('combobox', { name: 'Direction' })
        .selectOption({ label: direction.label });
      await editor
        .getByRole('combobox', { name: 'Condition' })
        .selectOption({ label: condition.label });
      await editor.getByRole('textbox', { name: 'Period', exact: true }).fill('50');
      if (condition.operator === 'between') {
        await editor.getByRole('textbox', { name: 'From', exact: true }).fill('30');
        await editor.getByRole('textbox', { name: 'To', exact: true }).fill('35');
      } else {
        await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('30');
      }
      await editor.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect
        .poll(() => submitted.at(-1))
        .toEqual([
          {
            field: direction.field,
            operator: condition.operator,
            value: '30',
            ...(condition.operator === 'between' ? { valueTo: '35' } : {}),
            length: '50W',
          },
        ]);
    });
  }
}

for (const reference of [
  { event: 'New high', label: 'Across high', field: 'percentOfHigh' },
  { event: 'New low', label: 'Across low', field: 'percentOfLow' },
] as const) {
  test(`screens a percentage range ${reference.label.toLowerCase()}`, async ({ page }) => {
    await installMocks(page);
    const submitted = collectSubmittedFilters(page);
    await page.goto('/scanner');
    const editor = await openExtremeCustom(page, reference.event);
    const direction = editor.getByRole('combobox', { name: 'Direction' });
    await expect(direction.getByRole('option', { name: reference.label })).toHaveCount(0);
    await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
    await direction.selectOption({ label: reference.label });
    // Across a reference, 10% below to 5% above is ordered despite 10 being larger than 5.
    await editor.getByRole('textbox', { name: 'From', exact: true }).fill('10');
    await editor.getByRole('textbox', { name: 'To', exact: true }).fill('5');
    await editor.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect
      .poll(() => submitted.at(-1))
      .toEqual([
        {
          field: reference.field,
          operator: 'between',
          value: '90',
          valueTo: '105',
          length: '52W',
        },
      ]);
    await page
      .getByLabel('Applied filters')
      .getByRole('button', { name: new RegExp(`^${reference.event}`) })
      .click();
    await expect(direction).toHaveValue(reference.field);
    await expect(editor.getByRole('textbox', { name: 'From', exact: true })).toHaveValue('10');
    await expect(editor.getByRole('textbox', { name: 'To', exact: true })).toHaveValue('5');
  });
}

test('validates percentage bounds and ranges while allowing large rises', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  const editor = await openExtremeCustom(page, 'New high');
  const apply = editor.getByRole('button', { name: 'Apply', exact: true });
  const percentage = editor.getByRole('textbox', { name: 'Percentage', exact: true });
  for (const invalid of ['', 'invalid', '-1', '101']) {
    await percentage.fill(invalid);
    await expect(apply).toBeDisabled();
  }
  for (const valid of ['0', '3.125', '100']) {
    await percentage.fill(valid);
    await expect(apply).toBeEnabled();
  }
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  const from = editor.getByRole('textbox', { name: 'From', exact: true });
  const to = editor.getByRole('textbox', { name: 'To', exact: true });
  await from.fill('35');
  await to.fill('30');
  await expect(apply).toBeDisabled();
  await to.fill('');
  await expect(apply).toBeDisabled();
  await to.fill('35');
  await expect(apply).toBeEnabled();
  await to.fill('500');
  await expect(apply).toBeDisabled();
  await to.fill('100');
  await expect(apply).toBeEnabled();
  // Leaving a range clears its upper bound from the outgoing condition.
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('gte');
  await expect(editor.getByRole('textbox', { name: 'To', exact: true })).toHaveCount(0);
  await expect(percentage).toHaveValue('35');
  await editor.getByRole('button', { name: 'Close filters' }).click();
  const lowEditor = await openExtremeCustom(page, 'New low');
  await lowEditor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('250');
  await expect(lowEditor.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
  await lowEditor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await lowEditor.getByRole('textbox', { name: 'From', exact: true }).fill('250');
  await lowEditor.getByRole('textbox', { name: 'To', exact: true }).fill('500');
  await expect(lowEditor.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
});

test('supports all custom period units and validates their limits', async ({ page }) => {
  await installMocks(page);
  const submitted = collectSubmittedFilters(page);
  await page.goto('/scanner');
  for (const unit of [
    { label: 'Days', value: 'D', count: '3650' },
    { label: 'Weeks', value: 'W', count: '520' },
    { label: 'Months', value: 'M', count: '120' },
    { label: 'Years', value: 'Y', count: '10' },
  ]) {
    const editor = await openExtremeCustom(page, 'New high');
    await editor.getByRole('combobox', { name: 'Period unit' }).selectOption({ label: unit.label });
    await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('80');
    const period = editor.getByRole('textbox', { name: 'Period', exact: true });
    const apply = editor.getByRole('button', { name: 'Apply', exact: true });
    for (const invalid of ['', '0', '-1', '1.5', 'invalid', String(Number(unit.count) + 1)]) {
      await period.fill(invalid);
      await expect(apply).toBeDisabled();
    }
    await period.fill(unit.count);
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect.poll(() => submitted.at(-1)?.[0]?.length).toBe(`${unit.count}${unit.value}`);
    await page.getByRole('button', { name: 'Reset options' }).click();
  }
  const editor = await openExtremeCustom(page, 'New low');
  await editor.getByRole('combobox', { name: 'Period unit' }).selectOption({ label: 'All time' });
  await expect(editor.getByRole('textbox', { name: 'Period', exact: true })).toHaveCount(0);
  await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('3');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => submitted.at(-1)?.[0]?.length).toBe('All');
  await page
    .getByLabel('Applied filters')
    .getByRole('button', { name: /^New low/ })
    .click();
  await expect(editor.getByRole('combobox', { name: 'Period unit' })).toHaveValue('All');
  await expect(editor.getByRole('textbox', { name: 'Percentage', exact: true })).toHaveValue('3');
});

for (const chip of [
  // 50 weeks is a custom window (the presets are 52W, 1M, 3M, 6M and All); the mocked rows carry
  // it, and Apple's 210 close sits 4.5% below its 220 high.
  { label: 'a custom 50-week window', period: '50', percentage: '2' },
  // The editor opens on the 52-week preset; Apple's close sits 80% below its 1,050 high there. A
  // row the snapshot left without a preset's levels is checked against the lake per scan, which
  // can answer 202 as well.
  { label: 'a 52-week preset', period: null, percentage: '80' },
]) {
  test(`exports with ${chip.label} prewarm with GET polls and submit only one export POST`, async ({
    page,
  }) => {
    await installMocks(page);
    let prewarming = false;
    let polls = 0;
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
      sequence.push('POST');
      await fulfillScannerExport(route);
    });
    await page.goto('/scanner');
    const editor = await openExtremeCustom(page, 'New high');
    if (chip.period) {
      await editor.getByRole('textbox', { name: 'Period', exact: true }).fill(chip.period);
      await editor.getByRole('combobox', { name: 'Period unit' }).selectOption({ label: 'Weeks' });
    }
    await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill(chip.percentage);
    await editor.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
    prewarming = true;
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export scanner results as CSV', exact: true }).click();
    const download = await downloadPromise;
    expect(sequence).toEqual(['GET 1', 'GET 2', 'GET 3', 'POST']);
    await download.delete();
  });
}

test('screens a Price range consolidation and shows its band as a sortable column', async ({
  page,
}) => {
  await installMocks(page);
  const submitted = collectSubmittedFilters(page);
  await page.goto('/scanner');
  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  await catalog.getByRole('searchbox', { name: 'Search available filters' }).fill('consolidation');
  await catalog.getByRole('button', { name: 'Price range', exact: true }).click();

  // No one-tap list and no Direction: the row opens the editor on a month, At most.
  const editor = page.getByRole('dialog', { name: 'Price range filter' });
  await expect(editor.getByRole('textbox', { name: 'Period', exact: true })).toHaveValue('1');
  await expect(editor.getByRole('combobox', { name: 'Period unit' })).toHaveValue('M');
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveValue('lte');
  await expect(editor.getByRole('combobox', { name: 'Direction' })).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await editor.getByRole('textbox', { name: 'Period', exact: true }).fill('50');
  await editor.getByRole('combobox', { name: 'Period unit' }).selectOption('W');
  await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('40');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();

  await expect
    .poll(() => submitted.at(-1))
    .toEqual([{ field: 'priceRangePercent', operator: 'lte', value: '40', length: '50W' }]);
  await expect(
    page.getByRole('button', { name: 'Price range · 50 weeks · ≤40%', exact: true }),
  ).toBeVisible();
  // Apple's 50-week band is 220 over 160, 37.5%; NVIDIA's is 300 over 160.
  await expect(page.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByText('NVIDIA Corporation')).toHaveCount(0);
  const rangeHeader = page.getByRole('columnheader', { name: 'Price range 50 weeks' });
  await expect(rangeHeader).toBeVisible();
  await expect(page.getByRole('cell', { name: '+37.50%' })).toBeVisible();
  const rangeSortRequest = page.waitForRequest((candidate) => {
    const requestUrl = new URL(candidate.url());
    return (
      requestUrl.pathname === '/api/scanner' &&
      requestUrl.searchParams.get('sort') === 'priceRange|50W'
    );
  });
  await rangeHeader.getByRole('button', { name: 'Price range 50 weeks' }).click();
  await rangeSortRequest;

  // The catalog row adds another window rather than reopening the first chip.
  await addScannerFilter(page, 'Price range');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('30');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('20');
  await expect(editor.getByRole('alert')).toHaveText(
    'Enter nonnegative percentages, with the lower bound first.',
  );
  await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('90');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect
    .poll(() => submitted.at(-1))
    .toEqual([
      { field: 'priceRangePercent', operator: 'lte', value: '40', length: '50W' },
      { field: 'priceRangePercent', operator: 'between', value: '30', valueTo: '90', length: '1M' },
    ]);
  await expect(page.getByRole('button', { name: /^Price range ·/ })).toHaveCount(2);

  // Reopening a chip edits that chip on its own window.
  await page
    .getByRole('button', { name: 'Price range · 50 weeks · ≤40%', exact: true })
    .click();
  await expect(editor.getByRole('textbox', { name: 'Period', exact: true })).toHaveValue('50');
  await expect(editor.getByRole('combobox', { name: 'Period unit' })).toHaveValue('W');
  await expect(editor.getByRole('textbox', { name: 'Percentage', exact: true })).toHaveValue('40');
  await editor.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect
    .poll(() => submitted.at(-1))
    .toEqual([
      { field: 'priceRangePercent', operator: 'between', value: '30', valueTo: '90', length: '1M' },
    ]);
});

test('returns from Custom to presets and resets all extreme conditions', async ({ page }) => {
  await installMocks(page);
  const submitted = collectSubmittedFilters(page);
  await page.goto('/scanner');
  const editor = await openExtremeCustom(page, 'New high');
  await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('80');
  await editor.getByRole('button', { name: 'Back to preset conditions' }).click();
  await expect(editor).toHaveAccessibleName('New high filter');
  await expect(editor.getByRole('combobox', { name: 'Direction' })).toHaveCount(0);
  await editor.getByRole('button', { name: '52 weeks', exact: true }).click();
  await expect
    .poll(() => submitted.at(-1))
    .toEqual([{ field: 'newHigh', operator: 'is', value: '52W' }]);
  await openExtremeCustom(page, 'New low');
  await editor.getByRole('textbox', { name: 'Percentage', exact: true }).fill('3');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => submitted.at(-1)?.length).toBe(2);
  await page.getByRole('button', { name: 'Reset options' }).click();
  await expect(page.getByLabel('Applied filters')).toHaveCount(0);
  await expect.poll(() => submitted.at(-1)).toEqual([]);
  await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
});

for (const legacy of [
  {
    event: 'New high',
    filter: { field: 'percentOfHigh', operator: 'gte', value: '80', length: '52W' },
    migrated: { field: 'percentOffHigh', operator: 'lte', value: '20', length: '52W' },
  },
  {
    event: 'New low',
    filter: {
      field: 'percentOfLow',
      operator: 'between',
      value: '130',
      valueTo: '135',
      length: '50W',
    },
    migrated: {
      field: 'percentAboveLow',
      operator: 'between',
      value: '30',
      valueTo: '35',
      length: '50W',
    },
  },
] as const) {
  test(`edits saved ${legacy.filter.field} ratios through ${legacy.event} without changing meaning`, async ({
    page,
  }) => {
    await installMocks(page);
    const submitted = collectSubmittedFilters(page);
    await page.addInitScript(
      ({ filters }) => {
        window.localStorage.setItem(
          'procharting.scannerPresets',
          JSON.stringify([
            {
              id: 'legacy-extreme',
              name: 'Legacy extreme',
              filters,
              createdAt: 1,
              updatedAt: 2,
            },
          ]),
        );
      },
      {
        filters: {
          ...DEFAULT_SCANNER_FILTERS,
          assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
          fieldFilters: [legacy.filter],
        },
      },
    );
    await page.goto('/scanner');
    await page
      .getByRole('combobox', { name: 'Saved scanner presets' })
      .selectOption({ label: 'Legacy extreme' });
    const chip = page
      .getByLabel('Applied filters')
      .getByRole('button', { name: new RegExp(`^${legacy.event}`) });
    await chip.click();
    const editor = page.locator('#scanner-filter-dialog');
    await expect(editor.getByRole('combobox', { name: 'Direction' })).toHaveValue(
      legacy.migrated.field,
    );
    await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveValue(
      legacy.migrated.operator,
    );
    await expect(
      editor.getByRole('textbox', {
        name: legacy.migrated.operator === 'between' ? 'From' : 'Percentage',
        exact: true,
      }),
    ).toHaveValue(legacy.migrated.value);
    if (typeof legacy.migrated.valueTo === 'string') {
      await expect(editor.getByRole('textbox', { name: 'To', exact: true })).toHaveValue(
        legacy.migrated.valueTo,
      );
    }
    await editor.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect.poll(() => submitted.at(-1)).toEqual([legacy.migrated]);
    await expect(
      page.getByLabel('Applied filters').getByRole('button', { name: /^Remove / }),
    ).toHaveCount(1);
  });
}

test('preserves an existing bound when a saved high ratio becomes a percentage distance', async ({
  page,
}) => {
  await installMocks(page);
  const submitted = collectSubmittedFilters(page);
  await page.addInitScript(
    ({ filters }) => {
      window.localStorage.setItem(
        'procharting.scannerPresets',
        JSON.stringify([
          {
            id: 'legacy-extreme-bounds',
            name: 'Legacy extreme bounds',
            filters,
            createdAt: 1,
            updatedAt: 2,
          },
        ]),
      );
    },
    {
      filters: {
        ...DEFAULT_SCANNER_FILTERS,
        assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
        fieldFilters: [
          { field: 'percentOfHigh', operator: 'gte', value: '10', length: '52W' },
          { field: 'percentOffHigh', operator: 'gte', value: '50', length: '52W' },
        ],
      },
    },
  );
  await page.goto('/scanner');
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: 'Legacy extreme bounds' });
  await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open NVDA chart' })).toHaveCount(0);
  await page.getByRole('button', { name: /^New high.*≤90% below$/ }).click();
  await page
    .locator('#scanner-filter-dialog')
    .getByRole('button', { name: 'Apply', exact: true })
    .click();
  await expect.poll(() => submitted.at(-1)?.length).toBe(2);
  await expect
    .poll(() => submitted.at(-1))
    .toEqual(
      expect.arrayContaining([
        { field: 'percentOffHigh', operator: 'lte', value: '90', length: '52W' },
        { field: 'percentOffHigh', operator: 'gte', value: '50', length: '52W' },
      ]),
    );
  await expect(page.getByRole('link', { name: 'Open AAPL chart' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open NVDA chart' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^New high ·/ })).toHaveCount(2);
});

for (const colorScheme of ['light', 'dark'] as const) {
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    test(`keeps extreme customization usable at ${viewport.width}px with ${colorScheme} system colors`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      await installMocks(page);
      const devtools = await page.context().newCDPSession(page);
      const runtimeErrors: string[] = [];
      devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
        runtimeErrors.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
      });
      devtools.on('Log.entryAdded', ({ entry }) => {
        if (entry.level === 'error' && entry.source === 'javascript')
          runtimeErrors.push(entry.text);
      });
      await devtools.send('Runtime.enable');
      await devtools.send('Log.enable');
      await page.goto('/scanner');
      await expect(page.locator('main')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      for (const event of ['New high', 'New low'] as const) {
        const editor = await openExtremeCustom(page, event);
        await expect(editor.getByRole('textbox', { name: 'Period', exact: true })).toBeVisible();
        await expect(editor.getByRole('combobox', { name: 'Period unit' })).toBeVisible();
        await expect(editor.getByRole('combobox', { name: 'Direction' })).toBeVisible();
        await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
        await editor.getByRole('textbox', { name: 'From', exact: true }).fill('30');
        await editor.getByRole('textbox', { name: 'To', exact: true }).fill('35');
        await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
        await expect
          .poll(async () => {
            const box = await editor.boundingBox();
            const inset = viewport.width <= 720 ? 12 : 20;
            return Boolean(
              box &&
                box.x >= inset - 1 &&
                box.y >= inset - 1 &&
                box.x + box.width <= viewport.width - inset + 1 &&
                box.y + box.height <= viewport.height - inset + 1,
            );
          })
          .toBe(true);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
        await page.screenshot({
          path: testInfo.outputPath(`${event.replace(' ', '-').toLowerCase()}.png`),
        });
        await editor.getByRole('button', { name: 'Close filters' }).click();
      }
      expect(runtimeErrors).toEqual([]);
      await devtools.detach();
    });
  }
}

for (const scenario of [
  {
    event: 'New high',
    field: 'percentAboveHigh',
    available: 'percentOffHigh',
    label: 'Above high',
    side: 'high',
  },
  {
    event: 'New low',
    field: 'percentBelowLow',
    available: 'percentAboveLow',
    label: 'Below low',
    side: 'low',
  },
] as const) {
  test(`disables unavailable ${scenario.label.toLowerCase()} and explains saved filters`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: scenario.side === 'high' ? 390 : 1440, height: 1000 });
    await installMocks(page);
    await page.addInitScript(
      ({ filters }) => {
        window.localStorage.setItem(
          'procharting.scannerPresets',
          JSON.stringify([
            {
              id: 'unavailable-direction',
              name: 'Unavailable direction',
              filters,
              createdAt: 1,
              updatedAt: 2,
            },
          ]),
        );
      },
      {
        filters: {
          ...DEFAULT_SCANNER_FILTERS,
          fieldFilters: [
            {
              field: scenario.field,
              operator: 'gt',
              value: '1',
              length: '1D',
            },
          ],
        },
      },
    );
    await page.goto('/scanner');
    const freshEditor = await openExtremeCustom(page, scenario.event);
    await expect(
      freshEditor.getByRole('option', { name: scenario.label, exact: true }),
    ).toHaveAttribute('disabled', '');
    await expect(
      freshEditor.getByText(
        `Price cannot be ${scenario.side === 'high' ? 'above that high' : 'below that low'}.`,
        { exact: false },
      ),
    ).toBeVisible();
    await freshEditor.getByRole('button', { name: 'Close filters' }).click();
    await page
      .getByRole('combobox', { name: 'Saved scanner presets' })
      .selectOption({ label: 'Unavailable direction' });
    await page
      .getByLabel('Applied filters')
      .getByRole('button', { name: new RegExp(`^${scenario.event}`) })
      .click();
    const editor = page.locator('#scanner-filter-dialog');
    await expect(editor.getByRole('combobox', { name: 'Direction' })).toHaveValue(scenario.field);
    await expect(editor.getByRole('alert')).toContainText(`${scenario.label} is unavailable`);
    await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    const box = await editor.boundingBox();
    expect(box).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(1000);
    await page.screenshot({ path: testInfo.outputPath('saved-unavailable-direction.png') });
    await editor.getByRole('combobox', { name: 'Direction' }).selectOption(scenario.available);
    await expect(editor.getByRole('alert')).toHaveCount(0);
    await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
    await editor.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(
      page.getByLabel('Applied filters').getByRole('button', { name: /^Remove / }),
    ).toHaveCount(1);
  });
}

test('reports missing daily history once without claiming a candidate limit', async ({ page }) => {
  await installMocks(page);
  const warning =
    'Price high/low data (1D) is unavailable for 1 of 12578 candidates. Results are incomplete.';
  await page.route('**/api/scanner?**', (route) =>
    fulfillPartialScanner(route, { candidates: 12578, evaluated: 12577, complete: false }, [
      warning,
    ]),
  );
  await page.goto('/scanner');
  await expect(page.getByText(warning, { exact: true })).toHaveCount(1);
  await expect(page.getByText('Partial search', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/most-traded|Narrow the other filters/)).toHaveCount(0);
  await expect(page.getByText('All results loaded', { exact: true })).toHaveCount(0);
});

test('keeps incomplete coverage visible when no detailed warning was supplied', async ({
  page,
}) => {
  await installMocks(page);
  await page.route('**/api/scanner?**', (route) =>
    fulfillPartialScanner(route, { candidates: 10, evaluated: 9, complete: false }),
  );
  await page.goto('/scanner');
  await expect(page.getByText('Incomplete results', { exact: true })).toBeVisible();
  await expect(page.getByText(/most-traded|Narrow the other filters/)).toHaveCount(0);
});

test('keeps history gaps separate from a different market candidate limit', async ({ page }) => {
  await installMocks(page);
  const limited =
    'These conditions were evaluated on the 10 most-traded of 20 candidates. Narrow the other filters to cover the rest.';
  const missing =
    'Price high/low data (1D) is unavailable for 1 of 100 candidates because the requested daily history is missing or incomplete. Results are incomplete.';
  await page.route('**/api/scanner?**', (route) =>
    fulfillPartialScanner(route, { candidates: 120, evaluated: 109, complete: false }, [
      limited,
      missing,
    ]),
  );
  await page.goto('/scanner');
  await expect(page.getByText(limited, { exact: true })).toHaveCount(1);
  await expect(page.getByText(missing, { exact: true })).toHaveCount(1);
  await expect(page.getByText(/109 most-traded|most-traded of 120/)).toHaveCount(0);
});
test('adjusts all Auto Trend Line inputs and restores a saved custom scan', async ({
  page,
}, testInfo) => {
  await installMocks(page);
  const runtimeErrors: string[] = [];
  page.on('pageerror', (error) => runtimeErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /same key|unique.*key/i.test(message.text()))
      runtimeErrors.push(message.text());
  });
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Runtime.enable');
  await devtools.send('Log.enable');
  devtools.on('Runtime.exceptionThrown', (event) => {
    runtimeErrors.push(event.exceptionDetails.text);
  });
  devtools.on('Log.entryAdded', ({ entry }) => {
    if (
      entry.level === 'error' &&
      !entry.url?.endsWith('/missing-asset-logo.svg') &&
      !entry.url?.includes('/rest/v1/scanner_presets')
    )
      runtimeErrors.push(entry.text);
  });
  await page.goto('/scanner');
  await addTrendlineFilter(page, 'resistance');
  const editor = page.getByRole('dialog');
  await editor.getByRole('button', { name: 'Adjust condition & trend lines' }).click();
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('near');
  await editor.getByRole('combobox', { name: 'Timeframe', exact: true }).selectOption('1W');
  await editor.getByRole('textbox', { name: 'Tolerance', exact: true }).fill('1.25');
  await editor.screenshot({ path: testInfo.outputPath('trendline-near.png') });
  if (!(await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).isVisible())) {
    await editor.locator('summary').filter({ hasText: 'Trend line settings' }).click();
  }
  for (const [name, value] of [
    ['Pivot strength', '6'],
    ['Lookback bars', '120'],
    ['Minimum touches', '4'],
    ['Lines per side', '2'],
    ['ATR tolerance', '0.5'],
    ['Minimum line length', '10'],
    ['Maximum line length', '100'],
  ]) {
    await editor.getByRole('textbox', { name, exact: true }).fill(value);
  }
  await editor.screenshot({ path: testInfo.outputPath('trendline-settings.png') });
  const scanRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === '/api/scanner' &&
      url.searchParams.get('filters')?.includes('trendlineOptions') === true
    );
  });
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  const sent = JSON.parse(new URL((await scanRequest).url()).searchParams.get('filters') ?? '[]');
  expect(sent).toEqual([
    {
      field: 'trendlineResistanceDistance',
      operator: 'near',
      value: '1.25',
      timeframe: '1W',
      trendlineOptions: {
        pivotBars: 6,
        lookbackBars: 120,
        minTouches: 4,
        maxLinesPerSide: 2,
        atrTolerance: 0.5,
        minLengthBars: 10,
        maxLengthBars: 100,
      },
    },
  ]);
  const chip = page
    .getByRole('group', { name: 'Applied filters' })
    .locator('button[title]')
    .first();
  await expect(chip).toContainText('1.25%');
  await page.getByRole('textbox', { name: 'Preset name' }).fill('Weekly custom trend touch');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Preset saved locally');
  const presetId = await page.getByRole('combobox', { name: 'Saved scanner presets' }).inputValue();
  await page.reload();
  await page.getByRole('combobox', { name: 'Saved scanner presets' }).selectOption(presetId);
  await chip.click();
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveValue('near');
  await expect(editor.getByRole('combobox', { name: 'Timeframe', exact: true })).toHaveValue('1W');
  await expect(editor.getByRole('textbox', { name: 'Tolerance', exact: true })).toHaveValue('1.25');
  if (!(await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).isVisible())) {
    await editor.locator('summary').filter({ hasText: 'Trend line settings' }).click();
  }
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveValue('6');
  await expect(editor.getByRole('textbox', { name: 'Maximum line length', exact: true })).toHaveValue(
    '100',
  );
  await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).fill('7');
  await editor.getByRole('button', { name: 'Close filters' }).click();
  await chip.click();
  if (!(await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).isVisible())) {
    await editor.locator('summary').filter({ hasText: 'Trend line settings' }).click();
  }
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveValue('6');
  await editor.getByRole('button', { name: 'Close filters' }).click();
  await addTrendlineFilter(page, 'resistance');
  await editor.getByRole('button', { name: /Near line within 1%/ }).click();
  await expect(
    page.getByRole('group', { name: 'Applied filters' }).locator('button[title]'),
  ).toHaveCount(2);
  expect(runtimeErrors).toEqual([]);
  await devtools.detach();
});

test('validates Auto Trend Line drafts and keeps the editor within a mobile viewport', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMocks(page);
  await page.goto('/scanner');
  await addTrendlineFilter(page, 'support');
  const editor = page.getByRole('dialog');
  await editor.getByRole('button', { name: 'Adjust condition & trend lines' }).click();
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('touches');
  await expect(editor.getByRole('textbox', { name: 'Value', exact: true })).toHaveCount(0);
  await expect(editor.getByRole('textbox', { name: 'Tolerance', exact: true })).toHaveCount(0);
  if (!(await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).isVisible())) {
    await editor.locator('summary').filter({ hasText: 'Trend line settings' }).click();
  }
  await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).fill('');
  await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).fill('20');
  await editor.getByRole('textbox', { name: 'Lookback bars', exact: true }).fill('30');
  await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await editor.getByRole('button', { name: 'Reset defaults' }).click();
  await expect(editor.getByRole('textbox', { name: 'Lookback bars', exact: true })).toHaveValue(
    '15000',
  );
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveValue(
    '8',
  );
  await expect(editor.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
  await editor.screenshot({ path: testInfo.outputPath('trendline-mobile.png') });
  const bounds = await editor.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(12);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(378);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Applied filters' })).toContainText(/touch/i);
});

/** A saved chart layout whose Auto Trend Lines study is set to something other than the defaults. */
const seedChartAutoTrendLines = async (page: Page, settings: Record<string, number>) => {
  await page.addInitScript(
    ([key, stored]) => {
      window.localStorage.setItem(key as string, JSON.stringify(stored));
    },
    [
      TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
      {
        activeId: 'layout-default',
        layouts: [
          {
            id: 'layout-default',
            name: 'Default',
            createdAt: 1_000,
            updatedAt: 2_000,
            selectedLayoutId: 'single',
            activePaneIndex: 0,
            panes: [],
            indicators: [
              {
                id: 'auto-tl-1',
                definitionId: 'auto-trend-lines',
                visible: true,
                settings,
              },
            ],
          },
        ],
      },
    ] as const,
  );
};

test('a new trend line filter opens on the chart\'s own Auto Trend Line settings', async ({
  page,
}, testInfo) => {
  await installMocks(page);
  // Pivot strength 9, a 1,500-bar lookback and a 0.4 ATR tolerance: the geometry a trader set on
  // the chart, which the scanner must open on rather than on the shipped 5/750/0.35.
  await seedChartAutoTrendLines(page, {
    period: 9,
    period2: 1_500,
    multiplier: 0.4,
    automaticTrendLineVersion: 3,
  });
  await page.goto('/scanner');

  await addTrendlineFilter(page, 'support');
  const editor = page.getByRole('dialog');
  await editor.getByRole('button', { name: 'Adjust condition & trend lines' }).click();
  // Non-default geometry opens the settings already expanded, so there is nothing to click.
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveValue(
    '9',
  );
  await expect(editor.getByRole('textbox', { name: 'Lookback bars', exact: true })).toHaveValue(
    '1500',
  );
  await expect(editor.getByRole('textbox', { name: 'ATR tolerance', exact: true })).toHaveValue(
    '0.4',
  );
  // Settings the chart left alone still come from the definition, not from zero.
  await expect(editor.getByRole('textbox', { name: 'Minimum touches', exact: true })).toHaveValue(
    '3',
  );
  await expect(editor.getByRole('textbox', { name: 'Lines per side', exact: true })).toHaveValue(
    '3',
  );
  await editor.screenshot({ path: testInfo.outputPath('trendline-seeded-from-chart.png') });

  // Reset returns to the chart's geometry, which is what "default" now means here.
  await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).fill('4');
  await editor.getByRole('button', { name: 'Reset defaults' }).click();
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveValue(
    '9',
  );

  const scanRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === '/api/scanner' &&
      url.searchParams.get('filters')?.includes('trendlineOptions') === true
    );
  });
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  const sent = JSON.parse(new URL((await scanRequest).url()).searchParams.get('filters') ?? '[]');
  expect(sent).toEqual([
    {
      field: 'trendlineSupportDistance',
      operator: 'near',
      value: '1',
      timeframe: '1D',
      trendlineOptions: {
        pivotBars: 9,
        lookbackBars: 1_500,
        minTouches: 3,
        maxLinesPerSide: 3,
        atrTolerance: 0.4,
        minLengthBars: 0,
        maxLengthBars: 0,
      },
    },
  ]);

  // Reopening the chip reads the geometry it was saved with.
  const chip = page
    .getByRole('group', { name: 'Applied filters' })
    .locator('button[title]')
    .first();
  await chip.click();
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveValue(
    '9',
  );
});

test('a saved scan keeps its own geometry when the chart changes', async ({ page }) => {
  await installMocks(page);
  await seedChartAutoTrendLines(page, { period: 5, period2: 750, automaticTrendLineVersion: 3 });
  await page.goto('/scanner');

  // Saved while the chart sat on the defaults, so the filter carries no geometry of its own.
  await addTrendlineFilter(page, 'support');
  const editor = page.getByRole('dialog');
  await editor.getByRole('button', { name: /Near line within 1%/ }).click();
  await page.getByRole('textbox', { name: 'Preset name' }).fill('Support trend touch');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Preset saved locally');
  const presetId = await page.getByRole('combobox', { name: 'Saved scanner presets' }).inputValue();

  // The trader then changes the chart. A scan already saved must keep answering the question it
  // was saved as -- the chart's geometry seeds new filters only.
  await seedChartAutoTrendLines(page, { period: 9, period2: 1_500, automaticTrendLineVersion: 3 });
  await page.reload();
  await page.getByRole('combobox', { name: 'Saved scanner presets' }).selectOption(presetId);
  await page
    .getByRole('group', { name: 'Applied filters' })
    .locator('button[title]')
    .first()
    .click();
  // A chip carrying no custom geometry reopens on the preset list, as it does today.
  const adjust = editor.getByRole('button', { name: 'Adjust condition & trend lines' });
  if (await adjust.isVisible()) await adjust.click();
  if (!(await editor.getByRole('textbox', { name: 'Pivot strength', exact: true }).isVisible())) {
    await editor.locator('summary').filter({ hasText: 'Trend line settings' }).click();
  }
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveValue(
    '5',
  );
  await expect(editor.getByRole('textbox', { name: 'Lookback bars', exact: true })).toHaveValue(
    '750',
  );

  // Reset inside a saved chip still means the chart's geometry -- the chip keeps its own until
  // the trader asks for the default, and "the default" is one thing on this screen.
  await editor.getByRole('button', { name: 'Reset defaults' }).click();
  await expect(editor.getByRole('textbox', { name: 'Pivot strength', exact: true })).toHaveValue(
    '9',
  );
  await expect(editor.getByRole('textbox', { name: 'Lookback bars', exact: true })).toHaveValue(
    '1500',
  );
});

test('a one-tap preset carries the chart geometry too', async ({ page }) => {
  await installMocks(page);
  await seedChartAutoTrendLines(page, {
    period: 9,
    period2: 1_500,
    multiplier: 0.4,
    automaticTrendLineVersion: 3,
  });
  await page.goto('/scanner');

  // The path a trader actually takes: pick the field, tap a preset, never open the settings.
  await addTrendlineFilter(page, 'support');
  const editor = page.getByRole('dialog');
  const scanRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === '/api/scanner' &&
      url.searchParams.get('filters')?.includes('trendline') === true
    );
  });
  await editor.getByRole('button', { name: /Near line within 1%/ }).click();
  const sent = JSON.parse(new URL((await scanRequest).url()).searchParams.get('filters') ?? '[]');
  expect(sent).toEqual([
    {
      field: 'trendlineSupportDistance',
      operator: 'near',
      value: '1',
      timeframe: '1D',
      trendlineOptions: {
        pivotBars: 9,
        lookbackBars: 1_500,
        minTouches: 3,
        maxLinesPerSide: 3,
        atrTolerance: 0.4,
        minLengthBars: 0,
        maxLengthBars: 0,
      },
    },
  ]);
  await expect(
    page.getByRole('group', { name: 'Applied filters' }).locator('button[title]').first(),
  ).toHaveAttribute('title', /Custom settings/);
});

test('a chart left on the defaults leaves the filter implicit', async ({ page }) => {
  await installMocks(page);
  await seedChartAutoTrendLines(page, { period: 5, period2: 750, automaticTrendLineVersion: 3 });
  await page.goto('/scanner');

  await addTrendlineFilter(page, 'support');
  const editor = page.getByRole('dialog');
  const scanRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === '/api/scanner' && url.searchParams.get('filters')?.includes('trendline') === true
    );
  });
  await editor.getByRole('button', { name: /Near line within 1%/ }).click();
  const sent = JSON.parse(new URL((await scanRequest).url()).searchParams.get('filters') ?? '[]');
  // No `trendlineOptions`: the shipped defaults are what an absent key already means, so a chart
  // that matches them must not pin the filter or register a settings set.
  expect(sent).toEqual([
    {
      field: 'trendlineSupportDistance',
      operator: 'near',
      value: '1',
      timeframe: '1D',
    },
  ]);
});

/** The scan a zone edit triggers, identified by its payload rather than by timing. */
const scannerScanFor = (page: Page, needle: string) =>
  page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === '/api/scanner' && url.searchParams.get('filters')?.includes(needle) === true
    );
  });

const filtersSent = async (request: ReturnType<typeof scannerScanFor>) =>
  JSON.parse(new URL((await request).url()).searchParams.get('filters') ?? '[]');

/**
 * Reaches the six settings from wherever the editor happens to have opened.
 *
 * They live in the manual editor behind a `<details>`, and both gates are state: a chip whose
 * condition matches a one-tap preset reopens on the list, and the disclosure is collapsed unless
 * the chip carries a geometry.
 */
const openVolumeZoneSettings = async (editor: Locator) => {
  const adjust = editor.getByRole('button', { name: 'Adjust condition' });
  if (await adjust.isVisible()) await adjust.click();
  // The manual editor has to be on screen before the disclosure's own state can be read, or a
  // render that has not flushed yet reads as collapsed and the click closes an open panel.
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toBeVisible();
  if (
    !(await editor.getByRole('textbox', { name: 'Pivot lookback bars', exact: true }).isVisible())
  ) {
    await editor.locator('summary').filter({ hasText: 'S/R Vol settings' }).click();
  }
};

/** A saved chart layout whose S/R Vol study is set to something other than the defaults. */
const seedChartVolumeZones = async (page: Page, settings: Record<string, number>) => {
  await page.addInitScript(
    ([key, stored]) => {
      window.localStorage.setItem(key as string, JSON.stringify(stored));
    },
    [
      TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
      {
        activeId: 'layout-default',
        layouts: [
          {
            id: 'layout-default',
            name: 'Default',
            createdAt: 1_000,
            updatedAt: 2_000,
            selectedLayoutId: 'single',
            activePaneIndex: 0,
            panes: [],
            indicators: [
              {
                id: 'sr-volume-1',
                definitionId: 'sr-volume',
                visible: true,
                settings,
              },
            ],
          },
        ],
      },
    ] as const,
  );
};

test('a new S/R Vol zone filter carries the scanner geometry on both paths', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  // The path a trader actually takes: pick the field, tap a condition, never open the settings.
  await addScannerFilter(page, 'Distance to support (S/R Vol) %');
  const support = page.getByRole('dialog', { name: 'Distance to support (S/R Vol) % filter' });
  const presetScan = scannerScanFor(page, 'srVolumeSupportDistance');
  await support.getByRole('button', { name: /Within 5% of the zone/ }).click();
  const supportFilter = {
    field: 'srVolumeSupportDistance',
    operator: 'between',
    value: '0',
    valueTo: '5',
    minStrength: '1',
    volumeZoneOptions: SCANNER_VOLUME_ZONE_OPTIONS,
  };
  expect(await filtersSent(presetScan)).toEqual([supportFilter]);

  // The geometry this screen handed over is not custom to the person it handed it to, so the chip
  // stays the plain one rather than reciting six numbers nobody chose.
  await expect(
    page.getByRole('group', { name: 'Applied filters' }).locator('button[title]').first(),
  ).toHaveAttribute('title', 'Vol % to S 0–5');
  // The zones still answer: a signed geometry reads its own keys, and those are the ones written.
  await expect(page.getByRole('cell', { name: '+4.00%' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  // The typed path sends the same geometry.
  await addScannerFilter(page, 'Distance to resistance (S/R Vol) %');
  const resistance = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Vol) % filter',
  });
  await resistance.getByRole('button', { name: 'Adjust condition' }).click();
  await resistance.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await resistance.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await resistance.getByRole('textbox', { name: 'To', exact: true }).fill('3');
  const manualScan = scannerScanFor(page, 'srVolumeResistanceDistance');
  await resistance.getByRole('button', { name: 'Apply', exact: true }).click();
  const sent = await filtersSent(manualScan);
  expect(sent).toHaveLength(2);
  expect(sent).toContainEqual(supportFilter);
  expect(sent).toContainEqual({
    field: 'srVolumeResistanceDistance',
    operator: 'between',
    value: '0',
    valueTo: '3',
    minStrength: '1',
    volumeZoneOptions: SCANNER_VOLUME_ZONE_OPTIONS,
  });
});

test('reveals the six S/R Vol settings behind Adjust condition and sends what is typed', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Distance to resistance (S/R Vol) %');
  const editor = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Vol) % filter',
  });
  // The one-tap list carries the geometry without showing it; the panel is one click behind.
  await expect(
    editor.getByRole('textbox', { name: 'Pivot lookback bars', exact: true }),
  ).toHaveCount(0);
  await openVolumeZoneSettings(editor);
  const summary = editor.locator('summary').filter({ hasText: 'S/R Vol settings' });
  await expect(summary).toContainText('Defaults');

  // Named as the chart's own Inputs dialog names them, in its order, so the two screens read as
  // one study rather than two.
  for (const [name, value] of [
    ['Pivot lookback bars', '20'],
    ['Max zones', '8'],
    ['Min strength', '2'],
    ['History bars per timeframe', '300'],
    ['Fib confirmation %', '30'],
    ['Merge distance %', '3.31'],
  ]) {
    await expect(editor.getByRole('textbox', { name, exact: true })).toHaveValue(value);
  }
  for (const [name, value] of [
    ['Pivot lookback bars', '12'],
    ['Max zones', '6'],
    ['Min strength', '3'],
    ['History bars per timeframe', '250'],
    ['Fib confirmation %', '40'],
    ['Merge distance %', '1.5'],
  ]) {
    await editor.getByRole('textbox', { name, exact: true }).fill(value);
  }
  await expect(summary).toContainText('Custom');

  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('3');
  const scan = scannerScanFor(page, 'volumeZoneOptions');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  expect(await filtersSent(scan)).toEqual([
    {
      field: 'srVolumeResistanceDistance',
      operator: 'between',
      value: '0',
      valueTo: '3',
      minStrength: '1',
      volumeZoneOptions: {
        pivotBars: 12,
        maxLevels: 6,
        minScore: 3,
        lookbackBars: 250,
        fibWeightPercent: 40,
        mergePercent: 1.5,
      },
    },
  ]);
  // A geometry this screen did not hand over is worth saying out loud on the chip.
  await expect(
    page.getByRole('group', { name: 'Applied filters' }).locator('button[title]').first(),
  ).toHaveAttribute('title', /P12 · 6 zones · ≥3 · 250 bars · 40% fib · 1\.5% merge/);
});

test('refuses an out-of-range S/R Vol setting without discarding what was typed', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Distance to support (S/R Vol) %');
  const editor = page.getByRole('dialog', { name: 'Distance to support (S/R Vol) % filter' });
  await openVolumeZoneSettings(editor);
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('3');
  const apply = editor.getByRole('button', { name: 'Apply', exact: true });
  await expect(apply).toBeEnabled();

  // The merge band is a float with a floor of 0.01, so zero is a geometry the chart cannot draw.
  const merge = editor.getByRole('textbox', { name: 'Merge distance %', exact: true });
  await merge.fill('0');
  await expect(merge).toHaveAttribute('aria-invalid', 'true');
  await expect(apply).toBeDisabled();
  // The typed text survives, rather than being rounded into a geometry nobody asked for.
  await expect(merge).toHaveValue('0');
  await expect(
    editor.getByText('Merge distance %: enter a number from 0.01 to 100.'),
  ).toBeVisible();

  await editor.getByRole('button', { name: 'Reset defaults' }).click();
  await expect(merge).toHaveValue('3.31');
  await expect(apply).toBeEnabled();
});

test('resets the S/R Vol settings without touching the condition or the strength floor', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Distance to resistance (S/R Vol) %');
  const editor = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Vol) % filter',
  });
  await openVolumeZoneSettings(editor);
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('1');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('4');
  await editor.getByRole('combobox', { name: 'Min strength' }).selectOption('5');
  await editor.getByRole('textbox', { name: 'Pivot lookback bars', exact: true }).fill('40');
  await editor.getByRole('textbox', { name: 'Min strength', exact: true }).fill('7');

  await editor.getByRole('button', { name: 'Reset defaults' }).click();
  await expect(
    editor.getByRole('textbox', { name: 'Pivot lookback bars', exact: true }),
  ).toHaveValue('20');
  await expect(editor.getByRole('textbox', { name: 'Min strength', exact: true })).toHaveValue('2');
  // Reset is the study's geometry alone. The condition and the floor are the trader's question.
  await expect(editor.getByRole('combobox', { name: 'Condition' })).toHaveValue('between');
  await expect(editor.getByRole('textbox', { name: 'From', exact: true })).toHaveValue('1');
  await expect(editor.getByRole('textbox', { name: 'To', exact: true })).toHaveValue('4');
  await expect(editor.getByRole('combobox', { name: 'Min strength' })).toHaveValue('5');
});

test("a new S/R Vol zone filter opens on the chart's own study geometry", async ({
  page,
}, testInfo) => {
  await installMocks(page);
  // 12-bar pivots, six zones, a 3 pruning floor and a 1.5% merge band: the geometry a trader set
  // on the chart, which the scanner must open on rather than on a constant.
  await seedChartVolumeZones(page, {
    period: 12,
    period2: 6,
    period3: 3,
    percent: 1.5,
    multiplier: 40,
  });
  await page.goto('/scanner');

  await addScannerFilter(page, 'Distance to support (S/R Vol) %');
  const editor = page.getByRole('dialog', { name: 'Distance to support (S/R Vol) % filter' });
  await openVolumeZoneSettings(editor);
  for (const [name, value] of [
    ['Pivot lookback bars', '12'],
    ['Max zones', '6'],
    ['Min strength', '3'],
    // The slot the chart left alone still comes from the definition, not from zero.
    ['History bars per timeframe', '300'],
    ['Fib confirmation %', '40'],
    ['Merge distance %', '1.5'],
  ]) {
    await expect(editor.getByRole('textbox', { name, exact: true })).toHaveValue(value);
  }
  await editor.screenshot({ path: testInfo.outputPath('volume-zone-seeded-from-chart.png') });

  // Reset returns to the chart's geometry, which is what "default" now means here.
  await editor.getByRole('textbox', { name: 'Pivot lookback bars', exact: true }).fill('4');
  await editor.getByRole('button', { name: 'Reset defaults' }).click();
  await expect(
    editor.getByRole('textbox', { name: 'Pivot lookback bars', exact: true }),
  ).toHaveValue('12');

  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('5');
  const scan = scannerScanFor(page, 'volumeZoneOptions');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  expect(await filtersSent(scan)).toEqual([
    {
      field: 'srVolumeSupportDistance',
      operator: 'between',
      value: '0',
      valueTo: '5',
      minStrength: '1',
      volumeZoneOptions: {
        pivotBars: 12,
        maxLevels: 6,
        minScore: 3,
        lookbackBars: 300,
        fibWeightPercent: 40,
        mergePercent: 1.5,
      },
    },
  ]);

  // Reopening the chip reads the geometry it was saved with.
  const chip = page
    .getByRole('group', { name: 'Applied filters' })
    .locator('button[title]')
    .first();
  await expect(chip).toHaveAttribute(
    'title',
    /P12 · 6 zones · ≥3 · 300 bars · 40% fib · 1\.5% merge/,
  );
  await chip.click();
  await openVolumeZoneSettings(editor);
  await expect(
    editor.getByRole('textbox', { name: 'Pivot lookback bars', exact: true }),
  ).toHaveValue('12');
});

test('a chart left on the shipped S/R Vol defaults leaves the zone filter implicit', async ({
  page,
}) => {
  await installMocks(page);
  await seedChartVolumeZones(page, {
    period: 10,
    period2: 8,
    period3: 1,
    period4: 300,
    percent: 0.5,
    multiplier: 30,
  });
  await page.goto('/scanner');

  await addScannerFilter(page, 'Distance to support (S/R Vol) %');
  const editor = page.getByRole('dialog', { name: 'Distance to support (S/R Vol) % filter' });
  const scan = scannerScanFor(page, 'srVolumeSupportDistance');
  await editor.getByRole('button', { name: /Within 5% of the zone/ }).click();
  // No `volumeZoneOptions`: the shipped defaults are what an absent key already means, so a chart
  // that matches them must not pin the filter, register a settings set or ask for a sweep.
  expect(await filtersSent(scan)).toEqual([
    {
      field: 'srVolumeSupportDistance',
      operator: 'between',
      value: '0',
      valueTo: '5',
      minStrength: '1',
    },
  ]);
  // And it reads the bare keys every row has carried since before the geometry was adjustable.
  await expect(page.getByRole('cell', { name: '+4.00%' })).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toBeVisible();
});

test('a saved S/R Vol scan keeps its own geometry when the chart changes', async ({ page }) => {
  await installMocks(page);
  await seedChartVolumeZones(page, {
    period: 10,
    period2: 8,
    period3: 1,
    period4: 300,
    percent: 0.5,
    multiplier: 30,
  });
  await page.goto('/scanner');

  // Saved while the chart sat on the defaults, so the filter carries no geometry of its own.
  await addScannerFilter(page, 'Distance to support (S/R Vol) %');
  const editor = page.getByRole('dialog', { name: 'Distance to support (S/R Vol) % filter' });
  await editor.getByRole('button', { name: /Within 5% of the zone/ }).click();
  await page.getByRole('textbox', { name: 'Preset name' }).fill('Support zone touch');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Preset saved locally');
  const presetId = await page.getByRole('combobox', { name: 'Saved scanner presets' }).inputValue();

  // The trader then changes the chart. A scan already saved must keep answering the question it
  // was saved as -- the chart's geometry seeds new filters only.
  await seedChartVolumeZones(page, {
    period: 12,
    period2: 6,
    period3: 3,
    percent: 1.5,
    multiplier: 40,
  });
  await page.reload();
  await page.getByRole('combobox', { name: 'Saved scanner presets' }).selectOption(presetId);
  await page
    .getByRole('group', { name: 'Applied filters' })
    .locator('button[title]')
    .first()
    .click();
  await openVolumeZoneSettings(editor);
  // A chip storing no geometry reopens on the shipped defaults, because that is what the absence
  // of the key resolves to on the server.
  await expect(
    editor.getByRole('textbox', { name: 'Pivot lookback bars', exact: true }),
  ).toHaveValue('10');
  await expect(editor.getByRole('textbox', { name: 'Min strength', exact: true })).toHaveValue('1');
  await expect(editor.getByRole('textbox', { name: 'Merge distance %', exact: true })).toHaveValue(
    '0.5',
  );

  // Reset inside a saved chip still means the chart's geometry -- the chip keeps its own until the
  // trader asks for the default, and "the default" is one thing on this screen.
  await editor.getByRole('button', { name: 'Reset defaults' }).click();
  await expect(
    editor.getByRole('textbox', { name: 'Pivot lookback bars', exact: true }),
  ).toHaveValue('12');
  await expect(editor.getByRole('textbox', { name: 'Merge distance %', exact: true })).toHaveValue(
    '1.5',
  );
});

test("keeps the S/R Vol strength floor and the study's own minimum apart", async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');

  await addScannerFilter(page, 'Distance to resistance (S/R Vol) %');
  const editor = page.getByRole('dialog', {
    name: 'Distance to resistance (S/R Vol) % filter',
  });
  await openVolumeZoneSettings(editor);
  // One word, two questions: the floor decides which symbols answer, the panel input prunes the
  // zones the study keeps. They are told apart by role rather than by a second vocabulary.
  const floor = editor.getByRole('combobox', { name: 'Min strength' });
  const pruning = editor.getByRole('textbox', { name: 'Min strength', exact: true });
  await expect(floor).toHaveValue('1');
  await expect(pruning).toHaveValue('2');
  await floor.selectOption('5');
  await pruning.fill('3');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('between');
  await editor.getByRole('textbox', { name: 'From', exact: true }).fill('0');
  await editor.getByRole('textbox', { name: 'To', exact: true }).fill('3');

  const scan = scannerScanFor(page, 'volumeZoneOptions');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  expect(await filtersSent(scan)).toEqual([
    {
      field: 'srVolumeResistanceDistance',
      operator: 'between',
      value: '0',
      valueTo: '3',
      minStrength: '5',
      volumeZoneOptions: { ...SCANNER_VOLUME_ZONE_OPTIONS, minScore: 3 },
    },
  ]);
});
