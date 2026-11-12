import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  fulfilFinancialsJson,
  installFinancialsFixtureClock,
  installFinancialsMocks,
  openMetricsRow,
  readFinancialsFixture,
  readPendingFinancialsFixture,
  readQuoteRevisionOneFixture,
  readQuoteWithBreakdownFixture,
  readQuoteWithoutSegmentsFixture,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The Financials view's Segments tab (design/DESIGN.md § Financials view, Segments tab;
 * design/gallery/components/financials-segments.html): the By source and By country blocks from
 * the quote document, each a paged stacked chart, its legend and its table; the tooltip; the
 * negative rule; the loading frame and the lines. `/api/financials` answers from the committed
 * fixtures. The wide tests run at TradingView's 1916 × 1038 capture window, where the app's
 * analysis area is 1566px, as TradingView's (the widget bar column takes 350); what they assert (stack rows, bar widths, the
 * tooltip offset) does not depend on that pixel. The stack values are the view model's, which
 * `tests/financials-stacked-bars.test.mts` pins.
 */

const DASH = '—';
const NUMBER = (text: string) => new RegExp(`^${text.replace('.', '\\.').replace(' ', '\\s')}$`);
const AAOI_AXIS = [
  NUMBER('480.00 M'),
  NUMBER('360.00 M'),
  NUMBER('240.00 M'),
  NUMBER('120.00 M'),
  '0.00',
];

const financialsView = (page: Page) => page.locator('section.fin-view');
const segmentBlock = (page: Page, title: 'By source' | 'By country') =>
  financialsView(page).getByRole('region', { name: title, exact: true });
const chartOf = (block: Locator) => block.getByRole('img', { name: /stacked by segment/ });
const valueAxisLabels = (block: Locator) => chartOf(block).locator('text[text-anchor="end"]');
const yearLabels = (block: Locator) => chartOf(block).locator('text[text-anchor="middle"]');
const readCenterX = async (locator: Locator) => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return (box?.x ?? 0) + (box?.width ?? 0) / 2;
};

/** A table row's printed cells by year. */
const readRow = async (block: Locator, label: string) => {
  const table = block.getByRole('table');
  const years = (await table.getByRole('columnheader').allInnerTexts()).slice(1);
  const row = table
    .getByRole('row')
    .filter({ has: block.page().getByRole('rowheader', { name: label, exact: true }) });
  await expect(row).toBeVisible();
  const cells = (await row.getByRole('cell').allInnerTexts()).map((text) =>
    text.replace(/\s/g, ' '),
  );
  return Object.fromEntries(years.map((year, index) => [year, cells[index]]));
};

