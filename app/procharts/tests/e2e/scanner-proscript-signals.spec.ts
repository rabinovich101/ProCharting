import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

import { expect, test, type Page, type Route } from '@playwright/test';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_PROSCRIPT_SOURCE_HASH_LENGTH,
  matchesScannerFieldFilter,
  scannerProScriptReadyColumn,
  scannerProScriptSignalColumn,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../../lib/scanner';
import { refuseInvalidScannerRequest } from './support/scanner-request-validation';
import { signInAsTestUser } from './support/session';

/**
 * The published study the filter names, in the shape `GET /api/indicators` returns it.
 *
 * The id has to be UUID-shaped: `parseScannerProScriptIndicatorId` validates the shape, and a chip
 * that fails to validate does not merely fail to screen — `isScannerFilterState` accepts a saved
 * filter set only when every filter in it validates, so the whole saved screen would disappear and
 * this file would be testing an empty preset list.
 */
const STUDY_ID = '710cde01-38c7-47e7-b2f7-753ccf4a0169';
const OTHER_STUDY_ID = '3f1c9d02-55ab-4e7c-9a10-2b6de8410c47';

/**
 * Published "Boris Roitbreg 50/150" source, verbatim from `GET /api/indicators`.
 * The service fixture in `services/scanner/tests/proscript-signals.test.mts` uses the same source.
 * The picker and chip derive the title from this source, rather than a library row field.
 */
const STUDY_SOURCE = `



indicator "Boris Roitbreg 50/150"
overlay = true
fast = sma(close, 50)
slow = sma(close, 150)
slow_avg = sma(slow, 30)
pole_high = highest(close, 15)
pole_low = lowest(low, 40)
atr_fast = atr(20)
atr_slow = atr(100)

trend_ok = (fast >= slow)
slope_ok = (slow > slow_avg)
pole_ok = (pole_high >= (pole_low * 1.3))
atr_ratio = (atr_fast / atr_slow)
squeeze_ok = (atr_ratio <= 0.9)
above_ok = (close >= slow)
sell_line = (slow * 0.9)

buy_state = (trend_ok and slope_ok and pole_ok and squeeze_ok and above_ok)
buy_signal = crossover(buy_state, 0.5)
sell_signal = crossunder(close, sell_line)

plotshape buy_signal triangle_up below
plotshape sell_signal triangle_down above`;

/** The same study after a `PATCH /api/indicators/[id]`: one length changed, same id, same title. */
const EDITED_STUDY_SOURCE = STUDY_SOURCE.replace('sma(close, 150)', 'sma(close, 200)');

const OTHER_STUDY_SOURCE = `indicator "Community momentum"
overlay = false
value = ema(close, 3)
up = crossover(close, value)
plot value
plotshape up triangle_up below`;

/** Plots only: it can never fire a buy or a sell, so it is not a strategy. */
const PLOT_ONLY_SOURCE = `indicator "EMA ribbon"
overlay = true
fast = ema(close, 9)
plot fast`;

const STUDY_TITLE = 'Boris Roitbreg 50/150';
const OTHER_STUDY_TITLE = 'Community momentum';
const PLOT_ONLY_TITLE = 'EMA ribbon';
const PLOT_ONLY_ID = '9b2d4e11-7a3c-4f58-b6e0-5c1a2d3e4f60';

/**
 * The fingerprint a chip carries, reproduced independently of the app: the first 12 hex characters
 * of SHA-256 over the stored source, which is what `proScriptIndicatorSourceHash` computes in the
 * browser and what `proscript_indicators.source_hash` holds in the database. The compiler passes
 * `source` through verbatim, so hashing the fixture here answers the same value.
 */
const sourceHash = (source: string) =>
  createHash('sha256').update(source).digest('hex').slice(0, SCANNER_PROSCRIPT_SOURCE_HASH_LENGTH);

const PRESET_NAME = 'Roitbreg buys';
const FILTER_NAME = 'Strategy signal';
const STRATEGY_GROUP = 'Strategies · Stocks';
const FILTER_DIALOG = `${FILTER_NAME} filter`;

