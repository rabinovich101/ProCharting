import { expect, test, type Page } from '@playwright/test';

import {
  fulfilFinancialsJson,
  installFinancialsFixtureClock,
  installFinancialsMocks,
  openMetricsRow,
  readFinancialsFixture,
  readGapBelowTableHead,
  readOldScannerFinancialsFixture,
  readPendingFinancialsFixture,
  readPrePhase4FinancialsFixture,
  readSeam,
  shiftTabOntoCoveredControl,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The Financials view's Statistics tab (design/DESIGN.md § Financials view;
 * design/gallery/components/financials-statistics.html): the grouped table, its chart, the
 * definition sheet and the source states. `/api/financials` answers from the committed fixtures,
 * whose closes are settled on 2026-10-08/09, so the page clock is pinned to the day after.
 */

const MINUS = '−';
const DASH = '—';

const financialsView = (page: Page) => page.locator('section.fin-view');
const statisticsTable = (page: Page) =>
  financialsView(page).getByRole('table', { name: 'Statistics' });
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A body row by its label cell. */
const rowByLabel = (page: Page, label: string) =>
  statisticsTable(page)
    .getByRole('row')
    .filter({
      has: page.locator('th.lead', { hasText: new RegExp(`^${escapeRegExp(label)}$`) }),
    });
/** The row's printed cells, oldest period first, Current last. */
const readRowTexts = async (page: Page, label: string) => {
  const row = rowByLabel(page, label);
  await expect(row).toBeVisible();
  return row.getByRole('cell').allInnerTexts();
};
const defineButton = (page: Page, label: string) =>
  financialsView(page).getByRole('button', { name: `Show definition: ${label}` });
/** A pointer reaches Show definition as on TradingView: hovering the row reveals it (≥768). */
const clickDefineButton = async (page: Page, label: string) => {
  await rowByLabel(page, label).locator('th.lead').hover();
  await defineButton(page, label).click();
};
/** The Valuation ratios group's body rows. */
const valuationRows = (page: Page) =>
  statisticsTable(page)
    .locator('tbody')
    .filter({ has: page.locator('tr.fin-group th', { hasText: 'Valuation ratios' }) })
    .locator('tr.fin-row');
const FORWARD_LABELS = [
  'Price to sales forward',
  'Price to earnings forward',
  'Price to book forward',
  'Enterprise value to EBITDA forward',
  'Enterprise value to EBIT forward',
  'Enterprise value to revenue forward',
];

const openStatistics = async (page: Page, chartKey: string) => {
  await installFinancialsFixtureClock(page);
  await page.goto(`/?symbol=${chartKey}`);
  await expect(page.locator('.wb-details')).toBeVisible();
  await openMetricsRow(page, 'Financials');
  await expect(financialsView(page)).toBeVisible();
  // The view opens on Overview.
  await financialsView(page)
    .getByRole('navigation', { name: 'Financials sections' })
    .getByRole('tab', { name: 'Statistics' })
    .click();
};

