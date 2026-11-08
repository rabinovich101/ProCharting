import { expect, test, type Page } from '@playwright/test';

import {
  fulfilFinancialsJson,
  installFinancialsFixtureClock,
  installFinancialsMocks,
  openMetricsRow,
  readFinancialsFixture,
  readPayoutLayout,
  readPendingFinancialsFixture,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The Financials view's Dividends tab (design/DESIGN.md § Financials view;
 * design/gallery/components/financials-earnings-dividends.html, Dividends): the non-payer fact, a
 * payer's top stats, annual chart, Metrics table and payout history, and the source states.
 * `/api/financials` answers from the committed fixtures, whose closes are settled on 2026-10-08/09,
 * so the page clock is pinned to the day after. Values are the view model's, which
 * `tests/financials-dividends-view-model.test.mts` pins.
 */

const DASH = '—';

const financialsView = (page: Page) => page.locator('section.fin-view');
const metricsTable = (page: Page) =>
  financialsView(page).getByRole('table', { name: 'Dividend metrics' });
const payoutHistory = (page: Page) =>
  financialsView(page).getByRole('table', { name: 'Dividend payout history' });
const payoutRows = (page: Page) => payoutHistory(page).locator('.fin-history-row:not(.is-head)');
const factValue = (page: Page, label: string) =>
  financialsView(page)
    .locator('.fin-tab-facts > div')
    .filter({ has: page.locator('.fin-fact-label', { hasText: label }) })
    .locator('.fin-fact-value');

/** A Metrics row's printed cells, oldest year first. */
const readMetricsRow = async (page: Page, label: string) => {
  const row = metricsTable(page)
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: label, exact: true }) });
  await expect(row).toBeVisible();
  return row.getByRole('cell').allInnerTexts();
};

/** A payout row's five cells as one line: "Aug 10, 2026 | … | Quarterly". */
const readPayoutRow = async (page: Page, index: number) =>
  (await payoutRows(page).nth(index).getByRole('cell').allInnerTexts()).join(' | ');

const openDividends = async (page: Page, chartKey: string) => {
  await installFinancialsFixtureClock(page);
  await page.goto(`/?symbol=${chartKey}`);
  await expect(page.locator('.wb-details')).toBeVisible();
  await openMetricsRow(page, 'Financials');
  await expect(financialsView(page)).toBeVisible();
  // The view opens on Overview.
  await financialsView(page)
    .getByRole('navigation', { name: 'Financials sections' })
    .getByRole('tab', { name: 'Dividends' })
    .click();
};