const fulfillApi = async (route: Route) => {
  const url = new URL(route.request().url());
  if (url.pathname === '/api/scanner') {
    if (await refuseInvalidScannerRequest(route, url)) return;
    // The rows are beside the point here: every case is about what the app asks for and what it
    // shows for a chip, not about which symbols come back.
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        rows: [],
        total: 0,
        offset: 0,
        limit: 100,
        updatedAt: Date.now(),
        warnings: [],
      }),
    });
    return;
  }
  await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
};

const installMocks = async (page: Page) => {
  // `/scanner` sits behind `AuthGate`, which gates the scan fetch as well as the render.
  await signInAsTestUser(page);
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ status: 200, body: '' }),
  );
  await page.route('**/api/**', fulfillApi);
};

interface LibraryStudy {
  id: string;
  source: string;
}

/**
 * The Community library the editor reads. Registered after `installMocks`, because Playwright tries
 * route handlers most-recently-registered first and the `**\/api/**` catch-all above would
 * otherwise answer `{}` — an empty library, which the list reports as having no strategies.
 */
const mockIndicatorLibrary = async (page: Page, studies: LibraryStudy[]) => {
  await page.route(
    (url) => url.pathname === '/api/indicators',
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          indicators: studies.map((study) => ({ ...study, createdAt: Date.UTC(2026, 6, 21) })),
        }),
      });
    },
  );
};

const STUDY: LibraryStudy = { id: STUDY_ID, source: STUDY_SOURCE };
const EDITED_STUDY: LibraryStudy = { id: STUDY_ID, source: EDITED_STUDY_SOURCE };
const OTHER_STUDY: LibraryStudy = { id: OTHER_STUDY_ID, source: OTHER_STUDY_SOURCE };
const PLOT_ONLY_STUDY: LibraryStudy = { id: PLOT_ONLY_ID, source: PLOT_ONLY_SOURCE };

/** A saved screen, written the way the app persists one, before the page loads. */
const seedPreset = async (page: Page, fieldFilters: ScannerFieldFilter[]) => {
  await page.addInitScript(
    ({ filters, name }) => {
      window.localStorage.setItem(
        'procharting.scannerPresets',
        JSON.stringify([{ id: 'saved-proscript-screen', name, filters, createdAt: 1, updatedAt: 2 }]),
      );
    },
    {
      name: PRESET_NAME,
      filters: {
        ...DEFAULT_SCANNER_FILTERS,
        assetGroups: [...DEFAULT_SCANNER_FILTERS.assetGroups],
        fieldFilters,
      },
    },
  );
};

const savedSignalFilter = (indicatorHash: string): ScannerFieldFilter => ({
  field: 'proscriptSignal',
  operator: 'is',
  value: 'buy',
  timeframe: '1D',
  indicatorId: STUDY_ID,
  indicatorHash,
  withinDays: '30',
});

/** A second filter in the same saved screen, to prove a pruned chip takes nothing with it. */
const SURVIVING_FILTER: ScannerFieldFilter = { field: 'price', operator: 'gte', value: '100' };
const SURVIVING_CHIP = 'Price greater than or equal 100';

type SubmittedFilter = Record<string, string>;

/** Every `/api/scanner` request's filter payload — a GET, so it rides in `?filters=`. */
const collectSubmittedFilters = (page: Page) => {
  const submitted: SubmittedFilter[][] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/scanner') {
      submitted.push(JSON.parse(url.searchParams.get('filters') ?? '[]'));
    }
  });
  return submitted;
};

const lastSignalFilter = (submitted: SubmittedFilter[][]) =>
  submitted.at(-1)?.find((filter) => filter.field === 'proscriptSignal');

const appliedChips = (page: Page) => page.getByLabel('Applied filters').locator('button[title]');

const openSavedScreen = async (page: Page) => {
  await page
    .getByRole('combobox', { name: 'Saved scanner presets' })
    .selectOption({ label: PRESET_NAME });
};