test.describe('signed in', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTestUser(page);
  });

  test('AAOI Annual: six groups, computed rows, unbadged TradingView rows and the Current column', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:AAOI');

    await expect(
      financialsView(page).getByRole('heading', { name: 'Statistics', level: 2 }),
    ).toBeVisible();
    await expect(financialsView(page).getByRole('button', { name: 'Annual' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(statisticsTable(page).locator('tr.fin-group th')).toHaveText([
      'Key stats',
      'Valuation ratios',
      'Profitability ratios',
      'Liquidity ratios',
      'Solvency ratios',
      'Per share metrics',
    ]);
    await expect(statisticsTable(page).locator('tr.fin-row')).toHaveCount(43);

    const columnHeaders = statisticsTable(page).getByRole('columnheader');
    await expect(columnHeaders.filter({ hasText: '2025' })).toContainText('Dec 2025');
    // Current is dated by the settled close it is priced at.
    await expect(columnHeaders.last()).toHaveAccessibleName('Current Price as of Oct 8, 2026');
    await expect(columnHeaders.last().locator('.date')).toHaveText('Price as of Oct 8, 2026');
    await expect(columnHeaders.last().locator('.date .sr-only')).toHaveText('Price as of');
    await expect(statisticsTable(page).locator('tr.fin-note-row')).toHaveCount(0);
    // Statistics periods are static: no SEC filing links.
    await expect(statisticsTable(page).getByRole('link')).toHaveCount(0);

    // P/E is empty since AAOI's losses began; P/S prices 2025 at its year-end close and Current
    // at the latest settled close.
    expect((await readRowTexts(page, 'Price to earnings ratio')).slice(-3)).toEqual([
      DASH,
      DASH,
      DASH,
    ]);
    expect((await readRowTexts(page, 'Price to sales ratio')).slice(-3)).toEqual([
      '6.14',
      '4.60',
      '14.49',
    ]);
    expect((await readRowTexts(page, 'Return on assets %')).slice(-2)).toEqual([
      `${MINUS}4.46`,
      `${MINUS}3.68`,
    ]);

    // Free float, employees and shareholders: TradingView's Current value, — in history. TradingView
    // draws every row plain, so ours carry no source badge (G2e; the model keeps it for MCP).
    await expect(statisticsTable(page).getByRole('img', { name: /from TradingView$/ })).toHaveCount(
      0,
    );
    expect((await readRowTexts(page, 'Number of shareholders')).slice(-2)).toEqual([DASH, '58']);

    // The six forward rows: TradingView's forward ratios, after the EV to EBITDA ratio.
    await expect(valuationRows(page).locator('th.lead')).toHaveText([
      'Price to earnings ratio',
      'Price to sales ratio',
      'Price to cash flow ratio',
      'Price to book ratio',
      'Enterprise value',
      'Enterprise value to EBITDA ratio',
      ...FORWARD_LABELS,
    ]);
    expect((await readRowTexts(page, 'Price to sales forward')).slice(-3)).toEqual([
      '3.38',
      '2.00',
      '4.91',
    ]);
    expect((await readRowTexts(page, 'Price to earnings forward')).slice(-3)).toEqual([
      DASH,
      DASH,
      '42.89',
    ]);
  });

  test('Quarterly: 40 rows, quarter columns, and the table back at its newest columns', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:AAOI');
    await expect(rowByLabel(page, 'Price to sales ratio')).toBeVisible();

    const body = financialsView(page).locator('.fin-table-body');
    await body.evaluate((element) => {
      element.scrollLeft = 0;
    });
    await financialsView(page).getByRole('button', { name: 'Quarterly' }).click();

    await expect(statisticsTable(page).locator('tr.fin-row')).toHaveCount(40);
    await expect(
      statisticsTable(page).locator('tbody').first().locator('tr.fin-row th'),
    ).toHaveText(['Total common shares outstanding']);
    await expect(
      statisticsTable(page).getByRole('columnheader').filter({ hasText: "Q2 '26" }),
    ).toContainText('Jun 2026');
    expect((await readRowTexts(page, 'Price to sales ratio')).slice(-4)).toEqual([
      '5.38',
      '12.68',
      '20.28',
      '14.49',
    ]);
    expect((await readRowTexts(page, 'Price to sales forward')).slice(-4)).toEqual([
      '2.35',
      '4.57',
      '6.60',
      '4.91',
    ]);
    await expect
      .poll(() =>
        body.evaluate((element) => element.scrollWidth - element.clientWidth - element.scrollLeft),
      )
      .toBeLessThanOrEqual(1);
  });

  test('the chart draws P/E and P/CF and its tooltip prints ratios with no unit', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:AAPL');

    const chart = financialsView(page).locator('.fin-paged-chart');
    await expect(chart.locator('.fin-legend')).toHaveText(
      /Price to earnings ratio\s*Price to cash flow ratio/,
    );
    await chart.locator('svg text', { hasText: /^2024$/ }).hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText('Price to earnings ratio');
    await expect(tooltip).toContainText('37.44');
    await expect(tooltip).toContainText('29.68');
    await expect(tooltip.locator('.fin-unit')).toHaveCount(0);
  });

  // TradingView (re-measured 2026-10-27 at 1301 and 1916): the define glyph #dbdbdb, #707070 under
  // the pointer, in light; #555, then #8c8c8c, in dark; a plain row's hover band #f2f2f2 in light
  // and none in dark (the row stays the page tone).
  test("the define glyph and the row hover take TradingView's inks in both themes", async ({ page }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:AAOI');
    const terminal = page.locator('.chart-terminal');
    const row = rowByLabel(page, 'Return on equity %');
    const glyph = defineButton(page, 'Return on equity %');
    for (const [theme, rest, hover, band] of [
      ['light', 'rgb(219, 219, 219)', 'rgb(112, 112, 112)', 'rgb(242, 242, 242)'],
      ['dark', 'rgb(85, 85, 85)', 'rgb(140, 140, 140)', 'rgb(0, 0, 0)'],
    ] as const) {
      await terminal.evaluate((node, value) => node.setAttribute('data-theme', value), theme);
      await row.locator('td').last().hover();
      await expect(row.locator('td').last()).toHaveCSS('background-color', band);
      await expect(glyph).toHaveCSS('color', rest);
      await glyph.hover();
      await expect(glyph).toHaveCSS('color', hover);
      await expect(glyph).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await page.mouse.move(0, 0);
    }
  });

  // TradingView (AAOI in-chart, re-measured 2026-11-07 at windows 801, 897, 898 and 901): the label
  // column is 200 under a 548 analysis area and 370 from 548. In 200 a label wider than its 168 ends
  // in an ellipsis, Show definition takes no space at rest, and row hover shows it 2 after the
  // label, which gives it the room (144 + 2 + 22). Box widths only: the text's width is the font's.
  test('under a 548 area the label column is 200, a long label ellipsizes and Show definition fits', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    // Opened wider, where the Statistics pill sits in the row (at 801 it is in the ••• menu).
    await openStatistics(page, 'STOCK:AAOI');
    await page.setViewportSize({ width: 801, height: 1038 });
    const label = 'Total common shares outstanding';
    const row = rowByLabel(page, label);
    await expect(row).toBeVisible();
    const readTerm = () =>
      row.locator('th.lead').evaluate((lead) => {
        const term = lead.querySelector('.fin-term-label')!;
        const button = lead.querySelector('.fin-define')!.getBoundingClientRect();
        return {
          column: lead.getBoundingClientRect().width,
          label: term.clientWidth,
          isEllipsized: term.scrollWidth > term.clientWidth,
          button: button.width,
          isButtonInColumn: button.right <= lead.getBoundingClientRect().right,
        };
      });
    await page.mouse.move(0, 0);
    expect(await readTerm()).toEqual({
      column: 200,
      label: 168,
      isEllipsized: true,
      button: 0,
      isButtonInColumn: true,
    });
    await row.locator('td').last().hover();
    await expect(defineButton(page, label)).toHaveCSS('opacity', '1');
    expect(await readTerm()).toEqual({
      column: 200,
      label: 144,
      isEllipsized: true,
      button: 22,
      isButtonInColumn: true,
    });

    // Scrolled off its oldest end: a row carries the frozen column's seam at the 200 edge, a group
    // caption none (TradingView's captions have no strip).
    await financialsView(page)
      .locator('.fin-table-body')
      .evaluate((body) => {
        body.scrollLeft = body.scrollWidth;
        body.dispatchEvent(new Event('scroll'));
      });
    await expect.poll(async () => (await readSeam(row))?.position).toBe('sticky');
    expect((await readSeam(row))?.gap).toBe(0);
    expect(await readSeam(statisticsTable(page).locator('tr.fin-group').first())).toBeNull();

    // The step is the area's: 547 takes 200, 548 takes 370, where the label fits.
    await page.mouse.move(0, 0);
    await page.setViewportSize({ width: 897, height: 1038 });
    await expect.poll(async () => (await readTerm()).column).toBe(200);
    await page.setViewportSize({ width: 898, height: 1038 });
    await expect.poll(async () => (await readTerm()).column).toBe(370);
    expect((await readTerm()).button).toBe(0);
  });

  // TradingView (AAOI in-chart, re-measured 2026-11-08 at 801, both themes): a row's cells take its
  // height in the 39 above its hidden rule, so they sit 0.5 above its box (the first Key stats row
  // 0.5 into its group caption, which stays on whole pixels), their text 9 under their top. Number
  // of shareholders, Key stats' last row, sits above P/E (charted) and keeps the highlight rule:
  // white in light, #131313 in dark.
  test("a row's cells sit 0.5 above its box; a group's last row above a charted row keeps its rule", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:AAOI');
    const offsets = await statisticsTable(page).evaluate((block) => {
      const caption = block.querySelector('.fin-table-body tr.fin-group > th')!;
      const top = caption.getBoundingClientRect().bottom;
      const row = caption.parentElement!.nextElementSibling!;
      return [...row.querySelectorAll(':scope > :is(.lead, .num)')].map((cell) => {
        const box = cell.getBoundingClientRect().top - top;
        return `${box} ${box + parseFloat(getComputedStyle(cell).paddingTop)}`;
      });
    });
    expect([...new Set(offsets)]).toEqual(['-0.5 8.5']);

    const terminal = page.locator('.chart-terminal');
    const shareholders = rowByLabel(page, 'Number of shareholders');
    await expect(shareholders).toHaveClass(/before-charted/);
    await expect(rowByLabel(page, 'Price to earnings ratio')).toHaveClass(/is-charted/);
    for (const [theme, rule] of [
      ['light', 'rgb(255, 255, 255)'],
      ['dark', 'rgb(19, 19, 19)'],
    ] as const) {
      await terminal.evaluate((node, value) => node.setAttribute('data-theme', value), theme);
      await expect(shareholders.locator('th.lead')).toHaveCSS('border-bottom-color', rule);
      await expect(shareholders.locator('td').last()).toHaveCSS('border-bottom-color', rule);
    }
  });

  test('Show definition opens the sheet beside the table, swaps it, and Esc returns focus', async ({
    page,
  }) => {
    // TradingView's capture window: a 1566px analysis area beside the widget bar.
    await page.setViewportSize({ width: 1916, height: 1038 });
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:AAOI');

    const returnOnEquity = defineButton(page, 'Return on equity %');
    await rowByLabel(page, 'Return on equity %').hover();
    await expect(returnOnEquity).toHaveCSS('opacity', '1');
    await returnOnEquity.hover();
    await expect(page.getByRole('tooltip')).toHaveText('Show definition');

    await returnOnEquity.click();
    const sheet = financialsView(page).getByRole('dialog', { name: 'Return on equity' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('paragraph')).toContainText('average');
    await expect(returnOnEquity).toHaveAttribute('aria-expanded', 'true');
    await expect(sheet.getByRole('button', { name: 'Close definition' })).toBeFocused();

    // The right half of the view, full height, outside the scroller's flow: the stage keeps the
    // window's height.
    const layout = await page.evaluate(() => {
      const view = document.querySelector('.fin-view')!.getBoundingClientRect();
      const box = document.querySelector('.fin-sheet')!.getBoundingClientRect();
      return {
        rightGap: view.right - box.right,
        bottomGap: view.bottom - box.bottom,
        widthShare: box.width / view.width,
        stageBottom: document.querySelector('.chart-stage')!.getBoundingClientRect().bottom,
        windowHeight: window.innerHeight,
      };
    });
    expect(layout.rightGap).toBeCloseTo(0, 0);
    expect(layout.bottomGap).toBeCloseTo(0, 0);
    expect(layout.widthShare).toBeCloseTo(0.5, 2);
    expect(layout.stageBottom).toBeLessThanOrEqual(layout.windowHeight);

    // Another row's button swaps the content in place.
    await clickDefineButton(page, 'Return on assets %');
    await expect(
      financialsView(page).getByRole('dialog', { name: 'Return on assets' }),
    ).toBeVisible();
    await expect(financialsView(page).getByRole('dialog')).toHaveCount(1);
    await expect(returnOnEquity).toHaveAttribute('aria-expanded', 'false');

    await page.keyboard.press('Escape');
    await expect(financialsView(page).getByRole('dialog')).toHaveCount(0);
    await expect(defineButton(page, 'Return on assets %')).toBeFocused();

    // The close button returns focus as well.
    await clickDefineButton(page, 'Price to sales ratio');
    await financialsView(page).getByRole('button', { name: 'Close definition' }).click();
    await expect(financialsView(page).getByRole('dialog')).toHaveCount(0);
    await expect(defineButton(page, 'Price to sales ratio')).toBeFocused();

    // At 950px of analysis area or less the sheet takes the full width.
    await clickDefineButton(page, 'Price to sales ratio');
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.querySelector('.fin-sheet')!.getBoundingClientRect().width /
            document.querySelector('.fin-view')!.getBoundingClientRect().width,
        ),
      )
      .toBeCloseTo(1, 2);

    // A press on the sheet's own text keeps it open with focus inside it, though the sheet now
    // covers the scroller around it, and Esc then returns focus to the row's button.
    const isScrollerCovered = await page.evaluate(() => {
      const scroller = document.querySelector('.fin-scroll')!.getBoundingClientRect();
      const box = document.querySelector('.fin-sheet')!.getBoundingClientRect();
      return box.left <= scroller.left + 0.5 && box.right >= scroller.right - 0.5;
    });
    expect(isScrollerCovered).toBe(true);
    const fullWidthSheet = financialsView(page).getByRole('dialog', {
      name: 'Price to sales ratio',
    });
    await fullWidthSheet.getByRole('paragraph').click();
    await expect(fullWidthSheet).toBeVisible();
    await expect(fullWidthSheet).toBeFocused();
    expect(await fullWidthSheet.evaluate((element) => element.matches(':focus-visible'))).toBe(
      false,
    );
    await page.keyboard.press('Escape');
    await expect(financialsView(page).getByRole('dialog')).toHaveCount(0);
    await expect(defineButton(page, 'Price to sales ratio')).toBeFocused();
  });

  test('the header row pins under the tab bar and the view never grows the stage', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:AAOI');
    await expect(rowByLabel(page, 'CapEx per share')).toBeAttached();

    const layout = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('.fin-scroll')!;
      scroller.scrollTop = scroller.scrollHeight;
      return {
        stageBottom: document.querySelector('.chart-stage')!.getBoundingClientRect().bottom,
        windowHeight: window.innerHeight,
        scrollTop: scroller.scrollTop,
      };
    });
    expect(layout.stageBottom).toBeLessThanOrEqual(layout.windowHeight);
    expect(layout.scrollTop).toBeGreaterThan(0);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.querySelector('.fin-table-head')!.getBoundingClientRect().top -
            document.querySelector('.fin-scroll')!.getBoundingClientRect().top,
        ),
      )
      .toBe(0);
  });

  test('Shift+Tab onto a row under the pinned header row scrolls it clear', async ({ page }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:AAOI');
    await expect(rowByLabel(page, 'CapEx per share')).toBeAttached();

    // The two rows the header was seen covering, each reached from the row after it (WCAG 2.4.11).
    for (const [label, nextLabel] of [
      ['Enterprise value to EBITDA ratio', 'Price to sales forward'],
      ['Current ratio', 'Inventory turnover'],
    ]) {
      await shiftTabOntoCoveredControl(defineButton(page, label), defineButton(page, nextLabel));
      expect(await readGapBelowTableHead(defineButton(page, label))).toBeGreaterThanOrEqual(0);
    }
  });

  test("a multi-class issuer's weighted-share rows are TradingView's per-class figures", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:BRK-B');

    // Drawn plain, as TradingView draws every row (the model keeps the badge for get_financials).
    await expect(rowByLabel(page, 'Price to earnings ratio')).toBeVisible();
    await expect(rowByLabel(page, 'Cash per share')).toBeVisible();
    await expect(statisticsTable(page).getByRole('img', { name: /from TradingView$/ })).toHaveCount(
      0,
    );
    // Period-end share rows need a class share count SEC does not report.
    expect(await readRowTexts(page, 'Price to book ratio')).toEqual([DASH, DASH, DASH]);
    await expect(rowByLabel(page, 'Return on equity %').getByRole('img')).toHaveCount(0);
  });

  test('a filer more than 45 days late: Current keeps its latest SEC quarter, and says so', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:KO');

    const notes = statisticsTable(page).locator('tr.fin-note-row');
    await expect(notes).toHaveText(["Current uses Q1 '26, the latest quarter in SEC filings."]);
    // Q1 '26's TTM at the 88.05 close of Oct 9.
    expect((await readRowTexts(page, 'Price to sales ratio')).slice(-2)).toEqual(['6.29', '7.71']);
    expect((await readRowTexts(page, 'Total common shares outstanding')).at(-1)).toMatch(
      /^4\.30\sB$/,
    );
    expect((await readRowTexts(page, 'Free float')).at(-1)).toMatch(/^4\.27\sB$/);
    // A head count drops its trailing zero, as TradingView prints it: 65,900 is "65.9 K".
    expect((await readRowTexts(page, 'Number of employees')).at(-1)).toMatch(/^65\.9\sK$/);
    // The note stays in Quarterly, beside the Q1 '26 column it names.
    await financialsView(page).getByRole('button', { name: 'Quarterly' }).click();
    await expect(notes).toHaveText(["Current uses Q1 '26, the latest quarter in SEC filings."]);
    expect((await readRowTexts(page, 'Return on assets %')).slice(-2)).toEqual(['13.31', '13.31']);
  });

  test('a split after the last 10-Q keeps share-based cells empty under a note naming it', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:MNST');

    const note = statisticsTable(page).locator('tr.fin-note-row');
    await expect(note).toHaveText([
      "SEC filings through Q2 '26 predate a 2-for-1 split. Share-based figures show — until the next filing.",
    ]);
    // The note wraps in the frozen column, never an ellipsis: two 18px lines make the 32px row
    // 50, plus its 1px rule.
    await expect
      .poll(() => note.locator('th').evaluate((cell) => cell.getBoundingClientRect().height))
      .toBe(51);
    expect(await readRowTexts(page, 'Price to sales ratio')).toEqual(
      Array.from({ length: 8 }, () => DASH),
    );
    expect((await readRowTexts(page, 'Return on assets %')).at(-1)).toBe('21.16');
  });

  test('a company without SEC statements gets the TradingView table, with no ADR note', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatistics(page, 'STOCK:TSM');

    // TradingView prints only "Currency: USD" over an ADR's Statistics (re-measured 2026-11-07).
    await expect(statisticsTable(page).locator('thead')).toContainText('Currency: USD');
    await expect(statisticsTable(page)).not.toContainText('per ADR');
    await expect(statisticsTable(page).locator('tr.fin-note-row')).toHaveCount(0);
    // Static period names over TradingView's period ends.
    await expect(
      statisticsTable(page).getByRole('columnheader').filter({ hasText: '2025' }),
    ).toContainText('Dec 2025');
    await expect(rowByLabel(page, 'Asset turnover')).toBeVisible();
    await expect(rowByLabel(page, 'Return on equity %')).toHaveCount(0);
    expect((await readRowTexts(page, 'Price to sales ratio')).slice(-2)).toEqual([
      '12.89',
      '16.46',
    ]);
    // Current-only rows: — in history.
    expect((await readRowTexts(page, 'Price to book ratio')).slice(-2)).toEqual([DASH, '11.57']);
    await financialsView(page).getByRole('button', { name: 'Quarterly' }).click();
    await expect(statisticsTable(page).locator('tr.fin-row')).toHaveCount(22);
  });

  test('a company with no statements at all keeps the title, one line and no segment', async ({
    page,
  }) => {
    const tsm = readFinancialsFixture('tsm') as Record<string, unknown> & {
      sections: Record<string, unknown>;
    };
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(route, {
          ...tsm,
          tradingview: null,
          sections: { ...tsm.sections, tradingview: 'unavailable' },
        }),
    });
    await openStatistics(page, 'STOCK:TSM');

    await expect(financialsView(page)).toContainText(
      'No financial statements are available for this company.',
    );
    await expect(
      financialsView(page).getByRole('heading', { name: 'Statistics', level: 2 }),
    ).toBeVisible();
    await expect(financialsView(page).getByRole('group', { name: 'Period' })).toHaveCount(0);
    await expect(statisticsTable(page)).toHaveCount(0);
  });

  test('prices still being read show the skeleton, then fill the table without Retry', async ({
    page,
  }) => {
    // Pending until the skeleton has been seen, so a slow page load cannot skip it.
    let isPriceReadDone = false;
    const log = await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(
          route,
          isPriceReadDone
            ? readFinancialsFixture('aaoi')
            : readPendingFinancialsFixture('aaoi', 'prices'),
        ),
    });
    await openStatistics(page, 'STOCK:AAOI');

    await expect(
      financialsView(page).getByRole('status').filter({ hasText: 'Loading statistics' }),
    ).toBeVisible();
    isPriceReadDone = true;
    // The poll backs off 2, 2, 3, 5, 8 s.
    await expect(rowByLabel(page, 'Price to sales ratio')).toBeVisible({ timeout: 15_000 });
    expect((await readRowTexts(page, 'Price to sales ratio')).at(-1)).toBe('14.49');
    await expect(financialsView(page).getByRole('button', { name: 'Retry' })).toHaveCount(0);
    expect(log.financialsRequests.length).toBeGreaterThanOrEqual(2);
  });

  test('the forward rows need the quote document; the table never waits for it', async ({
    page,
  }) => {
    // Pending until the table has been seen without them.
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
    await openStatistics(page, 'STOCK:AAOI');

    // No skeleton: the Phase 3 table, then the six rows once the document lands.
    await expect(valuationRows(page)).toHaveCount(6);
    await expect(statisticsTable(page).locator('tr.fin-row')).toHaveCount(37);
    isQuoteDone = true;
    // The poll backs off 2, 2, 3, 5, 8 s.
    await expect(valuationRows(page)).toHaveCount(12, { timeout: 15_000 });
    await expect(statisticsTable(page).locator('tr.fin-row')).toHaveCount(43);
  });

  test('a scanner older than Phase 4: the Phase 3 table, 37 and 34 rows', async ({ page }) => {
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, readPrePhase4FinancialsFixture('aaoi')),
    });
    await openStatistics(page, 'STOCK:AAOI');

    await expect(statisticsTable(page).locator('tr.fin-row')).toHaveCount(37);
    await expect(rowByLabel(page, 'Price to sales forward')).toHaveCount(0);
    // Its three TradingView Current rows are drawn plain, as TradingView draws every row.
    await expect(statisticsTable(page).getByRole('img', { name: /from TradingView/ })).toHaveCount(
      0,
    );
    await expect(rowByLabel(page, 'Free float')).toBeVisible();
    await financialsView(page).getByRole('button', { name: 'Quarterly' }).click();
    await expect(statisticsTable(page).locator('tr.fin-row')).toHaveCount(34);
  });

  test('an older scanner without prices prints — in the price rows and does not poll', async ({
    page,
  }) => {
    const log = await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, readOldScannerFinancialsFixture('aaoi')),
    });
    await openStatistics(page, 'STOCK:AAOI');

    expect(new Set(await readRowTexts(page, 'Price to sales ratio'))).toEqual(new Set([DASH]));
    expect(new Set(await readRowTexts(page, 'Enterprise value'))).toEqual(new Set([DASH]));
    expect((await readRowTexts(page, 'Return on assets %')).at(-1)).toBe(`${MINUS}3.68`);
    // The first poll would come 2 s after the answer; there is none.
    await page.waitForTimeout(3_000);
    expect(log.financialsRequests).toHaveLength(1);
  });
});
