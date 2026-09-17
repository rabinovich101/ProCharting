import { createHash } from 'node:crypto';

import { expect, test, type Page, type Route } from '@playwright/test';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_PROSCRIPT_SOURCE_HASH_LENGTH,
  type ScannerFieldFilter,
} from '../../lib/scanner';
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
 * Two `plotshape` statements and no plots — the markers are what this filter screens. The title the
 * picker and the chip show is compiled out of the source (`compileProScriptIndicator(...).title`),
 * not carried as a field on the row.
 */
const STUDY_SOURCE = `indicator "Boris Roitbreg 50/150"
overlay = true
fast = sma(close, 50)
slow = sma(close, 150)
buy_signal = crossover(fast, slow)
sell_signal = crossunder(close, slow)
plotshape buy_signal triangle_up below
plotshape sell_signal triangle_down above`;

/** The same study after a `PATCH /api/indicators/[id]`: one length changed, same id, same title. */
const EDITED_STUDY_SOURCE = STUDY_SOURCE.replace('sma(close, 150)', 'sma(close, 200)');

const OTHER_STUDY_SOURCE = `indicator "Community momentum"
overlay = false
value = ema(close, 3)
plot value`;

const STUDY_TITLE = 'Boris Roitbreg 50/150';
const OTHER_STUDY_TITLE = 'Community momentum';

/**
 * The fingerprint a chip carries, reproduced independently of the app: the first 12 hex characters
 * of SHA-256 over the stored source, which is what `proScriptIndicatorSourceHash` computes in the
 * browser and what `proscript_indicators.source_hash` holds in the database. The compiler passes
 * `source` through verbatim, so hashing the fixture here answers the same value.
 */
const sourceHash = (source: string) =>
  createHash('sha256').update(source).digest('hex').slice(0, SCANNER_PROSCRIPT_SOURCE_HASH_LENGTH);

const PRESET_NAME = 'Roitbreg buys';
const FILTER_NAME = 'Indicator signal';
const FILTER_DIALOG = `${FILTER_NAME} filter`;

const fulfillApi = async (route: Route) => {
  const url = new URL(route.request().url());
  if (url.pathname === '/api/scanner') {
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
 * otherwise answer `{}` — an empty library, which the picker reports as "No published indicators".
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

test('offers the Community library, both signals, two timeframes and a window', async ({ page }) => {
  await installMocks(page);
  await mockIndicatorLibrary(page, [STUDY, OTHER_STUDY]);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  // Its own catalog group: what it screens is whatever the library holds, not an app indicator.
  await expect(catalog.getByRole('heading', { name: /Indicators · Stocks/ })).toBeVisible();
  await catalog.getByRole('button', { name: FILTER_NAME, exact: true }).click();

  const editor = page.getByRole('dialog', { name: FILTER_DIALOG });
  const picker = editor.getByRole('combobox', { name: 'Community indicator' });
  // Both published studies are offered, by the title compiled out of their source.
  await expect(picker.getByRole('option')).toHaveText([
    'Choose an indicator',
    STUDY_TITLE,
    OTHER_STUDY_TITLE,
  ]);
  // Two studies, so nothing is chosen for the person: the editor opens on the empty option.
  await expect(picker).toHaveValue('');

  const signal = editor.getByRole('combobox', { name: 'Indicator signal', exact: true });
  await expect(signal.getByRole('option')).toHaveText(['Buy signal', 'Sell signal']);
  await expect(signal).toHaveValue('buy');

  // Only the two intervals a study with a 150-bar warm-up can honestly be evaluated on.
  const timeframe = editor.getByRole('combobox', { name: 'Indicator signal timeframe' });
  await expect(timeframe.getByRole('option')).toHaveText(['1 day', '1 week']);
  await expect(timeframe).toHaveValue('1D');

  await expect(editor.getByRole('textbox', { name: 'Days since the signal' })).toHaveValue('30');
});

test('applies the filter and sends the study, its fingerprint and the window to the scan', async ({
  page,
}) => {
  await installMocks(page);
  await mockIndicatorLibrary(page, [STUDY, OTHER_STUDY]);
  const submitted = collectSubmittedFilters(page);
  await page.goto('/scanner');

  await page.getByRole('button', { name: 'Add filter' }).click();
  await page
    .getByRole('dialog', { name: 'Filters' })
    .getByRole('button', { name: FILTER_NAME, exact: true })
    .click();

  const editor = page.getByRole('dialog', { name: FILTER_DIALOG });
  await editor
    .getByRole('combobox', { name: 'Community indicator' })
    .selectOption({ label: STUDY_TITLE });
  await editor
    .getByRole('combobox', { name: 'Indicator signal', exact: true })
    .selectOption('sell');
  await editor.getByRole('combobox', { name: 'Indicator signal timeframe' }).selectOption('1W');
  await editor.getByRole('textbox', { name: 'Days since the signal' }).fill('45');
  await editor.getByRole('button', { name: 'Apply' }).click();

  // The chip names the study the person picked, not the field and not the uuid.
  await expect(appliedChips(page)).toHaveText([
    `${STUDY_TITLE} 1W · Sell signal · last 45 days`,
  ]);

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