test('lists Community strategies in Add filter and opens the editor on the chosen one', async ({
  page,
}) => {
  await installMocks(page);
  await mockIndicatorLibrary(page, [STUDY, OTHER_STUDY, PLOT_ONLY_STUDY]);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  // One row per strategy, under its own title. The plot-only study draws no marker, so it is absent.
  const group = catalog.locator('section').filter({
    has: page.getByRole('heading', { name: STRATEGY_GROUP }),
  });
  await expect(group.getByRole('heading')).toHaveText(`${STRATEGY_GROUP}2`);
  await expect(group.getByRole('button')).toHaveText([STUDY_TITLE, OTHER_STUDY_TITLE]);
  await expect(catalog.getByRole('button', { name: PLOT_ONLY_TITLE })).toHaveCount(0);

  // A title search reaches its strategy, and the filter name reaches all of them.
  await catalog.getByRole('searchbox', { name: 'Search available filters' }).fill('roitbreg');
  await expect(group.getByRole('button')).toHaveText([STUDY_TITLE]);
  await catalog.getByRole('searchbox', { name: 'Search available filters' }).fill('strategy');
  await expect(group.getByRole('button')).toHaveText([STUDY_TITLE, OTHER_STUDY_TITLE]);
  await catalog.getByRole('searchbox', { name: 'Search available filters' }).fill('');

  await group.getByRole('button', { name: OTHER_STUDY_TITLE, exact: true }).click();
  const editor = page.getByRole('dialog', { name: FILTER_DIALOG });
  const picker = editor.getByRole('combobox', { name: 'Community strategy' });
  await expect(picker.getByRole('option')).toHaveText([
    'Choose a strategy',
    STUDY_TITLE,
    OTHER_STUDY_TITLE,
  ]);
  // The row chose the strategy, so the editor opens on it.
  await expect(picker).toHaveValue(OTHER_STUDY_ID);

  const signal = editor.getByRole('combobox', { name: FILTER_NAME, exact: true });
  await expect(signal.getByRole('option')).toHaveText(['Buy signal', 'Sell signal']);
  await expect(signal).toHaveValue('buy');

  // Only the two intervals a study with a 150-bar warm-up can honestly be evaluated on.
  const timeframe = editor.getByRole('combobox', { name: `${FILTER_NAME} timeframe` });
  await expect(timeframe.getByRole('option')).toHaveText(['1 day', '1 week']);
  await expect(timeframe).toHaveValue('1D');

  const days = editor.getByRole('textbox', { name: 'Days since the signal' });
  await expect(days).toHaveValue('30');

  // Apply waits for a usable day count and a chosen strategy rather than ignoring the click.
  const apply = editor.getByRole('button', { name: 'Apply' });
  await expect(apply).toBeEnabled();
  await days.fill('0');
  await expect(apply).toBeDisabled();
  await days.fill('30');
  await picker.selectOption('');
  await expect(apply).toBeDisabled();
  await picker.selectOption(OTHER_STUDY_ID);
  await expect(apply).toBeEnabled();

  await editor.getByRole('button', { name: 'Back to filter list' }).click();
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible();
});

test('applies a strategy from the Strategies control and sends its fingerprint and window', async ({
  page,
}) => {
  await installMocks(page);
  await mockIndicatorLibrary(page, [STUDY, OTHER_STUDY, PLOT_ONLY_STUDY]);
  const submitted = collectSubmittedFilters(page);
  await page.goto('/scanner');

  const control = page.getByRole('button', { name: 'Strategies', exact: true });
  await control.click();
  await expect(control).toHaveAttribute('aria-expanded', 'true');
  const list = page.getByRole('dialog', { name: 'Strategies' });
  // The strategy group alone, not the whole catalog.
  await expect(list.getByRole('heading')).toHaveText([`${STRATEGY_GROUP}2`]);
  await list.getByRole('searchbox', { name: 'Search strategies' }).fill('zzz');
  await expect(list.getByRole('status')).toHaveText('No strategies match your search.');
  await list.getByRole('searchbox', { name: 'Search strategies' }).fill('roit');
  await list.getByRole('button', { name: STUDY_TITLE, exact: true }).click();

  const editor = page.getByRole('dialog', { name: FILTER_DIALOG });
  await expect(editor.getByRole('combobox', { name: 'Community strategy' })).toHaveValue(STUDY_ID);
  // Back returns to the list the strategy was chosen from.
  await editor.getByRole('button', { name: 'Back to strategies' }).click();
  await list.getByRole('button', { name: STUDY_TITLE, exact: true }).click();

  await editor.getByRole('combobox', { name: FILTER_NAME, exact: true }).selectOption('sell');
  await editor.getByRole('combobox', { name: `${FILTER_NAME} timeframe` }).selectOption('1W');
  await editor.getByRole('textbox', { name: 'Days since the signal' }).fill('45');
  await editor.getByRole('button', { name: 'Apply' }).click();

  // The chip names the strategy the person picked, not the field and not the uuid.
  await expect(appliedChips(page)).toHaveText([`${STUDY_TITLE} 1W · Sell signal · last 45 days`]);

  await expect
    .poll(() => lastSignalFilter(submitted))
    .toEqual({
      field: 'proscriptSignal',
      operator: 'is',
      value: 'sell',
      timeframe: '1W',
      indicatorId: STUDY_ID,
      indicatorHash: sourceHash(STUDY_SOURCE),
      withinDays: '45',
    });

  // Reopened, the applied strategy carries the check and the other does not.
  await control.click();
  await expect(list.getByRole('button', { name: STUDY_TITLE }).locator('svg')).toHaveCount(1);
  await expect(list.getByRole('button', { name: OTHER_STUDY_TITLE }).locator('svg')).toHaveCount(0);
  await control.click();
  await expect(list).toBeHidden();
});