/** The drawn stack of one year: its clip rect and its segments' fills and edges. */
const readStack = (block: Locator, year: string) =>
  chartOf(block).evaluate((svg, label) => {
    const labels = Array.from(svg.querySelectorAll('text[text-anchor="middle"]'));
    const slot = labels.findIndex((text) => text.textContent === label);
    const groups = Array.from(svg.querySelectorAll('g[clip-path]'));
    const center = Number(labels[slot].getAttribute('x'));
    // The stack's edges sit on whole pixels, so its centre is within half a pixel of the label's.
    const group = groups.find((entry) => {
      const rect = entry.querySelector('rect')!;
      const x = Number(rect.getAttribute('x'));
      return Math.abs(x + Number(rect.getAttribute('width')) / 2 - center) <= 0.5;
    });
    if (!group) return null;
    const clipId = group.getAttribute('clip-path')!.replace(/^url\(#(.+)\)$/, '$1');
    const clip = svg.querySelector(`[id="${clipId}"] rect`)!;
    return {
      clip: ['x', 'y', 'width', 'height', 'rx'].map((name) => Number(clip.getAttribute(name))),
      center,
      segments: Array.from(group.querySelectorAll('rect')).map((rect) => ({
        fill: getComputedStyle(rect).fill,
        top: Number(rect.getAttribute('y')),
        bottom:
          Math.round((Number(rect.getAttribute('y')) + Number(rect.getAttribute('height'))) * 100) /
          100,
      })),
    };
  }, year);

/** Key facts' first value on the Overview: only an answer prints it. */
const firstKeyFact = (page: Page) =>
  financialsView(page)
    .locator('section.fin-section')
    .filter({ has: page.getByRole('heading', { level: 2, name: 'Key facts', exact: true }) })
    .locator('.fin-fact-value')
    .first();

/** Opens the view, which opens on Overview. */
const openFinancials = async (page: Page, chartKey: string) => {
  await installFinancialsFixtureClock(page);
  await page.goto(`/?symbol=${chartKey}`);
  await expect(page.locator('.wb-details')).toBeVisible();
  await openMetricsRow(page, 'Financials');
  await expect(financialsView(page)).toBeVisible();
};

const openSegmentsTab = (page: Page) =>
  financialsView(page)
    .getByRole('navigation', { name: 'Financials sections' })
    .getByRole('tab', { name: 'Segments' })
    .click();

const openSegments = async (page: Page, chartKey: string) => {
  await openFinancials(page, chartKey);
  await openSegmentsTab(page);
};

test.describe('signed in', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTestUser(page);
  });

  test('AAOI opens on the newest page: titles, stacked bars, axis, legend, the table at its newest', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1916, height: 1038 });
    await installFinancialsMocks(page);
    await openSegments(page, 'STOCK:AAOI');

    await expect(financialsView(page).getByRole('heading', { level: 2 })).toHaveText([
      'By source',
      'By country',
    ]);
    const source = segmentBlock(page, 'By source');
    await expect(chartOf(source)).toHaveAccessibleName(
      'By source revenue, stacked by segment, 2019 to 2025',
    );
    await expect(source.getByRole('button', { name: 'Later periods' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expect(source.getByRole('button', { name: 'Earlier periods' })).toHaveAttribute(
      'aria-disabled',
      'false',
    );
    await expect(valueAxisLabels(source)).toHaveText(AAOI_AXIS);
    await expect(yearLabels(source)).toHaveText([
      '2019',
      '2020',
      '2021',
      '2022',
      '2023',
      '2024',
      '2025',
    ]);
    await expect(source.locator('.fin-legend .fin-chip')).toHaveText([
      'Cable Television',
      'Data Center',
      'Telecom',
      'Fiber-to-the-Home and Other',
      'Other',
    ]);

    // 2025: segments bottom-up from the zero value row at 137 (Other has no 2025 value), one 116px
    // bar centred on its year, clipped to a 2px top radius from the stack top to 4px under the
    // base. TradingView's boundaries 71.12 / 18.54 / 14.85 / 14.53 paint on whole pixels, as
    // its segment boxes do: 71 / 19 / 15, the 0.32px Fiber-to-the-Home segment gone.
    const stack = await readStack(source, '2025');
    expect(stack).not.toBeNull();
    expect(stack?.clip.slice(1)).toEqual([15, 116, 126, 2]);
    expect(stack?.segments.map(({ top, bottom }) => [top, bottom])).toEqual([
      [71, 137],
      [19, 71],
      [15, 19],
    ]);
    const seriesFills = await source
      .locator('.fin-legend .fin-dot')
      .evaluateAll((dots) => dots.map((dot) => getComputedStyle(dot).backgroundColor));
    expect(stack?.segments.map((segment) => segment.fill)).toEqual(seriesFills.slice(0, 3));

    // The table: every fiscal year the document holds, opened at the newest columns.
    const table = source.getByRole('table', { name: 'Revenue by source' });
    await expect(table.getByRole('columnheader')).toHaveText([
      /Metrics\s*Currency: USD/,
      ...Array.from({ length: 16 }, (_, index) => String(2010 + index)),
    ]);
    const cable = await readRow(source, 'Cable Television');
    expect(cable['2025']).toBe('245.12 M');
    const other = await readRow(source, 'Other');
    expect(other['2025']).toBe(DASH);
    expect((await readRow(source, 'Fiber-to-the-Home and Other'))['2024']).toBe('3.00 K');
    await expect(table.locator('tr.fin-row.is-charted')).toHaveCount(5);
    // From a 958 area no rule under the last row: the charted row's fill shows through
    // (TradingView's Other at 1916, re-measured 2026-11-08).
    await expect(table.locator('tbody tr.fin-row').last().locator('th')).toHaveCSS(
      'border-bottom-color',
      'rgba(0, 0, 0, 0)',
    );
    const body = source.locator('.fin-table-body');
    await expect
      .poll(() =>
        body.evaluate((element) => element.scrollWidth - element.clientWidth - element.scrollLeft),
      )
      .toBeLessThanOrEqual(1);

    const country = segmentBlock(page, 'By country');
    await expect(chartOf(country)).toHaveAccessibleName(
      'By country revenue, stacked by segment, 2019 to 2025',
    );
    await expect(valueAxisLabels(country)).toHaveText(AAOI_AXIS);
    await expect(country.locator('.fin-legend .fin-chip')).toHaveText([
      'China',
      'Taiwan',
      'United States',
    ]);
    const country2015 = await readRow(country, 'Taiwan');
    expect(country2015['2015']).toBe('115.27 M');
  });

  test('each block pages on its own: 2012–2018, then 2010–2016; the axis never moves', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openSegments(page, 'STOCK:AAOI');

    const source = segmentBlock(page, 'By source');
    const earlier = source.getByRole('button', { name: 'Earlier periods' });
    await earlier.click();
    await expect(chartOf(source)).toHaveAccessibleName(
      'By source revenue, stacked by segment, 2012 to 2018',
    );
    await expect(valueAxisLabels(source)).toHaveText(AAOI_AXIS);
    await earlier.click();
    await expect(chartOf(source)).toHaveAccessibleName(
      'By source revenue, stacked by segment, 2010 to 2016',
    );
    await expect(yearLabels(source).first()).toHaveText('2010');
    // At the oldest end the pager is aria-disabled and keeps focus.
    await expect(earlier).toHaveAttribute('aria-disabled', 'true');
    await expect(earlier).toBeFocused();
    // Pressing it there does nothing.
    await page.keyboard.press('Enter');
    await expect(chartOf(source)).toHaveAccessibleName(
      'By source revenue, stacked by segment, 2010 to 2016',
    );
    await expect(valueAxisLabels(source)).toHaveText(AAOI_AXIS);
    // The other block stays on its newest page.
    await expect(chartOf(segmentBlock(page, 'By country'))).toHaveAccessibleName(
      'By country revenue, stacked by segment, 2019 to 2025',
    );
    await source.getByRole('button', { name: 'Later periods' }).click();
    await expect(chartOf(source)).toHaveAccessibleName(
      'By source revenue, stacked by segment, 2012 to 2018',
    );
  });

  test("the tooltip: the year's segments with a value, in series order, 4px above the top rule", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1916, height: 1038 });
    await installFinancialsMocks(page);
    await openSegments(page, 'STOCK:AAOI');

    const source = segmentBlock(page, 'By source');
    await yearLabels(source).filter({ hasText: '2025' }).hover();
    const tooltip = page.getByRole('tooltip');
    // Other has no 2025 value, so it has no row; there is no Period row and no total.
    await expect(tooltip.locator('.label')).toHaveText([
      'Cable Television',
      'Data Center',
      'Telecom',
      'Fiber-to-the-Home and Other',
    ]);
    await expect(tooltip.locator('.value')).toHaveText([
      /^245\.12\sMUSD$/,
      /^195\.65\sMUSD$/,
      /^13\.73\sMUSD$/,
      /^1\.21\sMUSD$/,
    ]);
    await expect(chartOf(source).locator('rect.fin-band')).toHaveCount(1);

    // By country has room above it: the box is centred on the column, its bottom 4px above the
    // top rule (SVG y 3.5).
    const country = segmentBlock(page, 'By country');
    await yearLabels(country).filter({ hasText: '2025' }).hover();
    await expect(tooltip.locator('.label')).toHaveText(['China', 'Taiwan', 'United States']);
    const svgBox = await chartOf(country).boundingBox();
    const tooltipBox = await tooltip.boundingBox();
    expect(svgBox).not.toBeNull();
    expect(tooltipBox).not.toBeNull();
    expect(
      Math.abs((tooltipBox?.y ?? 0) + (tooltipBox?.height ?? 0) - ((svgBox?.y ?? 0) + 3.5)),
    ).toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(
        (await readCenterX(tooltip)) -
          (await readCenterX(yearLabels(country).filter({ hasText: '2025' }))),
      ),
    ).toBeLessThanOrEqual(1);

    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);
    await expect(chartOf(country).locator('rect.fin-band')).toHaveCount(0);
  });

  test('a year with no value draws the band and no tooltip; a zero keeps its tooltip row', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1916, height: 1038 });
    // AAOI By source with every 2024 value removed and Telecom's 2025 value at 0.
    const body = readQuoteWithBreakdownFixture('aaoi', 'bySource', (stored) => {
      const index2024 = stored.periods.indexOf('2024');
      const index2025 = stored.periods.indexOf('2025');
      return {
        ...stored,
        series: stored.series.map((entry) => ({
          ...entry,
          values: entry.values.map((value, index) => {
            if (index === index2024) return null;
            return index === index2025 && entry.label === 'Telecom' ? 0 : value;
          }),
        })),
      };
    });
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, body),
    });
    await openSegments(page, 'STOCK:AAOI');

    const source = segmentBlock(page, 'By source');
    const tooltip = page.getByRole('tooltip');
    const band = chartOf(source).locator('rect.fin-band');
    const year2024 = yearLabels(source).filter({ hasText: '2024' });
    await year2024.hover();
    // The band marks the hovered column; a column with no value has no box.
    await expect(band).toHaveCount(1);
    await expect(tooltip).toHaveCount(0);
    expect(Math.abs((await readCenterX(band)) - (await readCenterX(year2024)))).toBeLessThanOrEqual(
      1,
    );

    // Zero is a value: Telecom keeps its row, printed 0.00 with the unit.
    await yearLabels(source).filter({ hasText: '2025' }).hover();
    await expect(tooltip.locator('.label')).toHaveText([
      'Cable Television',
      'Data Center',
      'Telecom',
      'Fiber-to-the-Home and Other',
    ]);
    await expect(tooltip.locator('.value').nth(2)).toHaveText(/^0\.00USD$/);
  });

  test('AAPL lists 13 segments on two legend lines; KO 14, the 14th in viz-series-14', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1916, height: 1038 });
    await installFinancialsMocks(page);
    await openSegments(page, 'STOCK:AAPL');

    const apple = segmentBlock(page, 'By source');
    await expect(apple.locator('.fin-legend .fin-chip')).toHaveCount(13);
    await expect(apple.locator('tr.fin-row.is-charted')).toHaveCount(13);
    await expect(valueAxisLabels(apple).first()).toHaveText(NUMBER('440.00 B'));
    const chipRows = await apple
      .locator('.fin-legend .fin-chip')
      .evaluateAll((chips) => new Set(chips.map((chip) => chip.getBoundingClientRect().top)).size);
    expect(chipRows).toBe(2);

    await openSegments(page, 'STOCK:KO');
    const ko = segmentBlock(page, 'By country');
    const chips = ko.locator('.fin-legend .fin-chip');
    await expect(chips).toHaveCount(14);
    await expect(chips.nth(13)).toHaveText('East, South Asia and Pacific Rim');
    await expect(chips.nth(13).locator('.fin-dot')).toHaveCSS(
      'background-color',
      'rgb(247, 82, 95)',
    );
    // The row's accent is the same colour.
    const accent = await ko
      .getByRole('row')
      .filter({ hasText: 'East, South Asia and Pacific Rim' })
      .locator('th.lead')
      .evaluate((lead) => getComputedStyle(lead).boxShadow);
    expect(accent).toContain('rgb(247, 82, 95)');
    await expect(valueAxisLabels(ko).first()).toHaveText(NUMBER('52.00 B'));
  });

  test('JPM: a negative value is no value: not drawn, not in the axis or the tooltip, — in the table', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1916, height: 1038 });
    await installFinancialsMocks(page);
    await openSegments(page, 'STOCK:JPM');

    const source = segmentBlock(page, 'By source');
    // 2025's 185.58 B of positive segments; Reconciling Items' −3.13 B adds nothing.
    await expect(valueAxisLabels(source)).toHaveText([
      NUMBER('200.00 B'),
      NUMBER('150.00 B'),
      NUMBER('100.00 B'),
      NUMBER('50.00 B'),
      '0.00',
    ]);
    const chips = source.locator('.fin-legend .fin-chip');
    await expect(chips).toHaveCount(12);
    await expect(chips.nth(7)).toHaveText('Reconciling Items');
    const reconciling = await readRow(source, 'Reconciling Items');
    expect(reconciling['2025']).toBe(DASH);
    expect(reconciling['2012']).toBe('2.86 B');
    expect((await readRow(source, 'Corporate Segment'))['2021']).toBe(DASH);

    // Four segments drawn for 2025, series 1–4; none for Reconciling Items.
    const stack = await readStack(source, '2025');
    const fills = await chips.evaluateAll((items) =>
      items.map((chip) => getComputedStyle(chip.querySelector('.fin-dot')!).backgroundColor),
    );
    expect(stack?.segments.map((segment) => segment.fill)).toEqual(fills.slice(0, 4));

    await yearLabels(source).filter({ hasText: '2025' }).hover();
    await expect(page.getByRole('tooltip').locator('.label')).toHaveText([
      'Commercial & Investment Bank',
      'Consumer & Community Banking',
      'Asset & Wealth Management',
      'Corporate Segment',
    ]);
  });

  test('the quote document pending: the loading frame, then the blocks', async ({ page }) => {
    let isQuoteDone = false;
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(
          route,
          isQuoteDone
            ? readFinancialsFixture('aaoi')
            : readPendingFinancialsFixture('aaoi', 'quote'),
        ),
    });
    await openFinancials(page, 'STOCK:AAOI');
    // An answer is on screen, so the frame below is the tab's own, not the view's first load.
    await expect(firstKeyFact(page)).toHaveText('8.99 BUSD');
    await openSegmentsTab(page);

    const loading = financialsView(page).locator('.fin-seg-skeleton');
    await expect(loading).toHaveAttribute('aria-busy', 'true');
    await expect(loading.getByRole('status')).toHaveText('Loading segments');
    await expect(loading.locator('.fin-seg-title')).toHaveText(['By source', 'By country']);
    await expect(loading.locator('svg.fin-chart.is-loading')).toHaveCount(2);
    await expect(loading.locator('.fin-pager')).toHaveCount(0);
    isQuoteDone = true;

    // The next poll carries the quote document.
    await expect(chartOf(segmentBlock(page, 'By source'))).toHaveAccessibleName(
      'By source revenue, stacked by segment, 2019 to 2025',
      { timeout: 15_000 },
    );
    await expect(loading).toHaveCount(0);
  });

  test('a revision-1 document being refreshed: the loading frame, then the blocks', async ({
    page,
  }) => {
    let isRefreshDone = false;
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(
          route,
          isRefreshDone
            ? readFinancialsFixture('aaoi')
            : { ...readQuoteRevisionOneFixture('aaoi'), refreshing: true },
        ),
    });
    await openFinancials(page, 'STOCK:AAOI');
    // An answer is on screen, so the frame below is the tab's own, not the view's first load.
    await expect(firstKeyFact(page)).toHaveText('8.99 BUSD');
    await openSegmentsTab(page);

    await expect(financialsView(page).locator('.fin-seg-skeleton')).toBeVisible();
    isRefreshDone = true;
    await expect(chartOf(segmentBlock(page, 'By country'))).toHaveAccessibleName(
      'By country revenue, stacked by segment, 2019 to 2025',
      { timeout: 15_000 },
    );
  });

  test('the lines: not stored yet, TradingView unavailable, no segment data, one breakdown missing', async ({
    page,
  }) => {
    const aaoi = readFinancialsFixture('aaoi') as Record<string, unknown> & {
      sections: Record<string, unknown>;
    };
    const bodies: Record<string, unknown> = {
      'STOCK:AAOI': readQuoteRevisionOneFixture('aaoi'),
      'STOCK:AAPL': { ...aaoi, sections: { ...aaoi.sections, quote: 'unavailable' }, quote: null },
      'STOCK:KO': readQuoteWithoutSegmentsFixture('ko', 'both'),
      'STOCK:JPM': readQuoteWithoutSegmentsFixture('jpm', 'byCountry'),
    };
    await installFinancialsMocks(page, {
      financials: (route, chartKey) => fulfilFinancialsJson(route, bodies[chartKey]),
    });
    const tabLine = financialsView(page).locator('.fin-unavailable.fin-tab-line');

    await openSegments(page, 'STOCK:AAOI');
    await expect(tabLine).toHaveText("Segment revenue isn't available for this company yet.");
    await expect(financialsView(page).getByRole('heading', { level: 2 })).toHaveCount(0);

    await openSegments(page, 'STOCK:AAPL');
    await expect(tabLine).toHaveText(
      "TradingView data isn't available for this company right now.",
    );

    await openSegments(page, 'STOCK:KO');
    await expect(tabLine).toHaveText(
      "Segment revenue isn't in this company's TradingView figures.",
    );

    await openSegments(page, 'STOCK:JPM');
    const country = segmentBlock(page, 'By country');
    await expect(country.locator('.fin-unavailable')).toHaveText(
      "Revenue by country isn't in this company's TradingView figures.",
    );
    await expect(country.getByRole('img')).toHaveCount(0);
    await expect(chartOf(segmentBlock(page, 'By source'))).toBeVisible();
    // The line sits 5px under the title.
    const gap = await country
      .locator('.fin-unavailable')
      .evaluate(
        (line) =>
          line.getBoundingClientRect().top -
          line.previousElementSibling!.getBoundingClientRect().bottom,
      );
    expect(Math.round(gap * 10) / 10).toBe(5);
  });

  test('a 750px analysis area: Segments in the overflow menu, pitch − 32 bars beside the pagers', async ({
    page,
  }) => {
    // 1100px of window leaves a 750px analysis area beside the widget bar, where TradingView's
    // in-chart gap is 32 (702-957).
    await page.setViewportSize({ width: 1100, height: 1038 });
    await installFinancialsMocks(page);
    await installFinancialsFixtureClock(page);
    await page.goto('/?symbol=STOCK:AAOI');
    await expect(page.locator('.wb-details')).toBeVisible();
    await openMetricsRow(page, 'Financials');
    await expect(financialsView(page)).toBeVisible();
    expect(Math.round((await financialsView(page).boundingBox())?.width ?? 0)).toBe(750);

    const sections = financialsView(page).getByRole('navigation', { name: 'Financials sections' });
    await expect(sections.getByRole('tab', { name: 'Segments' })).toBeHidden();
    await financialsView(page).getByRole('button', { name: 'More sections' }).click();
    await page
      .getByRole('menu', { name: 'More sections' })
      .getByRole('menuitem', { name: 'Segments' })
      .click();

    const source = segmentBlock(page, 'By source');
    await expect(chartOf(source)).toHaveAccessibleName(
      'By source revenue, stacked by segment, 2019 to 2025',
    );
    // The pitch follows the y label column, which follows the platform's system font (49.2 on
    // macOS), so the bar is read against the drawn pitch, not pinned.
    const pitch = await chartOf(source).evaluate((svg) => {
      const labels = Array.from(svg.querySelectorAll('text[text-anchor="middle"]'));
      const readX = (year: string) =>
        Number(labels.find((label) => label.textContent === year)!.getAttribute('x'));
      return readX('2025') - readX('2024');
    });
    // Its edges on whole pixels: within a pixel of pitch − 32.
    const stack = await readStack(source, '2025');
    expect(stack).not.toBeNull();
    expect(Math.abs((stack?.clip[2] ?? 0) - (pitch - 32))).toBeLessThan(1);
    // The frozen label column keeps its 370.
    const lead = source.locator('.fin-table-head th.lead');
    expect(Math.round((await lead.boundingBox())?.width ?? 0)).toBe(370);
    // Under a 958 area the last row keeps its rule, a charted row's highlight rule, as
    // TradingView's lastRowBorder rows (AAOI's Other at 801, re-measured 2026-11-08).
    const lastCells = source.locator('.fin-table-body tbody tr.fin-row').last().locator('th, td');
    await expect(lastCells.first()).toHaveCSS('border-bottom-color', 'rgb(255, 255, 255)');
    await expect(lastCells.last()).toHaveCSS('border-bottom-color', 'rgb(255, 255, 255)');
  });

  test('a 550px analysis area (a 900px window): the column gap steps to 24', async ({ page }) => {
    // TradingView's in-chart view steps the gap by the analysis area, not the window: 24 at
    // 300-701.
    await page.setViewportSize({ width: 900, height: 1038 });
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');
    await financialsView(page).getByRole('button', { name: 'More sections' }).click();
    await page
      .getByRole('menu', { name: 'More sections' })
      .getByRole('menuitem', { name: 'Segments' })
      .click();

    const source = segmentBlock(page, 'By source');
    await expect(yearLabels(source)).toHaveCount(7);
    // The pitch between two year labels does not depend on the gap. The server renders the 48
    // gap; the area's replaces it after hydration.
    const readPitch = () =>
      chartOf(source).evaluate((svg) => {
        const labels = Array.from(svg.querySelectorAll('text[text-anchor="middle"]'));
        const readX = (year: string) =>
          Number(labels.find((label) => label.textContent === year)!.getAttribute('x'));
        return readX('2025') - readX('2024');
      });
    // Its edges on whole pixels: within a pixel of pitch − 24.
    await expect
      .poll(async () => {
        const stack = await readStack(source, '2025');
        return Math.abs((stack?.clip[2] ?? 0) - ((await readPitch()) - 24));
      })
      .toBeLessThan(1);
    // The bar is not held at either clamp.
    const width = (await readPitch()) - 24;
    expect(width).toBeGreaterThan(3);
    expect(width).toBeLessThan(116);
  });

  test('a one-year history: no pagers, one 116px bar in the middle of the plot', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1916, height: 1038 });
    const body = readQuoteWithBreakdownFixture('aaoi', 'bySource', () => ({
      status: 'ok',
      periods: ['2025'],
      series: [{ label: 'Aircraft', values: [300_000] }],
    }));
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, body),
    });
    await openSegments(page, 'STOCK:AAOI');

    const source = segmentBlock(page, 'By source');
    await expect(chartOf(source)).toHaveAccessibleName(
      'By source revenue, stacked by segment, 2025',
    );
    await expect(yearLabels(source)).toHaveText(['2025']);
    await expect(source.getByRole('button', { name: 'Earlier periods' })).toHaveCount(0);
    const stack = await readStack(source, '2025');
    expect(stack?.clip[2]).toBe(116);
    // The one column takes the whole plot, which the grid lines span: its label sits at half.
    const placement = await chartOf(source).evaluate((svg) => ({
      labelX: Number(svg.querySelector('text[text-anchor="middle"]')!.getAttribute('x')),
      plotWidth: Number(svg.querySelector('rect.fin-grid')!.getAttribute('width')),
    }));
    expect(Math.abs(placement.labelX - placement.plotWidth / 2)).toBeLessThanOrEqual(0.02);
  });

  // TradingView's Revenue tab with seven slots (AAOI logged out, re-measured 2026-11-01): no pager
  // at 1916 or 801, the slots 7 × 202.34 and 7 × 48.78 across the whole plot.
  test('a seven-year history: no pagers, seven columns across the whole plot', async ({ page }) => {
    await page.setViewportSize({ width: 1916, height: 1038 });
    const body = readQuoteWithBreakdownFixture('aaoi', 'bySource', (stored) => ({
      ...stored,
      periods: stored.periods.slice(-7),
      series: stored.series.map((entry) => ({ ...entry, values: entry.values.slice(-7) })),
    }));
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, body),
    });
    await openSegments(page, 'STOCK:AAOI');

    const source = segmentBlock(page, 'By source');
    await expect(chartOf(source)).toHaveAccessibleName(
      'By source revenue, stacked by segment, 2019 to 2025',
    );
    await expect(yearLabels(source)).toHaveCount(7);
    await expect(source.getByRole('button', { name: /^(Earlier|Later) periods$/ })).toHaveCount(0);
    const placement = await chartOf(source).evaluate((svg) => ({
      labels: Array.from(svg.querySelectorAll('text[text-anchor="middle"]'), (label) =>
        Number(label.getAttribute('x')),
      ),
      plotWidth: Number(svg.querySelector('rect.fin-grid')?.getAttribute('width')),
      svgWidth: svg.getBoundingClientRect().width,
      frameWidth: svg.closest('.fin-paged')?.getBoundingClientRect().width ?? 0,
    }));
    expect(Math.abs(placement.svgWidth - placement.frameWidth)).toBeLessThanOrEqual(1);
    placement.labels.forEach((x, index) =>
      expect(Math.abs(x - ((index + 0.5) * placement.plotWidth) / 7)).toBeLessThanOrEqual(0.02),
    );
  });
});