test.describe('signed in', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTestUser(page);
  });

  test('AAOI, a non-payer: the settled fact, with no stats, chart or tables', async ({ page }) => {
    await installFinancialsMocks(page);
    await openDividends(page, 'STOCK:AAOI');

    const fact = financialsView(page).locator('.fin-fact-empty.is-tab');
    await expect(fact).toBeVisible();
    await expect(fact.locator('svg')).toBeVisible();
    await expect(fact.locator('strong')).toHaveText('No dividends');
    await expect(fact.locator('p')).toHaveText(
      'AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.',
    );
    // 67px below the scroller top (tv-20).
    const offset = await fact.evaluate(
      (element) =>
        element.getBoundingClientRect().top -
        element.closest('.fin-scroll')!.getBoundingClientRect().top,
    );
    expect(Math.round(offset)).toBe(67);
    await expect(financialsView(page).getByRole('table')).toHaveCount(0);
    await expect(financialsView(page).locator('.fin-tab-facts')).toHaveCount(0);
  });

  test('AAPL, a payer: stats, the annual chart, the Metrics table and every payout', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openDividends(page, 'STOCK:AAPL');

    await expect(factValue(page, 'Last ex-dividend date')).toHaveText('Aug 10, 2026');
    await expect(factValue(page, 'Last payment date')).toHaveText('Aug 13, 2026');
    await expect(factValue(page, 'Dividend amount')).toHaveText('0.27USD');
    await expect(factValue(page, 'Dividend yield TTM')).toHaveText('0.31%');

    const chart = financialsView(page).locator('.fin-paged-chart');
    await expect(
      chart.getByRole('img', { name: 'Dividend history, annual, 2020 to 2025' }),
    ).toBeVisible();
    await expect(chart.locator('.fin-legend')).toHaveText(
      /Dividends per share \(FY\)\s*Dividend yield \(FY\) %/,
    );
    // Six years, seven or fewer: no pager, and the years divide the whole plot from its left edge,
    // as TradingView's filmstrip draws them (KO's seven Dividends years at 1916: 7 × 198.63, no
    // pager; re-measured 2026-11-01).
    await expect(chart.getByRole('button', { name: /^(Earlier|Later) periods$/ })).toHaveCount(0);
    const placement = await chart.locator('svg.fin-chart').evaluate((svg) => {
      const grid = svg.querySelector('rect.fin-grid');
      return {
        left: Number(grid?.getAttribute('x')),
        right: Number(grid?.getAttribute('x')) + Number(grid?.getAttribute('width')),
        labels: Array.from(svg.querySelectorAll('text[text-anchor="middle"]'), (label) =>
          Number(label.getAttribute('x')),
        ),
        svgWidth: svg.getBoundingClientRect().width,
        frameWidth: svg.closest('.fin-paged')?.getBoundingClientRect().width ?? 0,
      };
    });
    expect(Math.abs(placement.svgWidth - placement.frameWidth)).toBeLessThanOrEqual(1);
    const pitch = (placement.right - placement.left) / 6;
    expect(placement.labels).toHaveLength(6);
    placement.labels.forEach((x, index) =>
      expect(Math.abs(x - (placement.left + (index + 0.5) * pitch))).toBeLessThanOrEqual(0.02),
    );
    // Both axes over every year: DPS zero-based on the right, then the yield on the left with no
    // zero rule, floored at FY2025's 0.40% (the app's FY2020–2025 window).
    await expect(chart.locator('svg.fin-chart text[text-anchor="end"]')).toHaveText([
      '1.04',
      '0.78',
      '0.52',
      '0.26',
      '0.00',
      '0.75%',
      '0.65%',
      '0.55%',
      '0.45%',
      '0.35%',
    ]);

    await expect(metricsTable(page)).toContainText('Currency: USD');
    expect(await readMetricsRow(page, 'Dividends per share (FY)')).toEqual([
      '0.80',
      '0.85',
      '0.90',
      '0.94',
      '0.98',
      '1.02',
    ]);
    expect(await readMetricsRow(page, 'Dividend yield (FY) %')).toEqual([
      '0.71',
      '0.58',
      '0.60',
      '0.55',
      '0.43',
      '0.40',
    ]);
    expect(await readMetricsRow(page, 'Payout ratio (FY) %')).toEqual([
      '24.27',
      '15.14',
      '14.72',
      '15.32',
      '16.11',
      '13.66',
    ]);

    await expect(
      financialsView(page).getByRole('heading', { level: 2, name: 'Dividend payout history' }),
    ).toBeVisible();
    // Every distribution the quote document holds, newest first, with no "Show more".
    await expect(payoutRows(page)).toHaveCount(28);
    expect(await readPayoutRow(page, 0)).toBe(
      'Aug 10, 2026 | Aug 10, 2026 | Aug 13, 2026 | 0.270 | Quarterly',
    );
    expect(await readPayoutRow(page, 7)).toBe(
      'Nov 8, 2024 | Nov 11, 2024 | Nov 14, 2024 | 0.250 | Quarterly',
    );
    expect(await readPayoutRow(page, 27)).toBe(
      'Nov 7, 2019 | Nov 11, 2019 | Nov 14, 2019 | 0.193 | Quarterly',
    );
    await expect(financialsView(page).getByRole('button', { name: /show more/i })).toHaveCount(0);
    await expect(financialsView(page).locator('.fin-history-note')).toHaveCount(0);
  });

  // TradingView (AAPL in-chart, re-measured 2026-11-07 at windows 1101, 901 and 801): the row is at
  // least 774 wide, 604 under a 548 area, in a scroller as wide as the area with no bar; the head's
  // Ex-dividend date centred above a 5px margin (+14 on macOS) in a box one track wide from +20,
  // its other heads at +10; a row's date at +9 and its other cells at +11.
  test("the payout history scrolls inside the area at TradingView's minimum rows", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await page.setViewportSize({ width: 1101, height: 1038 });
    await openDividends(page, 'STOCK:AAPL');
    await payoutHistory(page).scrollIntoViewIfNeeded();
    for (const [windowWidth, rowWidth] of [
      [1101, 774],
      [901, 774],
      [801, 604],
    ]) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect.poll(async () => (await readPayoutLayout(payoutHistory(page))).rowWidth).toBe(
        rowWidth,
      );
      const layout = await readPayoutLayout(payoutHistory(page));
      expect(layout).toMatchObject({
        clientWidth: windowWidth - 350,
        scrollWidth: rowWidth,
        scrollbarHeight: 0,
        headTops: [10, 10, 10, 10],
        exDateOffCentre: 0,
        rowTops: [9, 11, 11, 11, 11],
        exDateInset: 20,
        cutHeads: [],
      });
      expect(layout.exDateWidth).toBeCloseTo(layout.trackWidth, 1);
      // The Metrics table has no rule under its last row at any area: TradingView's Dividends
      // rows carry no lastRowBorder (AAPL's Payout ratio at 801, re-measured 2026-11-08).
      await expect(metricsTable(page).locator('tbody tr.fin-row').last().locator('th')).toHaveCSS(
        'border-bottom-color',
        'rgba(0, 0, 0, 0)',
      );
    }
  });

  test('chart hover: the tooltip sits above the column; a payout row takes the hover fill', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openDividends(page, 'STOCK:AAPL');

    const chart = financialsView(page).locator('.fin-paged-chart');
    const label = chart.locator('svg text', { hasText: /^2021$/ });
    await label.hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText('Dividends per share (FY)');
    await expect(tooltip).toContainText('0.85');
    await expect(tooltip).toContainText('Dividend yield (FY)');
    await expect(tooltip).toContainText('0.58%');
    await expect(tooltip).not.toContainText('Dividend yield (FY) %');
    const tooltipBox = await tooltip.boundingBox();
    const labelBox = await label.boundingBox();
    const plotBox = await chart.locator('svg.fin-chart').boundingBox();
    expect(tooltipBox && labelBox && plotBox).toBeTruthy();
    if (!tooltipBox || !labelBox || !plotBox) return;
    // Centred on the column, its box ending above the top rule (7.5 into the plot).
    expect(
      Math.abs(tooltipBox.x + tooltipBox.width / 2 - (labelBox.x + labelBox.width / 2)),
    ).toBeLessThanOrEqual(2);
    expect(tooltipBox.y + tooltipBox.height).toBeLessThanOrEqual(plotBox.y + 7.5);

    const row = payoutRows(page).nth(1);
    const readFill = () => row.evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await readFill()).toBe('rgba(0, 0, 0, 0)');
    await row.hover();
    await expect.poll(readFill).toBe('rgb(242, 242, 242)');
    // Dark: no band, as TradingView's payout rows (KO, 2026-10-27): the row takes the page tone.
    await page.locator('.chart-terminal').evaluate((terminal) => terminal.setAttribute('data-theme', 'dark'));
    await expect.poll(readFill).toBe('rgb(0, 0, 0)');
  });

  test('Yahoo rows when the quote websocket has none: the source note and — columns', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(route, readFinancialsFixture('aapl-yahoo-dividends')),
    });
    await openDividends(page, 'STOCK:AAPL');

    await expect(financialsView(page).locator('.fin-history-note')).toHaveText(
      "Ex-dividend dates and amounts from Yahoo Finance. Record and payment dates and the frequency aren't available from this source.",
    );
    // Every row of Yahoo's 8-year window.
    await expect(payoutRows(page)).toHaveCount(35);
    expect(await readPayoutRow(page, 0)).toBe(`Aug 10, 2026 | ${DASH} | ${DASH} | 0.270 | ${DASH}`);
    expect(await readPayoutRow(page, 34)).toBe(`Feb 9, 2018 | ${DASH} | ${DASH} | 0.158 | ${DASH}`);
  });

  test('JPM: the untagged line in place of the chart and Metrics; stats and payouts stay', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openDividends(page, 'STOCK:JPM');

    await expect(financialsView(page).locator('.fin-tab-line')).toHaveText(
      "Dividends per share aren't tagged in this company's SEC statements.",
    );
    await expect(factValue(page, 'Last ex-dividend date')).toHaveText('Oct 6, 2026');
    await expect(financialsView(page).locator('.fin-paged-chart')).toHaveCount(0);
    await expect(metricsTable(page)).toHaveCount(0);
    await expect(payoutRows(page)).toHaveCount(28);
  });

  test('TradingView still being fetched: the loading frame, then the tab fills', async ({
    page,
  }) => {
    // Pending until the frame has been seen, so a slow page load cannot skip it.
    let isTradingViewDone = false;
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(
          route,
          isTradingViewDone
            ? readFinancialsFixture('aapl')
            : readPendingFinancialsFixture('aapl', 'tradingview'),
        ),
    });
    await openDividends(page, 'STOCK:AAPL');

    const frame = financialsView(page).getByRole('status').filter({ hasText: 'Loading dividends' });
    await expect(frame).toBeVisible();
    await expect(frame.locator('.fin-fact-label')).toHaveText([
      'Last ex-dividend date',
      'Last payment date',
      'Dividend amount',
      'Dividend yield TTM',
    ]);
    await expect(frame.locator('.fin-chart.is-loading rect.fin-grid')).toHaveCount(5);
    await expect(frame.locator('.fin-history-row.is-loading')).toHaveCount(3);
    isTradingViewDone = true;
    // The poll backs off 2, 2, 3, 5, 8 s.
    await expect(payoutRows(page)).toHaveCount(28, { timeout: 15_000 });
    await expect(frame).toHaveCount(0);
    await expect(financialsView(page).getByRole('button', { name: 'Retry' })).toHaveCount(0);
  });

  test('the quote document still being fetched: the payout history loads, the rest renders', async ({
    page,
  }) => {
    let isQuoteDone = false;
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(
          route,
          isQuoteDone
            ? readFinancialsFixture('aapl')
            : readPendingFinancialsFixture('aapl', 'quote'),
        ),
    });
    await openDividends(page, 'STOCK:AAPL');

    await expect(payoutHistory(page)).toHaveAttribute('aria-busy', 'true');
    await expect(payoutHistory(page).locator('.fin-history-row.is-loading')).toHaveCount(3);
    await expect(metricsTable(page)).toBeVisible();
    isQuoteDone = true;
    await expect(payoutRows(page)).toHaveCount(28, { timeout: 15_000 });
    await expect(payoutHistory(page)).not.toHaveAttribute('aria-busy', 'true');
  });
});