test('says the strategies are unavailable when the library fails to load', async ({ page }) => {
  await installMocks(page);
  await page.route(
    (url) => url.pathname === '/api/indicators',
    (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }),
  );
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Strategies', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Strategies' }).getByRole('status')).toHaveText(
    'Community strategies are unavailable. Reload the page to try again.',
  );
});

test('drops a saved chip whose study was deleted and keeps the rest of the screen', async ({
  page,
}) => {
  await installMocks(page);
  // The library no longer holds the study the saved screen names.
  await mockIndicatorLibrary(page, [OTHER_STUDY]);
  const submitted = collectSubmittedFilters(page);
  await seedPreset(page, [savedSignalFilter(sourceHash(STUDY_SOURCE)), SURVIVING_FILTER]);

  await page.goto('/scanner');
  await openSavedScreen(page);

  // Only the dead chip goes. Taking the whole screen instead is the failure this guards: a filter
  // set is loaded only when every filter in it validates, so a chip left to fail validation later
  // would delete every other filter the person had set as well.
  await expect(appliedChips(page)).toHaveText([SURVIVING_CHIP]);
  await expect
    .poll(() => submitted.at(-1)?.map((filter) => filter.field))
    .toEqual(['price']);
});

test('rewrites a saved chip fingerprint when the study it names was edited', async ({ page }) => {
  await installMocks(page);
  // Same id, different source: an edit, not a deletion.
  await mockIndicatorLibrary(page, [EDITED_STUDY, OTHER_STUDY]);
  const submitted = collectSubmittedFilters(page);
  await seedPreset(page, [savedSignalFilter(sourceHash(STUDY_SOURCE))]);

  await page.goto('/scanner');
  await openSavedScreen(page);

  // The chip stays — the person asked to scan for this study and it still exists.
  await expect(appliedChips(page)).toHaveText([
    `${STUDY_TITLE} 1D · Buy signal · last 30 days`,
  ]);
  // …and it now names the source the study actually has, so the scan stops reading values computed
  // off source the study no longer carries.
  await expect
    .poll(() => lastSignalFilter(submitted)?.indicatorHash)
    .toBe(sourceHash(EDITED_STUDY_SOURCE));
});

test('drops a saved chip whose study no longer draws a buy or sell marker', async ({ page }) => {
  await installMocks(page);
  // Same id, rewritten to plot lines only: nothing left for the filter to match.
  await mockIndicatorLibrary(page, [{ id: STUDY_ID, source: PLOT_ONLY_SOURCE }, OTHER_STUDY]);
  const submitted = collectSubmittedFilters(page);
  await seedPreset(page, [savedSignalFilter(sourceHash(STUDY_SOURCE)), SURVIVING_FILTER]);

  await page.goto('/scanner');
  await openSavedScreen(page);

  await expect(appliedChips(page)).toHaveText([SURVIVING_CHIP]);
  await expect.poll(() => submitted.at(-1)?.map((filter) => filter.field)).toEqual(['price']);
});

