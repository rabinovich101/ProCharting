import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  ceilToLayoutUnit,
  layoutBarColumns,
  resolveBarColumnOptions,
} from '../../features/financials/lib/column-layout';
import {
  createFinancialsSequence,
  fulfilFinancialsJson,
  installFinancialsFixtureClock,
  installFinancialsMocks,
  openMetricsRow,
  readFinancialsFixture,
  readLabelBoxTops,
  readPendingFinancialsFixture,
  readPrePhase4FinancialsFixture,
  readQuoteRevisionOneFixture,
  readQuoteWithoutSegmentsFixture,
  setChartThemeThroughLayout,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The Overview tab (design/DESIGN.md § Financials view; financials-overview.html), the tab the view
 * opens on. `/api/financials` answers from the committed fixtures, which the real normalizers
 * built, and the page's clock is pinned to the fixtures' "now", so the lake closes price the page
 * (AAOI at 105.90). Values are the view model's, which `tests/financials-overview-*.test.mts`
 * check against TradingView.
 */

type FixtureBody = Record<string, unknown> & {
  statements: Record<string, unknown>;
  refreshing: boolean;
};

const financialsView = (page: Page) => page.locator('section.fin-view');
const sectionTab = (page: Page, label: string) =>
  financialsView(page)
    .getByRole('navigation', { name: 'Financials sections' })
    .getByRole('tab', { name: label });
const overviewSection = (page: Page, title: string) =>
  financialsView(page)
    .locator('section.fin-section')
    .filter({ has: page.getByRole('heading', { level: 2, name: title, exact: true }) });
const overviewCard = (page: Page, title: string) =>
  financialsView(page)
    .locator('.fin-card')
    .filter({ has: page.getByRole('heading', { level: 3, name: title, exact: true }) });
const loadingSection = (page: Page, title: string) =>
  financialsView(page).locator(`section[aria-busy="true"][aria-label="${title}, loading"]`);
const sectionChevrons = (page: Page) =>
  financialsView(page).getByRole('heading', { level: 2 }).getByRole('button');
/** The h2 titles whose chevron opens a tab: every built tab with data. */
const LINKED_SECTIONS = [
  'Valuation',
  'Growth and Profitability',
  'Segment revenue',
  'Earnings',
  'Dividends',
  'Financial health',
];
/** Segment revenue with no data (no quote document, or neither breakdown): no chevron. */
const LINKED_SECTIONS_WITHOUT_SEGMENTS = LINKED_SECTIONS.filter(
  (title) => title !== 'Segment revenue',
);

const openOverview = async (page: Page, chartKey: string) => {
  await page.goto(`/?symbol=${chartKey}`);
  await expect(page.locator('.wb-details')).toBeVisible();
  await openMetricsRow(page, 'Financials');
  await expect(financialsView(page)).toBeVisible();
  await expect(sectionTab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');
};

/** AAPL as a document stored before content revision 2: no dividends per share yet (A3). */
const readRevisionOneAapl = (refreshing: boolean): FixtureBody => {
  const body = readFinancialsFixture('aapl') as FixtureBody;
  const statements = { ...body.statements };
  delete statements.contentRevision;
  delete statements.supplementaryRows;
  return { ...body, statements, refreshing };
};

test.describe('signed in', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTestUser(page);
    await installFinancialsFixtureClock(page);
  });

  test('AAOI: key facts and its profile, the TradingView cards, the SEC charts and the segment donuts', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');

    await expect(financialsView(page).getByRole('heading', { level: 2 })).toHaveText([
      'Key facts',
      'Valuation',
      'Growth and Profitability',
      'Segment revenue',
      'Earnings',
      'Dividends',
      'Financial health',
    ]);
    // Chevrons toward built tabs: Statistics, Statements, Segments, Earnings and Dividends.
    await expect(sectionChevrons(page)).toHaveText(LINKED_SECTIONS);

    // Key facts: TradingView's grid, with the quote document's profile in slots 5, 7 and 8.
    const keyFacts = overviewSection(page, 'Key facts');
    // Every price on the page is the settled lake close; its head dates it.
    await expect(keyFacts.locator('.fin-section-head > .fin-meta')).toHaveText(
      'Price as of Oct 8, 2026',
    );
    await expect(keyFacts.locator('.fin-facts .fin-fact-label')).toHaveText([
      'Market capitalization',
      'Dividend yield (indicated)',
      'Price to earnings Ratio (TTM)',
      'Basic EPS (TTM)',
      'Founded',
      'Employees (FY)',
      'CEO',
      'Website',
    ]);
    await expect(keyFacts.locator('.fin-facts .fin-fact-value')).toHaveText([
      '8.99 BUSD',
      '—',
      '—',
      '−0.78USD',
      '1997',
      '4.69 K',
      'Chih Hsiang Lin',
      'ao-inc.com',
    ]);
    // Website: one link to the stored URL in a new tab, the glyph inside it.
    const website = keyFacts.getByRole('link', { name: 'ao-inc.com' });
    await expect(website).toHaveAttribute('href', 'http://www.ao-inc.com/');
    await expect(website).toHaveAttribute('target', '_blank');
    await expect(website).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(website.locator('svg.fin-ext')).toHaveCount(1);
    // TradingView's link spans its cell and is one value line tall (335.5 × 30 at a 1566 area,
    // 431.5 × 28 at 951, re-measured 2026-10-31): the cell is the link, so pointing past the glyph
    // turns the host and glyph #2962ff. The default 1280 window leaves a 930 area: the 28px line.
    await website.scrollIntoViewIfNeeded();
    const websiteBox = (await website.boundingBox())!;
    const websiteCell = (await website.locator('xpath=..').boundingBox())!;
    expect(websiteBox.x).toBeCloseTo(websiteCell.x, 1);
    expect(websiteBox.width).toBeCloseTo(websiteCell.width, 1);
    expect(websiteBox.height).toBe(28);
    await page.mouse.move(websiteBox.x + websiteBox.width - 6, websiteBox.y + websiteBox.height / 2);
    await expect(website).toHaveCSS('color', 'rgb(41, 98, 255)');
    await expect(website.locator('svg.fin-ext')).toHaveCSS('color', 'rgb(41, 98, 255)');
    await page.mouse.move(0, 0);
    // About: the fixture's placeholder text, collapsed to three lines with Show more.
    await expect(keyFacts.locator('.fin-about-text')).toContainText(
      'Applied Optoelectronics, Inc. names the company in this specimen',
    );
    await expect(keyFacts.getByRole('button', { name: 'Show more' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    // Labels link only to built tabs.
    await expect(keyFacts.locator('.fin-facts').getByRole('button')).toHaveText([
      'Dividend yield (indicated)',
      'Price to earnings Ratio (TTM)',
      'Basic EPS (TTM)',
      'Employees (FY)',
    ]);

    const ownership = overviewCard(page, 'Ownership');
    await expect(ownership.locator('.fin-donut-center')).toHaveText('84.91 M');
    await expect(ownership.locator('.fin-side-row > span:not(.fin-dot):not(.value)')).toHaveText([
      'Free Float shares',
      'Closely held shares',
    ]);
    await expect(ownership.locator('.fin-side-row > .value')).toHaveText([
      '80.53 M (94.85%)',
      '4.38 M (5.15%)',
    ]);
    const capitalStructure = overviewCard(page, 'Capital structure');
    await expect(capitalStructure.locator('.fin-side-row > .value')).toHaveText([
      '8.99 B',
      '300.14 M',
      '508.76 M',
      '8.78 B',
    ]);
    await expect(capitalStructure.locator('.fin-side-row.is-total')).toContainText(
      'Enterprise value',
    );

    const summary = overviewCard(page, 'Summary');
    await expect(summary.locator('.fin-side-row > .value')).toHaveText(['—', '14.49x']);
    await expect(summary.locator('.fin-chip')).toHaveText(['Market Cap', 'Net income', 'Revenue']);
    const valuationRatios = overviewCard(page, 'Valuation ratios');
    await expect(valuationRatios.getByRole('button', { name: 'Annual' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(valuationRatios.locator('circle.fin-point')).toHaveCount(5);
    await expect(valuationRatios.locator('.fin-chip')).toHaveText(['P/S']);
    // The chart prints a ratio bare, as TradingView's tooltip does ("0.24"); the Summary keeps "x".
    await expect(valuationRatios.locator('svg[role="img"]').first()).toHaveAccessibleName(
      'Valuation ratios, annual. 2021: P/S 0.65; 2022: P/S 0.24; 2023: P/S 2.84; 2024: P/S 6.14; 2025: P/S 4.60',
    );

    // Segment revenue: the newest period's donut per breakdown, largest first, no track.
    const bySource = overviewCard(page, 'By source/business');
    await expect(bySource.locator('.fin-meta')).toHaveText('Period: 2025');
    await expect(bySource.locator('circle.fin-donut-seg')).toHaveCount(4);
    await expect(bySource.locator('circle.fin-donut-track')).toHaveCount(0);
    await expect(bySource.locator('svg.fin-donut text')).toHaveCount(0);
    await expect(bySource.locator('.fin-chip')).toHaveText([
      'Cable Television',
      'Data Center',
      'Telecom',
      'Fiber-to-the-Home and Other',
    ]);
    await expect(bySource.locator('svg.fin-donut')).toHaveAccessibleName(
      'Revenue by source, 2025: Cable Television 53.79%, Data Center 42.93%, Telecom 3.01%, Fiber-to-the-Home and Other 0.27%',
    );
    const byCountry = overviewCard(page, 'By country');
    await expect(byCountry.locator('.fin-meta')).toHaveText('Period: 2025');
    await expect(byCountry.locator('.fin-chip')).toHaveText(['China', 'Taiwan', 'United States']);

    // Earnings: Annual by default, as TradingView's logged out (2026-11-06); Annual from the quote
    // document.
    for (const title of ['Revenue', 'Earnings']) {
      const card = overviewCard(page, title);
      await expect(card.getByRole('button', { name: 'Quarterly' })).toBeEnabled();
      await expect(card.getByRole('button', { name: 'Annual' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(card.locator('.fin-chip')).toHaveText(['Actual', 'Estimate']);
    }
    await expect(overviewCard(page, 'Earnings').locator('.fin-meta')).toHaveText(
      'Next: Nov 5, 2026',
    );

    const dividends = overviewSection(page, 'Dividends');
    const quietCard = dividends.locator('.fin-quiet-card');
    await expect(quietCard).toHaveText(
      'No dividendsAAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.',
    );
    // TradingView's quiet card (re-measured 2026-10-31, AAOI at 1916, both themes): radius 12,
    // padding 12 16 and a 44px illustration, #f9f9f9 in light and #131313 in dark.
    await expect(quietCard).toHaveCSS('border-radius', '12px');
    await expect(quietCard).toHaveCSS('padding', '12px 16px');
    await expect(quietCard).toHaveCSS('background-color', 'rgb(249, 249, 249)');
    await expect(quietCard.locator('svg')).toHaveCSS('width', '44px');
    const terminal = page.locator('.chart-terminal');
    await terminal.evaluate((node) => node.setAttribute('data-theme', 'dark'));
    await expect(quietCard).toHaveCSS('background-color', 'rgb(19, 19, 19)');
    await expect(quietCard).toHaveCSS('border-radius', '12px');
    await terminal.evaluate((node) => node.setAttribute('data-theme', 'light'));

    await expect(overviewCard(page, 'Debt level and coverage').locator('.fin-chip')).toHaveText([
      'Debt',
      'Free cash flow',
      'Cash & equivalents',
    ]);
    await expect(
      overviewCard(page, 'Financial position analysis').locator('svg.fin-chart'),
    ).toContainText('Short term');
  });

  test('a card toggle switches its own chart, and hover shows the column tooltip', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');

    const performance = overviewCard(page, 'Performance');
    const chart = performance.locator('svg.fin-chart');
    await expect(chart).toContainText('2021');

    await chart.locator('text', { hasText: '2025' }).hover();
    // The chart tooltip renders in the terminal root, outside the card.
    const tooltip = page.locator('.fin-tooltip');
    await expect(tooltip).toContainText('Revenue');
    await expect(tooltip).toContainText('455.71 M');
    await expect(tooltip).toContainText('−38.23 M');
    await expect(tooltip).toContainText('Net margin');
    await expect(tooltip).toContainText('−8.39%');
    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);

    await performance.getByRole('button', { name: 'Quarterly' }).click();
    await expect(performance.getByRole('button', { name: 'Quarterly' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(chart).toContainText("Q2 '26");
    await expect(chart).not.toContainText('2021');
    // Each card keeps its own mode.
    await expect(
      overviewCard(page, 'Valuation ratios').getByRole('button', { name: 'Annual' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  test('an Earnings card opens on Annual: the four newest years and the next, dated', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');

    const revenue = overviewCard(page, 'Revenue');
    const chart = revenue.locator('svg.fin-chart');
    // TradingView's axis rule over every point: tv-08's Quarterly axes, then the gallery's Annual,
    // the mode TradingView opens on.
    const axisLabels = (card: Locator) => card.locator('svg.fin-chart text[text-anchor="end"]');
    await revenue.getByRole('button', { name: 'Quarterly' }).click();
    await expect(chart).toContainText("Q3 '26");
    await expect(axisLabels(revenue)).toHaveText([
      /^280\.00\sM$/,
      /^210\.00\sM$/,
      /^140\.00\sM$/,
      /^70\.00\sM$/,
      '0.00',
    ]);
    await revenue.getByRole('button', { name: 'Annual' }).click();
    await expect(revenue.getByRole('button', { name: 'Annual' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(chart.locator('text', { hasText: /^20\d\d$/ })).toHaveText([
      '2022',
      '2023',
      '2024',
      '2025',
      '2026',
    ]);
    await expect(chart).toHaveAccessibleName(/^Revenue, annual, actual against estimate\. 2022: /);
    await expect(axisLabels(revenue)).toHaveText([
      /^1\.20\sB$/,
      /^900\.00\sM$/,
      /^600\.00\sM$/,
      /^300\.00\sM$/,
      '0.00',
    ]);

    await chart.locator('text', { hasText: '2025' }).hover();
    const tooltip = page.locator('.fin-tooltip');
    await expect(tooltip).toContainText('Feb 26, 2026');
    await expect(tooltip).toContainText('455.71 M');
    await expect(tooltip).toContainText('452.67 M');
    await expect(tooltip).toContainText('0.67%');
    // TradingView's Earnings list (re-measured 2026-10-27, both themes): 17px lines in #dbdbdb, the
    // unit 11/16 tracked 0.4px; four lines make an 80px box.
    await expect(tooltip).toHaveClass(/\bis-list\b/);
    await expect(tooltip).toHaveCSS('color', 'rgb(219, 219, 219)');
    await expect(tooltip).toHaveCSS('line-height', '17px');
    await expect(tooltip.locator('.fin-unit').first()).toHaveCSS('letter-spacing', '0.4px');
    expect((await tooltip.boundingBox())!.height).toBeCloseTo(80, 1);
    await chart.locator('text', { hasText: '2026' }).hover();
    await expect(tooltip).toContainText('Feb 25, 2027');
    await expect(tooltip).toContainText('1.05 B');

    // The other card keeps its own mode, and the EPS card its meta in both.
    const earnings = overviewCard(page, 'Earnings');
    await expect(earnings.getByRole('button', { name: 'Annual' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(earnings.locator('.fin-meta')).toHaveText('Next: Nov 5, 2026');
    await expect(axisLabels(earnings)).toHaveText(['1.20', '0.60', '0.00', '−0.60', '−1.20']);
    await earnings.getByRole('button', { name: 'Quarterly' }).click();
    await expect(earnings.locator('.fin-meta')).toHaveText('Next: Nov 5, 2026');
    await expect(axisLabels(earnings)).toHaveText(['0.16', '0.08', '0.00', '−0.08', '−0.16']);
  });

  test('before the quote document: Annual disabled, Quarterly dated as in Phase 3', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, readPrePhase4FinancialsFixture('aaoi')),
    });
    await openOverview(page, 'STOCK:AAOI');

    for (const title of ['Revenue', 'Earnings']) {
      const card = overviewCard(page, title);
      await expect(card.getByRole('button', { name: 'Annual' })).toBeDisabled();
      await expect(card.getByRole('button', { name: 'Quarterly' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
    // Only the latest reported quarter and the next one have a Date.
    const chart = overviewCard(page, 'Revenue').locator('svg.fin-chart');
    await expect(chart).toHaveAccessibleName(/ Q1 '26: Actual /);
    await expect(chart).toHaveAccessibleName(/ Q2 '26: Date Aug 6, 2026, Actual /);
    // The Earnings and Dividends tabs read TradingView's document: their chevrons stay. Segment
    // revenue needs the quote document.
    await expect(sectionChevrons(page)).toHaveText(LINKED_SECTIONS_WITHOUT_SEGMENTS);
    await expect(overviewSection(page, 'Segment revenue').locator('.fin-unavailable')).toHaveText(
      "TradingView data isn't available for this company right now.",
    );
  });

  test('a key-fact label and a section title open their tabs', async ({ page }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');

    // From the keyboard. The button unmounts with the Overview, so focus moves to the new tab.
    await overviewSection(page, 'Key facts')
      .getByRole('button', { name: 'Basic EPS (TTM)' })
      .press('Enter');
    await expect(sectionTab(page, 'Statements')).toHaveAttribute('aria-selected', 'true');
    await expect(sectionTab(page, 'Statements')).toBeFocused();

    await sectionTab(page, 'Overview').click();
    await financialsView(page)
      .getByRole('heading', { level: 2, name: 'Valuation' })
      .getByRole('button')
      .press(' ');
    await expect(sectionTab(page, 'Statistics')).toHaveAttribute('aria-selected', 'true');
    await expect(sectionTab(page, 'Statistics')).toBeFocused();

    await sectionTab(page, 'Overview').click();
    await overviewSection(page, 'Key facts')
      .getByRole('button', { name: 'Dividend yield (indicated)' })
      .click();
    await expect(sectionTab(page, 'Dividends')).toHaveAttribute('aria-selected', 'true');

    for (const [title, tab] of [
      ['Segment revenue', 'Segments'],
      ['Earnings', 'Earnings'],
      ['Dividends', 'Dividends'],
    ] as const) {
      await sectionTab(page, 'Overview').click();
      await financialsView(page)
        .getByRole('heading', { level: 2, name: title, exact: true })
        .getByRole('button')
        .click();
      await expect(sectionTab(page, tab)).toHaveAttribute('aria-selected', 'true');
    }
  });

  // TradingView's section title arrow (re-measured 2026-11-01 at 801, 1101 and 1916, both themes):
  // a 6 × 11 glyph centred in an 18 × 18 slot that starts where the text ends, on vertical-align
  // middle. Its height on the line follows the font's x-height, so only x is pinned.
  test("a section title's arrow is TradingView's glyph, right after the text", async ({ page }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    const link = financialsView(page)
      .getByRole('heading', { level: 2, name: 'Valuation' })
      .getByRole('button');
    await expect(link).toBeVisible();
    const read = await link.evaluate((button) => {
      const svg = button.querySelector('svg')!;
      const range = document.createRange();
      range.selectNodeContents(button.firstChild!);
      const text = range.getBoundingClientRect();
      const box = svg.getBoundingClientRect();
      const title = button.getBoundingClientRect();
      return {
        viewBox: svg.getAttribute('viewBox'),
        d: [...svg.querySelectorAll('path')].map((path) => path.getAttribute('d')),
        size: [box.width, box.height],
        slot: [
          Math.round((box.left - text.right) * 100) / 100,
          Math.round((title.right - box.right) * 100) / 100,
        ],
        verticalAlign: getComputedStyle(svg).verticalAlign,
        insideTitle: box.top >= title.top && box.bottom <= title.bottom,
        ink: getComputedStyle(svg).color === getComputedStyle(button).color,
      };
    });
    expect(read).toEqual({
      viewBox: '0 0 6 11',
      d: ['M1.6 10.96 0 9.66l3.26-3.7L0 2.26 1.6.96l4.4 5-4.4 5Z'],
      size: [6, 11],
      slot: [6, 6],
      verticalAlign: 'middle',
      insideTitle: true,
      ink: true,
    });
  });

  // TradingView (re-measured 2026-11-01, AAOI and SPY in-chart at 1101 and 1916): no text in the
  // view selects but the company About text, the content shows the arrow, buttons keep the arrow
  // and links take the pointer. The symbol search dialog is the app's, outside the view.
  test("the view selects no text and shows the arrow, as TradingView's; the search field types and selects", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    const style = (locator: Locator) =>
      locator.evaluate((element) => {
        const computed = getComputedStyle(element);
        return [computed.cursor, computed.userSelect];
      });

    const keyFacts = overviewSection(page, 'Key facts');
    await expect(keyFacts.locator('div.fin-fact-label').first()).toBeVisible();
    expect(await style(keyFacts.locator('div.fin-fact-label').first())).toEqual([
      'default',
      'none',
    ]);
    expect(await style(keyFacts.locator('.fin-fact-value').first())).toEqual(['default', 'none']);
    expect(await style(keyFacts.locator('.fin-about-text'))).toEqual(['default', 'text']);
    expect(await style(sectionTab(page, 'Statements'))).toEqual(['default', 'none']);
    expect(
      await style(keyFacts.getByRole('button', { name: 'Dividend yield (indicated)' })),
    ).toEqual(['pointer', 'none']);

    await sectionTab(page, 'Statements').click();
    const cell = financialsView(page).locator('.fin-table-body td.num').first();
    await expect(cell).toBeVisible();
    expect(await style(cell)).toEqual(['default', 'none']);
    expect(await style(financialsView(page).locator('.fin-table-body th.lead').first())).toEqual([
      'default',
      'none',
    ]);

    await financialsView(page).getByRole('button', { name: 'Search symbol' }).click();
    const input = page
      .getByRole('dialog', { name: 'Symbol search' })
      .getByRole('textbox', { name: 'Search symbols' });
    await expect(input).toBeVisible();
    const [cursor, userSelect] = await style(input);
    expect(cursor).toBe('text');
    expect(userSelect).not.toBe('none');
    await input.fill('AAPL');
    await input.evaluate((element: HTMLInputElement) => element.select());
    expect(
      await input.evaluate((element: HTMLInputElement) => [
        element.value,
        element.selectionStart,
        element.selectionEnd,
      ]),
    ).toEqual(['AAPL', 0, 4]);
  });

  // TradingView's ::selection (re-measured 2026-11-01, in-chart at 1916 and on the phone pages at
  // 402): #bbd9fb in light and #143a87 in dark behind text that keeps its ink. Scoped to the view,
  // so the page outside it keeps the browser's highlight.
  test("selected text paints on TradingView's selection fill and keeps its ink, in both themes", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    const read: Record<string, unknown> = {};
    for (const theme of ['light', 'dark'] as const) {
      await page.goto('/?symbol=STOCK:AAOI');
      await expect(page.locator('.wb-details')).toBeVisible();
      await setChartThemeThroughLayout(page, theme);
      await openMetricsRow(page, 'Financials');
      const about = overviewSection(page, 'Key facts').locator('.fin-about-text');
      await expect(about).toBeVisible();
      read[theme] = await about.evaluate((element) => {
        const selection = getComputedStyle(element, '::selection');
        const header = document.querySelector('header.chart-topbar .fin-header .fin-title')!;
        return {
          fill: selection.backgroundColor,
          keepsInk: selection.color === getComputedStyle(element).color,
          header: getComputedStyle(header, '::selection').backgroundColor,
          page: getComputedStyle(document.body, '::selection').backgroundColor,
        };
      });
    }
    expect(read).toEqual({
      light: {
        fill: 'rgb(187, 217, 251)',
        keepsInk: true,
        header: 'rgb(187, 217, 251)',
        page: 'rgba(0, 0, 0, 0)',
      },
      dark: {
        fill: 'rgb(20, 58, 135)',
        keepsInk: true,
        header: 'rgb(20, 58, 135)',
        page: 'rgba(0, 0, 0, 0)',
      },
    });
  });

  // TradingView (re-measured 2026-10-27 at 1301 and 1916): a donut's centre figure is black in light
  // and white in dark; the legend's total rule is #ebebeb in light and #2b2b2b in dark.
  test('a donut centre takes the strong ink and the total rule the edge tone, in both themes', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    const centre = overviewCard(page, 'Ownership').locator('.fin-donut-center');
    const total = overviewCard(page, 'Capital structure').locator('.fin-side-row.is-total');
    await expect(centre).toHaveCSS('fill', 'rgb(0, 0, 0)');
    await expect(total).toHaveCSS('border-top-color', 'rgb(235, 235, 235)');
    await page.locator('.chart-terminal').evaluate((terminal) => terminal.setAttribute('data-theme', 'dark'));
    await expect(centre).toHaveCSS('fill', 'rgb(255, 255, 255)');
    await expect(total).toHaveCSS('border-top-color', 'rgb(43, 43, 43)');
  });

  // TradingView's card toggle (AAOI and KO, re-measured 2026-10-27 at 1916): 14/18; the committed
  // and the hovered label black in light and white in dark on the fill, the resting label the body
  // ink (#b8b8b8 in dark). Each button holds a hidden 600 copy of its label, so it is the bold
  // label's width committed or not, and neither button moves when the committed one changes.
  test("the card toggle takes TradingView's inks, 18px line and fixed widths in both themes", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    const toggle = overviewCard(page, 'Valuation ratios');
    const committed = toggle.getByRole('button', { name: 'Annual' });
    const resting = toggle.getByRole('button', { name: 'Quarterly' });
    await expect(committed).toHaveAttribute('aria-pressed', 'true');
    await expect(committed).toHaveCSS('line-height', '18px');
    const terminal = page.locator('.chart-terminal');
    for (const [theme, ink, strong, fill] of [
      ['light', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)', 'rgb(242, 242, 242)'],
      ['dark', 'rgb(184, 184, 184)', 'rgb(255, 255, 255)', 'rgb(34, 34, 34)'],
    ] as const) {
      await terminal.evaluate((node, value) => node.setAttribute('data-theme', value), theme);
      await page.mouse.move(0, 0);
      await expect(committed).toHaveCSS('background-color', fill);
      await expect(committed).toHaveCSS('color', strong);
      await expect(resting).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(resting).toHaveCSS('color', ink);
      await resting.hover();
      await expect(resting).toHaveCSS('background-color', fill);
      await expect(resting).toHaveCSS('color', strong);
    }

    await page.mouse.move(0, 0);
    const sizer = resting.locator('.fin-toggle-sizer');
    await expect(sizer).toHaveCSS('font-weight', '600');
    await expect(sizer).toHaveCSS('visibility', 'hidden');
    await expect(sizer).toHaveCSS('height', '0px');
    const widthOf = (button: Locator) => button.evaluate((node) => node.getBoundingClientRect().width);
    const sizerWidth = await sizer.evaluate((node) => node.getBoundingClientRect().width);
    const before = [await widthOf(committed), await widthOf(resting)];
    // The resting Quarterly is its bold copy plus the 8px padding each side.
    expect(before[1]).toBeCloseTo(sizerWidth + 16, 1);
    await resting.click();
    await expect(resting).toHaveAttribute('aria-pressed', 'true');
    await expect(committed).toHaveAttribute('aria-pressed', 'false');
    expect(await widthOf(committed)).toBeCloseTo(before[0], 2);
    expect(await widthOf(resting)).toBeCloseTo(before[1], 2);
  });

  test('AAPL pays a dividend: the summary donut and the dividend history', async ({ page }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAPL');

    await expect(
      overviewSection(page, 'Key facts').locator('.fin-facts .fin-fact-value').nth(1),
    ).toHaveText('0.32%');

    const summary = overviewCard(page, 'Dividend summary');
    await expect(summary.locator('.fin-donut-center')).toHaveText('12.04%');
    // TradingView's series-coloured centre figure is 700 (KO, re-measured 2026-10-27).
    await expect(summary.locator('.fin-donut-center')).toHaveCSS('font-weight', '700');
    await expect(summary.locator('.fin-chip')).toHaveText([
      'Earnings retained',
      'Payout ratio (TTM)',
    ]);
    await expect(summary.locator('.fin-side-row > .value')).toHaveText([
      '0.31%',
      '0.27',
      'Aug 10, 2026',
      'Aug 13, 2026',
    ]);

    const history = overviewCard(page, 'Dividend history');
    await expect(history.locator('.fin-chip')).toHaveText([
      'Dividends per share (FY)',
      'Dividend yield (FY) %',
    ]);
    await expect(history.locator('rect.fin-mark')).toHaveCount(5);
    await expect(history.locator('circle.fin-point')).toHaveCount(5);
    // Annual only: no toggle.
    await expect(history.getByRole('group', { name: 'Period' })).toHaveCount(0);
  });

  test('JPM, a bank: card lines and the Financial health section line', async ({ page }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:JPM');

    // One card without a source keeps its head, without the toggle, beside its rendered sibling.
    const conversion = overviewCard(page, 'Revenue to profit conversion');
    await expect(conversion.locator('.fin-unavailable')).toHaveText(
      "Cost of goods sold and operating income aren't reported for this company.",
    );
    await expect(conversion.getByRole('group', { name: 'Period' })).toHaveCount(0);
    await expect(overviewCard(page, 'Performance').locator('svg.fin-chart')).toBeVisible();

    // Both cards not reported: one line under the head; Statements has JPM's balance sheet, so
    // the chevron stays.
    const health = overviewSection(page, 'Financial health');
    await expect(health.locator('.fin-unavailable')).toHaveText(
      "This company's balance sheet has no current/non-current split, and its debt and free cash flow can't be derived from its SEC statements.",
    );
    await expect(health.locator('.fin-card')).toHaveCount(0);
    await expect(health.getByRole('heading', { level: 2 }).getByRole('button')).toBeVisible();

    await expect(overviewCard(page, 'Dividend history').locator('.fin-unavailable')).toHaveText(
      "Dividends per share aren't tagged in this company's SEC statements.",
    );
    await expect(overviewCard(page, 'Dividend summary').locator('.fin-donut-center')).toHaveText(
      '25.70%',
    );
  });

  test('TSM, no SEC statements: the SEC cards read TradingView history, two show their lines', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:TSM');

    await expect(overviewCard(page, 'Valuation ratios').locator('circle.fin-point')).toHaveCount(5);
    await expect(overviewCard(page, 'Performance').locator('.fin-chip')).toHaveText([
      'Revenue',
      'Net income',
      'Net margin %',
    ]);
    await expect(
      overviewCard(page, 'Revenue to profit conversion').locator('.fin-unavailable'),
    ).toHaveText(
      "Operating expenses and operating income aren't in this company's TradingView figures.",
    );
    // TradingView stores cash as a current figure only: no Cash series, no chip.
    await expect(overviewCard(page, 'Debt level and coverage').locator('.fin-chip')).toHaveText([
      'Debt',
      'Free cash flow',
    ]);
    await expect(
      overviewCard(page, 'Financial position analysis').locator('.fin-unavailable'),
    ).toHaveText("This company's TradingView figures have no current/non-current split.");
    await expect(overviewCard(page, 'Dividend history').locator('rect.fin-mark')).toHaveCount(5);
    // Every built tab has TradingView's data: the chevrons stay.
    await expect(sectionChevrons(page)).toHaveText(LINKED_SECTIONS);
  });

  test("GOOGL, one share class: the SEC per-share cards say why they're empty", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:GOOGL');

    await expect(overviewCard(page, 'Valuation ratios').locator('.fin-unavailable')).toHaveText(
      "SEC statements report one share count for the company, so ratios aren't computed for this share class.",
    );
    await expect(overviewCard(page, 'Dividend history').locator('.fin-unavailable')).toHaveText(
      'SEC statements report dividends per share for the company, not for this share class.',
    );
    await expect(overviewCard(page, 'Summary').locator('.fin-donut-center')).toHaveText('4.28 T');
  });

  test('MNST, split after its last 10-Q: Valuation ratios says so', async ({ page }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:MNST');

    await expect(overviewCard(page, 'Valuation ratios').locator('.fin-unavailable')).toHaveText(
      "SEC filings through Q2 '26 predate a 2-for-1 split. Ratios return with the next filing.",
    );
    // MNST pays no dividend, so Dividend history is not drawn; its split line is unit-tested.
    await expect(overviewCard(page, 'Dividend history')).toHaveCount(0);
    // No toggle on a card with nothing to switch; Summary beside it renders.
    await expect(overviewCard(page, 'Valuation ratios').getByRole('button')).toHaveCount(0);
    await expect(overviewCard(page, 'Summary').locator('.fin-donut-center')).toBeVisible();
    await expect(
      overviewSection(page, 'Key facts').locator('.fin-section-head > .fin-meta'),
    ).toHaveText('Price as of Oct 9, 2026');
  });

  test('without a lake close the page is priced at the TradingView capture, with no date', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(route, {
          ...(readFinancialsFixture('aapl') as Record<string, unknown>),
          sections: { statements: 'ready', tradingview: 'ready', prices: 'failed' },
          prices: null,
        }),
    });
    await openOverview(page, 'STOCK:AAPL');

    const keyFacts = overviewSection(page, 'Key facts');
    await expect(keyFacts.locator('.fin-fact-value').first()).not.toHaveText('—');
    await expect(keyFacts.locator('.fin-section-head > .fin-meta')).toHaveCount(0);
  });

  test('TradingView pending: its sections are skeletons while the SEC sections render, then fill', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: createFinancialsSequence([
        // Pending twice: the skeletons hold through two polls (about 4 s).
        { body: readPendingFinancialsFixture('aaoi', 'tradingview') },
        { body: readPendingFinancialsFixture('aaoi', 'tradingview') },
        { body: readFinancialsFixture('aaoi') },
      ]),
    });
    await openOverview(page, 'STOCK:AAOI');

    await expect(
      financialsView(page).getByRole('status').filter({ hasText: 'Loading key facts' }),
    ).toBeVisible();
    await expect(loadingSection(page, 'Valuation')).toBeVisible();
    await expect(loadingSection(page, 'Earnings')).toBeVisible();
    await expect(loadingSection(page, 'Dividends')).toBeVisible();
    await expect(overviewCard(page, 'Performance').locator('svg.fin-chart')).toBeVisible();

    await expect(overviewSection(page, 'Key facts').locator('.fin-fact-value').first()).toHaveText(
      '8.99 BUSD',
      { timeout: 10_000 },
    );
    await expect(financialsView(page).locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(overviewCard(page, 'Earnings').locator('.fin-meta')).toHaveText(
      'Next: Nov 5, 2026',
    );
  });

  test('a stale copy with TradingView pending shows its lines, never a skeleton', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(route, readPendingFinancialsFixture('aaoi', 'tradingview'), {
          'x-financials-stale': '1',
        }),
    });
    await openOverview(page, 'STOCK:AAOI');

    const copy = "TradingView data isn't available for this company right now.";
    await expect(overviewSection(page, 'Key facts').locator('.fin-unavailable')).toHaveText(copy);
    await expect(overviewSection(page, 'Earnings').locator('.fin-unavailable')).toHaveText(copy);
    // The Earnings and Dividends tabs would be empty too: no chevron. Segments reads the quote
    // document, which is stored.
    await expect(sectionChevrons(page)).toHaveText([
      'Valuation',
      'Growth and Profitability',
      'Segment revenue',
      'Financial health',
    ]);
    await expect(overviewCard(page, 'Summary').locator('.fin-unavailable')).toHaveText(copy);
    await expect(overviewCard(page, 'Valuation ratios').locator('circle.fin-point')).toHaveCount(5);
    await expect(financialsView(page).locator('[aria-busy="true"]')).toHaveCount(0);
  });

  test('a revision 1 document: Dividend history loads while it is rebuilt, then fills', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: createFinancialsSequence([
        // Refreshing twice: the skeleton holds through two polls (about 4 s).
        { body: readRevisionOneAapl(true) },
        { body: readRevisionOneAapl(true) },
        { body: readFinancialsFixture('aapl') },
      ]),
    });
    await openOverview(page, 'STOCK:AAPL');

    await expect(loadingSection(page, 'Dividends')).toBeVisible();
    await expect(overviewCard(page, 'Performance').locator('svg.fin-chart')).toBeVisible();
    await expect(overviewCard(page, 'Dividend history').locator('rect.fin-mark')).toHaveCount(5, {
      timeout: 10_000,
    });
  });

  test('a revision 1 document not being rebuilt says Dividend history is not available yet', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, readRevisionOneAapl(false)),
    });
    await openOverview(page, 'STOCK:AAPL');

    await expect(overviewCard(page, 'Dividend history').locator('.fin-unavailable')).toHaveText(
      "Dividend history isn't available for this company yet.",
    );
    await expect(overviewCard(page, 'Dividend summary').locator('.fin-donut-center')).toHaveText(
      '12.04%',
    );
  });

  test('the long page scrolls inside the view and never grows the stage', async ({ page }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    await expect(
      overviewCard(page, 'Financial position analysis').locator('svg.fin-chart'),
    ).toBeVisible();

    const layout = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('.fin-scroll')!;
      scroller.scrollTop = scroller.scrollHeight;
      return {
        stageBottom: document.querySelector('.chart-stage')!.getBoundingClientRect().bottom,
        windowHeight: window.innerHeight,
        scrollable: scroller.scrollHeight > scroller.clientHeight,
        scrollTop: scroller.scrollTop,
      };
    });
    expect(layout.stageBottom).toBeLessThanOrEqual(layout.windowHeight);
    expect(layout.scrollable).toBe(true);
    expect(layout.scrollTop).toBeGreaterThan(0);
  });

  test('a narrow analysis area stacks the cards in one column', async ({ page }) => {
    // 1100px of window leaves a 750px analysis area beside the widget bar (under 958).
    await page.setViewportSize({ width: 1100, height: 900 });
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');

    const summaryBox = await overviewCard(page, 'Summary').boundingBox();
    const ratiosBox = await overviewCard(page, 'Valuation ratios').boundingBox();
    expect(summaryBox && ratiosBox).toBeTruthy();
    expect(ratiosBox!.y).toBeGreaterThan(summaryBox!.y + summaryBox!.height);
    expect(Math.round(ratiosBox!.x)).toBe(Math.round(summaryBox!.x));
    // Two facts per row.
    const facts = overviewSection(page, 'Key facts').locator('.fin-facts > div');
    const [first, second, third] = await Promise.all(
      [0, 1, 2].map((index) => facts.nth(index).boundingBox()),
    );
    expect(Math.round(second!.y)).toBe(Math.round(first!.y));
    expect(third!.y).toBeGreaterThan(first!.y);
  });

  // TradingView's Key facts breakpoint classes (re-measured 2026-10-31, AAOI and KO, at areas 547,
  // 548, 957 and 958): four per row from 958, the label 16/24 over the value 20/30; under 958 two
  // per row, the label 14/18 over the value 18/28, so an item is 46 tall and the Website link 28
  // with its glyph 6 under the link's top (7 on the 30 line); under 548 one per row. About keeps
  // its 16/24 label. A label is one line at every area, cut with an ellipsis (re-measured
  // 2026-11-01: at 958 "Dividend yield (indic…" in 175.5 of 193.5, the chevron after it). The cards
  // beside them take one column under 958, and Capital structure stacks its waterfall at the card's
  // width over the legend, 12 under it, under 548. Under 958 the donut cards stack too
  // (re-measured 2026-11-01, AAOI and KO, at areas 451, 547, 548, 957 and 958): Ownership's donut
  // centred 32 under the card's top, its list 12 under it across the card (the first row's text at
  // 207, the card 252 tall); from 958 the list sits right after the donut's 200 column. The widget
  // bar column takes 350px of a desktop window.
  test("Key facts, the card columns and Capital structure step where TradingView's in-chart view does", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    const keyFacts = overviewSection(page, 'Key facts');
    await expect(keyFacts.getByRole('link', { name: 'ao-inc.com' })).toBeVisible();
    const narrow = { label: '14px/18px', value: '18px/28px', item: 46, link: 28, glyph: 6 };
    const stacked = { cards: 1, capital: { isStacked: true, isFullWidth: true, gap: 12 } };
    const beside = { isStacked: false, isFullWidth: false, gap: null };
    const ownershipStacked = { donutTop: 32, isDonutCentred: true, legend: [0, 204], height: 252 };
    const areas = [
      { windowWidth: 897, areaWidth: 547, columns: 1, ...narrow, ...stacked, ownership: ownershipStacked },
      { windowWidth: 898, areaWidth: 548, columns: 2, ...narrow, cards: 1, capital: beside, ownership: ownershipStacked },
      { windowWidth: 1307, areaWidth: 957, columns: 2, ...narrow, cards: 1, capital: beside, ownership: ownershipStacked },
      {
        windowWidth: 1308,
        areaWidth: 958,
        columns: 4,
        label: '16px/24px',
        value: '20px/30px',
        item: 54,
        link: 30,
        glyph: 7,
        cards: 2,
        capital: beside,
        ownership: { donutTop: 32, isDonutCentred: false, legend: [200, 64], height: 192 },
      },
    ];
    const ownershipCard = overviewCard(page, 'Ownership');
    const capitalSplit = overviewCard(page, 'Capital structure').locator('.fin-chart-split');
    for (const { windowWidth, areaWidth, ...expected } of areas) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
      const read: Record<string, unknown> = await keyFacts.locator('.fin-facts').evaluate((grid) => {
        const items = [...grid.children];
        const type = (node: Element) => {
          const style = getComputedStyle(node);
          return `${style.fontSize}/${style.lineHeight}`;
        };
        const link = grid.querySelector('.fin-ext-link')!;
        const linkBox = link.getBoundingClientRect();
        return {
          columns: new Set(items.map((item) => Math.round(item.getBoundingClientRect().x))).size,
          label: type(items[0].firstElementChild!),
          value: type(items[0].lastElementChild!),
          // The Website item: its label stays on one line at every area.
          item: link.parentElement!.parentElement!.getBoundingClientRect().height,
          link: linkBox.height,
          glyph: link.querySelector('svg')!.getBoundingClientRect().y - linkBox.y,
        };
      });
      read.cards = await keyFacts
        .locator('.fin-cards')
        .evaluate(
          (cards) =>
            new Set([...cards.children].map((card) => Math.round(card.getBoundingClientRect().x))).size,
        );
      read.capital = await capitalSplit.evaluate((split) => {
        const plot = split.querySelector('svg.fin-chart')!.getBoundingClientRect();
        const legend = split.querySelector('.fin-side-legend')!.getBoundingClientRect();
        const width = split.getBoundingClientRect().width;
        const isStacked = legend.top >= plot.bottom;
        return {
          isStacked,
          isFullWidth: Math.round(plot.width) === Math.round(width) && Math.round(legend.width) === Math.round(width),
          gap: isStacked ? Math.round(legend.top - plot.bottom) : null,
        };
      });
      read.ownership = await ownershipCard.evaluate((card) => {
        const box = card.getBoundingClientRect();
        const donut = card.querySelector('svg.fin-donut')!.getBoundingClientRect();
        const legend = card.querySelector('.fin-side-legend')!.getBoundingClientRect();
        return {
          donutTop: donut.top - box.top,
          isDonutCentred: Math.abs(donut.left + donut.width / 2 - (box.left + box.width / 2)) < 0.5,
          legend: [legend.left - box.left, legend.top - box.top],
          height: box.height,
        };
      });
      expect(read, `area ${areaWidth}`).toEqual(expected);
      // Every fact label is one line: the long ones end in an ellipsis.
      const labels = await keyFacts.locator('.fin-facts .fin-fact-label').evaluateAll((nodes) =>
        nodes.map((label) => {
          const text = label.querySelector('.fin-fact-label-text') ?? label;
          return {
            isOneLine: label.getBoundingClientRect().height === parseFloat(getComputedStyle(label).lineHeight),
            isCut: text.scrollWidth > text.clientWidth,
            ellipsis: getComputedStyle(text).textOverflow,
          };
        }),
      );
      expect(labels.every((label) => label.isOneLine && label.ellipsis === 'ellipsis'), `area ${areaWidth}`).toBe(true);
      // Which labels are cut depends on the platform's font, except at 958, where the 193.5
      // column cuts the long ones in any font (175.5 + the chevron on macOS).
      if (areaWidth === 958) expect(labels.some((label) => label.isCut), `area ${areaWidth}`).toBe(true);
      await expect(keyFacts.locator('.fin-about .fin-fact-label')).toHaveCSS('font-size', '16px');
      await expect(keyFacts.locator('.fin-about .fin-fact-label')).toHaveCSS('line-height', '24px');
    }
  });

  // Under 958 TradingView stacks Summary and the Dividend summary as it does Ownership (re-measured
  // 2026-11-01, AAOI and KO, at areas 451, 547, 548, 957 and 958): the donut centred 32 under the
  // card's top, its chips in one row centred under it (8 under Summary's 160 donut, 16 under the
  // Dividend summary's 120), then the list across the card, 12 under the chips (20 in the Dividend
  // summary); Summary is 276 tall, the Dividend summary 300. From 958 the list sits beside the
  // donut, after its 200 column. A section's description is 14/18 under 958 and 16/24 from it.
  test("Summary and the Dividend summary stack under a 958 area, as TradingView's", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAPL');
    const summary = overviewCard(page, 'Summary');
    const dividendSummary = overviewCard(page, 'Dividend summary');
    await expect(dividendSummary.locator('svg.fin-donut')).toBeVisible();
    const stacked = (chipsUnderDonut: number, listUnderChips: number, height: number) => ({
      donutTop: 32,
      isDonutCentred: true,
      chipsUnderDonut,
      isOneChipRow: true,
      isChipRowCentred: true,
      listUnderChips,
      isListAcross: true,
      height,
    });
    const areas = [
      { windowWidth: 801, areaWidth: 451 },
      { windowWidth: 897, areaWidth: 547 },
      { windowWidth: 1307, areaWidth: 957 },
      { windowWidth: 1308, areaWidth: 958 },
    ];
    for (const { windowWidth, areaWidth } of areas) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
      const readCard = (card: Locator) =>
        card.evaluate((cardElement) => {
          const box = cardElement.getBoundingClientRect();
          const donut = cardElement.querySelector('svg.fin-donut')!.getBoundingClientRect();
          const chips = [...cardElement.querySelector('.fin-legend')!.children].map((chip) =>
            chip.getBoundingClientRect(),
          );
          const list = cardElement.querySelector('.fin-side-legend')!.getBoundingClientRect();
          const centre = box.left + box.width / 2;
          const chipsLeft = Math.min(...chips.map((chip) => chip.left));
          const chipsRight = Math.max(...chips.map((chip) => chip.right));
          const chipsBottom = Math.max(...chips.map((chip) => chip.bottom));
          return {
            donutTop: donut.top - box.top,
            isDonutCentred: Math.abs(donut.left + donut.width / 2 - centre) < 0.5,
            chipsUnderDonut: Math.round(chips[0].top - donut.bottom),
            isOneChipRow: chips.every((chip) => chip.top === chips[0].top),
            isChipRowCentred: Math.abs((chipsLeft + chipsRight) / 2 - centre) < 0.5,
            listUnderChips: Math.round(list.top - chipsBottom),
            isListAcross: list.left === box.left && list.width === box.width,
            listLeft: list.left - box.left,
            height: Math.round(box.height),
          };
        });
      const [summaryRead, dividendRead] = await Promise.all([readCard(summary), readCard(dividendSummary)]);
      if (areaWidth < 958) {
        expect(summaryRead, `Summary, area ${areaWidth}`).toMatchObject(stacked(8, 12, 276));
        expect(dividendRead, `Dividend summary, area ${areaWidth}`).toMatchObject(stacked(16, 20, 300));
      } else {
        for (const read of [summaryRead, dividendRead]) {
          expect(read, `area ${areaWidth}`).toMatchObject({ isDonutCentred: false, listLeft: 200 });
        }
      }
      const descriptions = await financialsView(page)
        .locator('.fin-sub')
        .evaluateAll((nodes) =>
          nodes.map((node) => `${getComputedStyle(node).fontSize}/${getComputedStyle(node).lineHeight}`),
        );
      expect(descriptions.length, `area ${areaWidth}`).toBeGreaterThan(0);
      expect(new Set(descriptions), `area ${areaWidth}`).toEqual(
        new Set([areaWidth < 958 ? '14px/18px' : '16px/24px']),
      );
    }
  });

  // TradingView's in-chart rule (DESIGN.md § Financials view, Layout), a container query on its
  // analysis area: five columns under 548 and at 958-1213, eight at 548-957 and from 1214. The
  // widget bar column takes 350px of a desktop window.
  test("Revenue to profit conversion folds where TradingView's in-chart view does", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    const chart = overviewCard(page, 'Revenue to profit conversion').locator('svg.fin-chart');
    const FIVE = ['Revenue', 'COGS', 'Gross profit', 'Expenses & adjustments', 'Net income'];
    const EIGHT = [
      'Revenue',
      'COGS',
      'Gross profit',
      'Op expenses',
      'Op income',
      'Non-Op income/expenses',
      'Taxes & Other',
      'Net income',
    ];
    const areas = [
      { windowWidth: 801, areaWidth: 451, steps: FIVE },
      { windowWidth: 1101, areaWidth: 751, steps: EIGHT },
      { windowWidth: 1307, areaWidth: 957, steps: EIGHT },
      { windowWidth: 1308, areaWidth: 958, steps: FIVE },
      { windowWidth: 1563, areaWidth: 1213, steps: FIVE },
      { windowWidth: 1564, areaWidth: 1214, steps: EIGHT },
    ];
    for (const { windowWidth, areaWidth, steps } of areas) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
      // One label per column, and the accessible name lists the steps in order with their figures.
      await expect(chart.locator('text.is-category')).toHaveCount(steps.length);
      await expect(chart).toHaveAttribute(
        'aria-label',
        new RegExp(
          `^Revenue to profit conversion, 2025\\. ${steps.map((step) => `${step} [^,]+`).join(', ')}$`,
        ),
      );
    }
  });

  // TradingView's card type (DESIGN.md § Financials view, Type): the y labels track 0.4px and set
  // the axis column as rendered; the x and category labels keep the font's own spacing, and a
  // category label wraps inside its column less 2px a side.
  test('card y labels track 0.4 and set their column; x labels wrap inside 2px a side', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    await page.evaluate(() => document.fonts.ready);
    const performance = overviewCard(page, 'Performance').locator('svg.fin-chart');
    await expect(performance.locator('rect.fin-mark').first()).toBeVisible();
    const axis = await performance.evaluate((svg) => {
      const width = (svg as SVGSVGElement).viewBox.baseVal.width;
      const plotRight = Math.max(
        ...[...svg.querySelectorAll('rect.fin-grid, rect.fin-baseline')].map(
          (rule) => Number(rule.getAttribute('x')) + Number(rule.getAttribute('width')),
        ),
      );
      const values = [...svg.querySelectorAll('text.is-value')].filter(
        (text) => Number(text.getAttribute('x')) === width,
      ) as SVGTextElement[];
      const years = [...svg.querySelectorAll('text[text-anchor="middle"]')];
      const widest = Math.max(...values.map((text) => text.getComputedTextLength()));
      return {
        valueTracking: [...new Set(values.map((text) => getComputedStyle(text).letterSpacing))],
        yearTracking: [...new Set(years.map((text) => getComputedStyle(text).letterSpacing))],
        column: width - 16 - plotRight,
        widest: Math.ceil(widest * 64 - 1e-4) / 64,
      };
    });
    expect(axis.valueTracking).toEqual(['0.4px']);
    expect(axis.yearTracking).toEqual(['normal']);
    // The label column is rounded up to a layout unit; the grid's end is written to two decimals.
    expect(Math.abs(axis.column - axis.widest)).toBeLessThanOrEqual(0.005);

    // At a 451 area "Expenses & adjustments" breaks inside its 2px insets, in any font.
    await page.setViewportSize({ width: 801, height: 1038 });
    const conversion = overviewCard(page, 'Revenue to profit conversion').locator('svg.fin-chart');
    await expect(conversion.locator('text.is-category')).toHaveCount(5);
    await expect
      .poll(() =>
        conversion.evaluate((svg) => {
          const plot = [...svg.querySelectorAll('rect.fin-grid, rect.fin-baseline')].map((rule) => [
            Number(rule.getAttribute('x')),
            Number(rule.getAttribute('x')) + Number(rule.getAttribute('width')),
          ])[0];
          const pitch = (plot[1] - plot[0]) / 5;
          return [...svg.querySelectorAll('text.is-category')].every((text) => {
            const lines = text.querySelectorAll('tspan').length
              ? ([...text.querySelectorAll('tspan')] as SVGTextContentElement[])
              : [text as SVGTextContentElement];
            return lines.every(
              (line) =>
                getComputedStyle(line).letterSpacing === 'normal' &&
                (line.getComputedTextLength() <= pitch - 4 || line.textContent!.length === 1),
            );
          });
        }),
      )
      .toBe(true);
  });

  // TradingView's in-chart bar spacing (DESIGN.md § Financials view, Layout): the column gap and
  // the spacer floor follow the analysis area, 24 and 1 at 300-701, 32 and 2 at 702-957, 48 and 2
  // from 958. Each card's bars are checked against Chromium's layout of TradingView's columns
  // (`layoutBarColumns`) on its own plot, the label columns rounded up to a layout unit.
  test("grouped bars take TradingView's in-chart gap for the analysis area", async ({ page }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    const cards = [
      { title: 'Performance', seriesCount: 2, isAbutting: false },
      { title: 'Debt level and coverage', seriesCount: 3, isAbutting: false },
      { title: 'Financial position analysis', seriesCount: 2, isAbutting: true },
    ];
    const areas = [
      { windowWidth: 801, areaWidth: 451, gap: 24, floor: 1 },
      { windowWidth: 1051, areaWidth: 701, gap: 24, floor: 1 },
      { windowWidth: 1052, areaWidth: 702, gap: 32, floor: 2 },
      { windowWidth: 1101, areaWidth: 751, gap: 32, floor: 2 },
      { windowWidth: 1307, areaWidth: 957, gap: 32, floor: 2 },
      { windowWidth: 1308, areaWidth: 958, gap: 48, floor: 2 },
    ];
    /** The plot box, its widest left and right y labels, its column count and each bar's edges. */
    const readBars = (title: string) =>
      overviewCard(page, title)
        .locator('svg.fin-chart')
        .evaluate((svg) => {
          const boxWidth = svg.getBoundingClientRect().width;
          const widest = (isLeft: boolean) =>
            Math.max(
              0,
              ...Array.from(svg.querySelectorAll<SVGTextElement>('text.is-value'))
                .filter((text) => Number(text.getAttribute('x')) < boxWidth / 2 === isLeft)
                .map((text) => text.getComputedTextLength()),
            );
          const boxes = Array.from(svg.querySelectorAll<SVGRectElement>('rect.fin-mark'), (mark) =>
            mark.getBBox(),
          );
          return {
            boxWidth,
            leftLabel: widest(true),
            rightLabel: widest(false),
            columnCount: svg.querySelectorAll('text[text-anchor="middle"]').length,
            edges: boxes.map((box) => ({ left: box.x, right: box.x + box.width })),
          };
        });
    for (const { windowWidth, areaWidth, gap, floor } of areas) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
      for (const { title, seriesCount, isAbutting } of cards) {
        await overviewCard(page, title).scrollIntoViewIfNeeded();
        // How far the drawn bars stand from TradingView's: the area's gap as padding, spacers 4
        // shrinking to the floor (none when abutting), bars 80 shrinking to 3 or centred, every
        // width a layout unit; each edge then on a whole pixel, as Chromium paints the bar boxes.
        expect(resolveBarColumnOptions(gap, 'content', 1, isAbutting).spacerFloor).toBe(
          isAbutting ? 0 : floor,
        );
        await expect
          .poll(async () => {
            const { boxWidth, leftLabel, rightLabel, columnCount, edges } = await readBars(title);
            const plotLeft = leftLabel > 0 ? ceilToLayoutUnit(leftLabel, 1) + 16 : 0;
            const plotWidth = boxWidth - 16 - ceilToLayoutUnit(rightLabel, 1) - plotLeft;
            const expected = layoutBarColumns(
              plotWidth,
              columnCount,
              seriesCount,
              resolveBarColumnOptions(gap, 'content', 1, isAbutting),
            ).flatMap((column) =>
              column.bars.map((bar) => ({
                left: Math.round(plotLeft + bar.x),
                right: Math.round(plotLeft + bar.x + bar.width),
              })),
            );
            return Math.max(
              ...edges.map(({ left, right }) => {
                const centre = (left + right) / 2;
                const match = expected.find((bar) => bar.left <= centre && centre <= bar.right);
                return match
                  ? Math.max(Math.abs(left - match.left), Math.abs(right - match.right))
                  : Number.POSITIVE_INFINITY;
              }),
            );
          }, `${title} at a ${areaWidth}px area`)
          .toBeLessThanOrEqual(0.02);
      }
    }
    // At 451 the bars are TradingView's size, no longer the desktop rule's 1px: TradingView's
    // 14.61 paints 14 or 15 pixels wide.
    await page.setViewportSize({ width: 801, height: 1038 });
    await overviewCard(page, 'Performance').scrollIntoViewIfNeeded();
    await expect
      .poll(async () =>
        Math.min(...(await readBars('Performance')).edges.map(({ left, right }) => right - left)),
      )
      .toBeGreaterThanOrEqual(14);
  });

  // TradingView's DetailsChart (AAOI and KO, re-measured 2026-11-01): values map onto its 129px
  // pane between the outer rules (value rows 8 / 40.25 / 72.5 / 104.75 / 137), and a card's y
  // labels are 16px HTML line boxes from 8 above their row, each text's baseline where this
  // window's line box puts it (re-measured 2026-11-07). A card bolds its zero rule and 0.00 where
  // TradingView's float arithmetic lands that rule on exactly 0 (re-measured 2026-11-06): AAOI's
  // Quarterly EPS (−0.16 … 0.16, a step of 0.08) bolds its middle rule, its Annual EPS (−1.20 …
  // 1.20, a step of 0.6000000000000001) keeps five grid rules and a regular 0.00. Its rules are
  // centred on its rule boxes (7.5 / 40 / 72.5 / 105 / 137.5), and its bar boxes paint on whole
  // pixels: Performance's bars start on row 105 (the 104.75 zero row, rounded half up).
  test("cards draw on TradingView's value and label rows; the EPS card bolds zero only on an exact 0", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');
    const readFrame = async (title: string) => {
      const chart = overviewCard(page, title).locator('svg.fin-chart');
      const labelRows = [...new Set(await readLabelBoxTops(chart, 'text.is-value', 16))].sort(
        (a, b) => a - b,
      );
      const frame = await chart.evaluate((svg) => ({
        // The baseline's 1px box: its top row at a pixel ratio of 1.
        baselines: Array.from(svg.querySelectorAll('rect.fin-baseline'), (rule) =>
          Number(rule.getAttribute('y')),
        ),
        boldLabels: Array.from(svg.querySelectorAll('text.is-zero'), (text) => text.textContent),
        // Each bar's square end: its clip rect's (BarMark) edge away from the rounded end.
        barStarts: [
          ...new Set(
            Array.from(svg.querySelectorAll('rect.fin-mark'), (mark) => {
              const clipId = mark.getAttribute('clip-path')?.slice(5, -1);
              const clip = clipId && svg.querySelector(`[id="${clipId}"] rect`);
              const y = Number(mark.getAttribute('y'));
              if (!clip) return y + Number(mark.getAttribute('height'));
              const top = Number(clip.getAttribute('y'));
              return y < top ? top : top + Number(clip.getAttribute('height'));
            }),
          ),
        ],
      }));
      return { labelRows, ...frame };
    };
    // The label boxes' tops: 8 above each value row.
    const cardLabelRows = [0, 32.25, 64.5, 96.75, 129];
    await overviewCard(page, 'Performance').scrollIntoViewIfNeeded();
    await expect(overviewCard(page, 'Performance').locator('rect.fin-mark').first()).toBeVisible();
    // Performance: zero on the value axis' 4th row, bars of both signs start on it.
    expect(await readFrame('Performance')).toEqual({
      labelRows: cardLabelRows,
      baselines: [105],
      boldLabels: ['0.00'],
      barStarts: [105],
    });
    for (const title of ['Revenue', 'Earnings']) {
      await overviewCard(page, title).scrollIntoViewIfNeeded();
      await expect(overviewCard(page, title).locator('circle.fin-ring').first()).toBeVisible();
    }
    expect(await readFrame('Revenue')).toEqual({
      labelRows: cardLabelRows,
      baselines: [137],
      boldLabels: ['0.00'],
      barStarts: [],
    });
    // Annual (the card's default): 6 × 0.1 leaves float noise on the middle rule, plain.
    expect(await readFrame('Earnings')).toEqual({
      labelRows: cardLabelRows,
      baselines: [],
      boldLabels: [],
      barStarts: [],
    });
    await overviewCard(page, 'Earnings')
      .getByRole('button', { name: 'Quarterly', exact: true })
      .click();
    await expect(
      overviewCard(page, 'Earnings').locator('text.is-value').filter({ hasText: '0.16' }).first(),
    ).toBeVisible();
    // Quarterly: the middle rule is exactly 0.
    expect(await readFrame('Earnings')).toEqual({
      labelRows: cardLabelRows,
      baselines: [72],
      boldLabels: ['0.00'],
      barStarts: [],
    });
  });

  test('About: Show more expands the text, Show less 8px under it collapses it', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');

    const about = overviewSection(page, 'Key facts').locator('.fin-about');
    const text = about.locator('.fin-about-text');
    const showMore = about.getByRole('button', { name: 'Show more' });
    const textId = await text.getAttribute('id');
    expect(textId).toBeTruthy();
    await expect(showMore).toHaveAttribute('aria-controls', textId!);
    // Collapsed to three 24px lines by height.
    expect((await text.boundingBox())!.height).toBe(72);

    // From the keyboard: the same button stays focused and reads Show less.
    await showMore.focus();
    await page.keyboard.press('Enter');
    const showLess = about.getByRole('button', { name: 'Show less' });
    await expect(showLess).toHaveAttribute('aria-expanded', 'true');
    await expect(showLess).toBeFocused();
    const textBox = (await text.boundingBox())!;
    expect(textBox.height).toBeGreaterThan(72);
    const lessBox = (await showLess.boundingBox())!;
    expect(Math.round(lessBox.y - (textBox.y + textBox.height))).toBe(8);

    await showLess.click();
    await expect(about.getByRole('button', { name: 'Show more' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect((await text.boundingBox())!.height).toBe(72);
  });

  // TradingView's About width by analysis area (re-measured 2026-11-08, AAOI, each step 1px either
  // side): the content's width under 958, then 632, 592 (1214), 664 (1374), 828 (1854) and 1148
  // (2494). A desktop window's area is the window less 350.
  test("About takes TradingView's width for the analysis area", async ({ page }) => {
    await installFinancialsMocks(page);
    await page.setViewportSize({ width: 1307, height: 900 });
    await openOverview(page, 'STOCK:AAOI');
    const about = overviewSection(page, 'Key facts').locator('.fin-about');
    await expect(about.locator('.fin-about-text')).toBeVisible();
    for (const [window, width] of [
      [1307, 917],
      [1308, 632],
      [1563, 632],
      [1564, 592],
      [1723, 592],
      [1724, 664],
      [2203, 664],
      [2204, 828],
      [2843, 828],
      [2844, 1148],
      [801, 411],
    ] as const) {
      await page.setViewportSize({ width: window, height: 900 });
      await expect
        .poll(async () => (await about.boundingBox())!.width, { message: `window ${window}` })
        .toBe(width);
    }
  });

  test('About that fits in three lines has no Show more', async ({ page }) => {
    const body = readFinancialsFixture('aaoi') as FixtureBody & {
      quote: { profile: Record<string, unknown> };
    };
    const quote = { ...body.quote, profile: { ...body.quote.profile, about: 'A short text.' } };
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, { ...body, quote }),
    });
    await openOverview(page, 'STOCK:AAOI');

    const about = overviewSection(page, 'Key facts').locator('.fin-about');
    await expect(about.locator('.fin-about-text')).toHaveText('A short text.');
    await expect(about.getByRole('button')).toHaveCount(0);
  });

  test('About: a control dropped under focus hands focus to the text, with no ring', async ({
    page,
  }) => {
    // Three lines or fewer at About's 890px (a 1280px window's 930 area: the content's width),
    // more in a 451px analysis area (801).
    const aboutText =
      'Example Optics designs lasers and optical modules for cable networks and data centres. ' +
      'This stand-in is long enough to pass three lines in a narrow analysis area and short ' +
      'enough to fit them at full width.';
    const body = readFinancialsFixture('aaoi') as FixtureBody & {
      quote: { profile: Record<string, unknown> };
    };
    const quote = { ...body.quote, profile: { ...body.quote.profile, about: aboutText } };
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, { ...body, quote }),
    });
    await page.setViewportSize({ width: 801, height: 900 });
    await openOverview(page, 'STOCK:AAOI');

    const about = overviewSection(page, 'Key facts').locator('.fin-about');
    const text = about.locator('.fin-about-text');
    const showMore = about.getByRole('button', { name: 'Show more' });
    const showLess = about.getByRole('button', { name: 'Show less' });
    const readOutlineStyle = () =>
      text.evaluate((element) => getComputedStyle(element).outlineStyle);

    // Keyboard: expand, widen until the text fits, then Show less.
    await showMore.focus();
    await page.keyboard.press('Enter');
    await expect(showLess).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect.poll(async () => (await text.boundingBox())!.height).toBeLessThanOrEqual(72);
    await page.keyboard.press('Enter');
    await expect(about.getByRole('button')).toHaveCount(0);
    await expect(text).toBeFocused();
    expect(await readOutlineStyle()).toBe('none');

    // Show more focused while the area widens: the resize drops it.
    await page.setViewportSize({ width: 801, height: 900 });
    await showMore.focus();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(about.getByRole('button')).toHaveCount(0);
    await expect(text).toBeFocused();

    // Mouse: the same hand-off.
    await page.setViewportSize({ width: 801, height: 900 });
    await showMore.click();
    await page.setViewportSize({ width: 1280, height: 900 });
    await showLess.click();
    await expect(about.getByRole('button')).toHaveCount(0);
    await expect(text).toBeFocused();
    expect(await readOutlineStyle()).toBe('none');
  });

  test('Segment revenue: hovering an arc shows its value, unit and percent', async ({ page }) => {
    await installFinancialsMocks(page);
    await openOverview(page, 'STOCK:AAOI');

    // Data Center runs 53.79 … 96.72% of the circle: its middle is at 9 o'clock on the r68 ring.
    const donut = overviewCard(page, 'By source/business').locator('svg.fin-donut');
    await donut.scrollIntoViewIfNeeded();
    await donut.hover({ position: { x: 12, y: 79 } });
    const tooltip = page.locator('.fin-tooltip');
    await expect(tooltip).toContainText('Data Center');
    await expect(tooltip).toContainText(/195\.65\sMUSD \(42\.93%\)/);
    // TradingView's pie tooltip shows at once (re-measured 2026-10-27): no fade.
    await expect(page.locator('.fin-tip')).toHaveCSS('animation-name', 'none');
    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);
  });

  test('the quote document pending: the profile and Segment revenue load while Key facts renders', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: createFinancialsSequence([
        // Pending twice: the skeletons hold through two polls (about 4 s).
        { body: readPendingFinancialsFixture('aaoi', 'quote') },
        { body: readPendingFinancialsFixture('aaoi', 'quote') },
        { body: readFinancialsFixture('aaoi') },
      ]),
    });
    await openOverview(page, 'STOCK:AAOI');

    const keyFacts = overviewSection(page, 'Key facts');
    await expect(keyFacts.locator('.fin-fact-value').first()).toHaveText('8.99 BUSD');
    await expect(keyFacts.locator('.fin-fact-value > .skeleton')).toHaveCount(3);
    await expect(keyFacts.locator('.fin-about > .skeleton')).toHaveCount(3);
    const segmentsLoading = loadingSection(page, 'Segment revenue');
    await expect(segmentsLoading.locator('.fin-overview-skel-donut')).toHaveCount(2);
    /** The top of `selector` inside `card`, from the card's top. */
    const readTopInCard = (card: Locator, selector: string) =>
      card.evaluate(
        (element, target) =>
          element.querySelector(target)!.getBoundingClientRect().top -
          element.getBoundingClientRect().top,
        selector,
      );
    // About's three lines sit on the text's 24px pitch, so the block is the collapsed text's 96px.
    const about = keyFacts.locator('.fin-about');
    const loadingAbout = await about.evaluate((block) => {
      const box = block.getBoundingClientRect();
      return {
        height: box.height,
        lineTops: [...block.querySelectorAll(':scope > .skeleton')].map(
          (line) => line.getBoundingClientRect().top - box.top,
        ),
      };
    });
    expect(loadingAbout).toEqual({ height: 96, lineTops: [28, 52, 76] });
    const skeletonCircleTop = await readTopInCard(
      segmentsLoading.locator('.fin-overview-skel-donut').first(),
      '.skeleton-circle',
    );

    await expect(keyFacts.locator('.fin-fact-value').nth(4)).toHaveText('1997', {
      timeout: 10_000,
    });
    await expect(segmentsLoading).toHaveCount(0);
    await expect(overviewCard(page, 'By country').locator('.fin-chip')).toHaveCount(3);
    expect((await about.boundingBox())!.height).toBe(96);
    // The donut renders where its skeleton circle was.
    for (const title of ['By source/business', 'By country']) {
      expect(await readTopInCard(overviewCard(page, title), 'svg.fin-donut')).toBe(
        skeletonCircleTop,
      );
    }
  });

  test('a revision 1 quote document not being refreshed: the profile and Segment revenue lines', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, readQuoteRevisionOneFixture('aaoi')),
    });
    await openOverview(page, 'STOCK:AAOI');

    const keyFacts = overviewSection(page, 'Key facts');
    await expect(keyFacts.locator('.fin-facts .fin-fact-value')).toHaveText([
      '8.99 BUSD',
      '—',
      '—',
      '−0.78USD',
      'Not available yet',
      '4.69 K',
      'Not available yet',
      'Not available yet',
    ]);
    await expect(keyFacts.locator('.fin-about')).toHaveText('AboutNot available yet');
    await expect(overviewSection(page, 'Segment revenue').locator('.fin-unavailable')).toHaveText(
      "Segment revenue isn't available for this company yet.",
    );
    await expect(sectionChevrons(page)).toHaveText(LINKED_SECTIONS_WITHOUT_SEGMENTS);
  });

  test('Segment revenue: one breakdown missing keeps the chevron and shows its card line', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(route, readQuoteWithoutSegmentsFixture('aaoi', 'bySource')),
    });
    await openOverview(page, 'STOCK:AAOI');

    const bySource = overviewCard(page, 'By source/business');
    await expect(bySource.locator('.fin-unavailable')).toHaveText(
      "Revenue by source isn't in this company's TradingView figures.",
    );
    await expect(bySource.locator('.fin-meta')).toHaveCount(0);
    await expect(overviewCard(page, 'By country').locator('.fin-chip')).toHaveCount(3);
    await expect(sectionChevrons(page)).toHaveText(LINKED_SECTIONS);
  });

  test('Segment revenue: both breakdowns missing is one section line with no chevron', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(route, readQuoteWithoutSegmentsFixture('aaoi', 'both')),
    });
    await openOverview(page, 'STOCK:AAOI');

    const section = overviewSection(page, 'Segment revenue');
    await expect(section.locator('.fin-unavailable')).toHaveText(
      "Segment revenue isn't in this company's TradingView figures.",
    );
    await expect(section.locator('.fin-card')).toHaveCount(0);
    await expect(sectionChevrons(page)).toHaveText(LINKED_SECTIONS_WITHOUT_SEGMENTS);
  });
});