const DAY_MS = 86_400_000;
const FRESHNESS_SCAN_TIME = Date.UTC(2026, 9, 5, 12);

/** Mocked snapshot timestamps; the route below uses the real field evaluator. */
const makeSignalRow = (
  symbol: string,
  name: string,
  asOf: number,
  dailyBuyTime: number,
  weeklyBuyTime: number,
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
  asOf,
  technicals: {
    [scannerProScriptReadyColumn(STUDY_ID, sourceHash(STUDY_SOURCE), '1D')]: 1,
    [scannerProScriptReadyColumn(STUDY_ID, sourceHash(STUDY_SOURCE), '1W')]: 1,
    [scannerProScriptSignalColumn('buy', STUDY_ID, sourceHash(STUDY_SOURCE), '1D')]: dailyBuyTime,
    [scannerProScriptSignalColumn('buy', STUDY_ID, sourceHash(STUDY_SOURCE), '1W')]: weeklyBuyTime,
  },
});

for (const timeframe of ['1D', '1W'] as const) {
  test(`strategy ${timeframe} signal windows use the current scan date after saving and reopening`, async ({
    page,
  }, testInfo) => {
    await installMocks(page);
    await mockIndicatorLibrary(page, [STUDY]);
    // Account requests are fixtures; saving and reopening proves local persistence only.
    await page.route('**/rest/v1/scanner_presets**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    );
    let scanTime = FRESHNESS_SCAN_TIME;
    const signalRows = [
      makeSignalRow(
        'TWTR',
        'Twitter Inc.',
        Date.UTC(2022, 9, 27),
        Date.UTC(2022, 9, 25),
        Date.UTC(2022, 9, 24),
      ),
      makeSignalRow(
        'SIVB',
        'SVB Financial Group',
        Date.UTC(2023, 2, 9),
        Date.UTC(2023, 2, 7),
        Date.UTC(2023, 2, 6),
      ),
      makeSignalRow(
        'AAPL',
        'Apple Inc.',
        scanTime - DAY_MS,
        scanTime - 5 * DAY_MS,
        scanTime - 7 * DAY_MS,
      ),
      makeSignalRow(
        'MSFT',
        'Microsoft Corporation',
        scanTime - DAY_MS,
        scanTime - 40 * DAY_MS,
        scanTime - 42 * DAY_MS,
      ),
    ];
    const scans: Array<{ scanTime: number; filters: ScannerFieldFilter[]; symbols: string[] }> = [];
    await page.route(
      (url) => url.pathname === '/api/scanner',
      async (route) => {
        const filters = JSON.parse(
          new URL(route.request().url()).searchParams.get('filters') ?? '[]',
        ) as ScannerFieldFilter[];
        const matchingRows = signalRows.filter((row) =>
          filters.every((filter) => matchesScannerFieldFilter(row, filter, scanTime)),
        );
        scans.push({ scanTime, filters, symbols: matchingRows.map((row) => row.symbol) });
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            rows: matchingRows,
            total: matchingRows.length,
            offset: 0,
            limit: 100,
            updatedAt: scanTime,
            warnings: [],
          }),
        });
      },
    );
    const diagnostics = {
      runtimeExceptions: [] as string[],
      consoleErrors: [] as string[],
      httpFailures: [] as Array<{ path: string; status: number }>,
      requestFailures: [] as Array<{ error: string; canceled: boolean }>,
      scannerResponses: [] as number[],
    };
    const devtools = await page.context().newCDPSession(page);
    devtools.on('Runtime.exceptionThrown', (event) =>
      diagnostics.runtimeExceptions.push(
        event.exceptionDetails.exception?.description ?? event.exceptionDetails.text,
      ),
    );
    devtools.on('Runtime.consoleAPICalled', (event) => {
      if (event.type === 'error')
        diagnostics.consoleErrors.push(
          event.args.map((argument) => argument.value ?? argument.description ?? '').join(' '),
        );
    });
    devtools.on('Network.responseReceived', (event) => {
      const path = new URL(event.response.url).pathname;
      if (path === '/api/scanner') diagnostics.scannerResponses.push(event.response.status);
      if (event.response.status >= 400)
        diagnostics.httpFailures.push({ path, status: event.response.status });
    });
    devtools.on('Network.loadingFailed', (event) =>
      diagnostics.requestFailures.push({
        error: event.errorText,
        canceled: event.canceled === true,
      }),
    );
    await devtools.send('Runtime.enable');
    await devtools.send('Network.enable');
    try {
      await page.goto('/scanner');
      await expect(page.getByText('Twitter Inc.', { exact: true })).toBeVisible();
      await expect(page.getByText('SVB Financial Group', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Strategies', exact: true }).click();
      await page
        .getByRole('dialog', { name: 'Strategies' })
        .getByRole('button', { name: STUDY_TITLE, exact: true })
        .click();
      const editor = page.getByRole('dialog', { name: FILTER_DIALOG });
      await editor
        .getByRole('combobox', { name: `${FILTER_NAME} timeframe` })
        .selectOption(timeframe);
      await expect(editor.getByRole('textbox', { name: 'Days since the signal' })).toHaveValue(
        '30',
      );
      await editor.getByRole('button', { name: 'Apply' }).click();
      await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
      for (const name of ['Twitter Inc.', 'SVB Financial Group', 'Microsoft Corporation']) {
        await expect(page.getByText(name, { exact: true })).toHaveCount(0);
      }
      await expect.poll(() => scans.at(-1)?.symbols).toEqual(['AAPL']);
      await expect
        .poll(() => scans.at(-1)?.filters[0])
        .toMatchObject({
          timeframe,
          withinDays: '30',
          indicatorHash: sourceHash(STUDY_SOURCE),
        });
      await page.screenshot({ path: testInfo.outputPath('freshness-30-days.png'), fullPage: true });

      await appliedChips(page).click();
      await editor.getByRole('textbox', { name: 'Days since the signal' }).fill('45');
      await editor.getByRole('button', { name: 'Apply' }).click();
      await expect(page.getByText('Microsoft Corporation', { exact: true })).toBeVisible();
      await expect.poll(() => scans.at(-1)?.symbols).toEqual(['AAPL', 'MSFT']);
      const presetName = `Boris recent ${timeframe}`;
      await page.getByRole('textbox', { name: 'Preset name' }).fill(presetName);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('Preset saved');

      // Neither the saved screen nor an inactive stock's asOf may freeze the signal-age clock.
      scanTime += 31 * DAY_MS;
      await page.reload();
      await page
        .getByRole('combobox', { name: 'Saved scanner presets' })
        .selectOption({ label: presetName });
      await expect(appliedChips(page)).toHaveText([
        `${STUDY_TITLE} ${timeframe} · Buy signal · last 45 days`,
      ]);
      await expect(page.getByText('Apple Inc.', { exact: true })).toBeVisible();
      for (const name of ['Twitter Inc.', 'SVB Financial Group', 'Microsoft Corporation']) {
        await expect(page.getByText(name, { exact: true })).toHaveCount(0);
      }
      await expect.poll(() => scans.at(-1)?.symbols).toEqual(['AAPL']);
      await expect
        .poll(() => scans.at(-1)?.filters[0])
        .toMatchObject({ timeframe, withinDays: '45' });
      expect(scans.at(-1)?.scanTime).toBe(FRESHNESS_SCAN_TIME + 31 * DAY_MS);
      expect(diagnostics.runtimeExceptions).toEqual([]);
      expect(diagnostics.consoleErrors).toEqual([]);
      expect(diagnostics.httpFailures).toEqual([]);
      expect(diagnostics.scannerResponses.length).toBeGreaterThan(0);
      expect(diagnostics.scannerResponses.every((status) => status === 200)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath('freshness-reopened.png'),
        fullPage: true,
      });
    } finally {
      await writeFile(
        testInfo.outputPath('freshness-proof.json'),
        JSON.stringify(
          {
            timeframe,
            sourceHash: sourceHash(STUDY_SOURCE),
            scans,
            diagnostics,
            status: testInfo.status,
          },
          null,
          2,
        ),
      );
      await writeFile(
        testInfo.outputPath('freshness.aria.txt'),
        await page.locator('body').ariaSnapshot(),
      );
      await devtools.detach();
    }
  });
}
