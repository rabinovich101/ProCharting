import { expect, test, type Page } from '@playwright/test';

import {
  fulfilFinancialsJson,
  installFinancialsMocks,
  openMetricsRow,
  readFinancialsFixture,
  readGapBelowTableHead,
  readGapRightOfLabelColumn,
  readLabelBoxTops,
  readSeam,
  setChartThemeThroughLayout,
  shiftTabOntoCoveredControl,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The Financials view (design/DESIGN.md § Financials view, Phase 2): the details header's Metrics
 * menu, the view over the analysis area, the Statements tab and the data states. The view opens on
 * Overview (financials-overview.spec.ts), so the Statements tests select Statements first.
 *
 * `/api/financials` answers from documents Phase 1's real normalizers built
 * (`tests/fixtures/financials/`), so these tests prove the view and its gates, not the route,
 * which `tests/financials-route.test.mts` covers. Figures are SEC's for AAOI FY2024-25.
 */

const MINUS = '−';

const financialsView = (page: Page) => page.locator('section.fin-view');
const statementTable = (page: Page) => financialsView(page).getByRole('table');
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A body row by its label cell; the cell may also hold "YoY growth". */
const rowByLabel = (page: Page, label: string) =>
  statementTable(page)
    .getByRole('row')
    .filter({
      has: page.locator('th.lead', {
        hasText: new RegExp(`^${escapeRegExp(label)}(YoY growth)?$`),
      }),
    });
const sectionTabs = (page: Page, kind: 'Financials' | 'Profile' = 'Financials') =>
  financialsView(page).getByRole('navigation', { name: `${kind} sections` }).getByRole('tab');

const selectStatements = (page: Page) =>
  sectionTabs(page).filter({ hasText: 'Statements' }).click();

const openFinancials = async (page: Page, chartKey: string) => {
  await page.goto(`/?symbol=${chartKey}`);
  await expect(page.locator('.wb-details')).toBeVisible();
  await openMetricsRow(page, 'Financials');
  await expect(financialsView(page)).toBeVisible();
};

/** Opens the view, which starts on Overview, and selects Statements. */
const openStatements = async (page: Page, chartKey: string) => {
  await openFinancials(page, chartKey);
  await selectStatements(page);
};

test.describe('signed in', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTestUser(page);
  });

  test('Metrics opens Financials over the chart and Back returns to it', async ({ page }) => {
    const log = await installFinancialsMocks(page);
    await page.goto('/?symbol=STOCK:AAOI');
    const details = page.locator('.wb-details');
    await expect(details).toBeVisible();

    // The details header's grid button is Metrics; Advanced view stays on the watchlist header.
    await expect(details.getByRole('button', { name: 'Advanced view' })).toHaveCount(0);
    await expect(page.locator('.wb-watchlist').getByRole('button', { name: 'Advanced view' })).toBeVisible();

    await details.getByRole('button', { name: 'Metrics' }).click();
    const menu = page.getByRole('menu', { name: 'Metrics' });
    await expect(menu.getByRole('group')).toHaveText([/Fundamentals/i, /Analysis/i, /Assets/i]);
    await expect(menu.getByRole('menuitem', { name: 'Financials' })).not.toHaveAttribute('aria-disabled');
    for (const unavailable of ['Filings', 'Technicals', 'Seasonals', 'News', 'Forecast', 'Community', 'Options', 'Bonds', 'ETFs']) {
      await expect(menu.getByRole('menuitem', { name: unavailable })).toHaveAttribute('aria-disabled', 'true');
    }
    // TradingView's menu (re-measured 2026-10-27 at 1916): white, radius 10, a 0 2px 4px shadow,
    // padding 6, 24px eyebrows 11/16 tracked 0.4px in #707070, 32px rows of black 14/18 hovering
    // #f2f2f2, sections split by a 1px #ebebeb line 6 above and below, 56 wider than the longest label.
    await expect(menu).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(menu).toHaveCSS('box-shadow', 'rgba(0, 0, 0, 0.2) 0px 2px 4px 0px');
    await expect(menu).toHaveCSS('border-radius', '10px');
    await expect(menu).toHaveCSS('padding', '6px');
    const eyebrow = menu.locator('.replay-menu-eyebrow').first();
    await expect(eyebrow).toHaveCSS('color', 'rgb(112, 112, 112)');
    await expect(eyebrow).toHaveCSS('font-size', '11px');
    await expect(eyebrow).toHaveCSS('letter-spacing', '0.4px');
    const financialsRow = menu.getByRole('menuitem', { name: 'Financials' });
    await expect(financialsRow).toHaveCSS('color', 'rgb(0, 0, 0)');
    // Every glyph takes the row ink, an unavailable row's too (TradingView has none).
    const unavailableGlyph = menu.getByRole('menuitem', { name: 'Filings' }).locator('.metrics-menu-glyph');
    await expect(unavailableGlyph).toHaveCSS('color', 'rgb(0, 0, 0)');
    await expect(financialsRow).toHaveCSS('font-size', '14px');
    await expect(financialsRow).toHaveCSS('line-height', '18px');
    await financialsRow.hover();
    await expect(financialsRow).toHaveCSS('background-color', 'rgb(242, 242, 242)');
    await expect(menu.getByRole('separator').first()).toHaveCSS(
      'background-color',
      'rgb(235, 235, 235)',
    );
    // Dark (TradingView, 2026-10-27): #131313 with #b8b8b8 rows, #8c8c8c eyebrows and #464646
    // separators; the hovered row #222 (#1a1a1a until early November, re-measured 2026-11-07), its
    // ink unchanged.
    const terminal = page.locator('.chart-terminal');
    await terminal.evaluate((node) => node.setAttribute('data-theme', 'dark'));
    await expect(menu).toHaveCSS('background-color', 'rgb(19, 19, 19)');
    await expect(eyebrow).toHaveCSS('color', 'rgb(140, 140, 140)');
    await expect(menu.getByRole('separator').first()).toHaveCSS('background-color', 'rgb(70, 70, 70)');
    await expect(financialsRow).toHaveCSS('background-color', 'rgb(34, 34, 34)');
    await expect(financialsRow).toHaveCSS('color', 'rgb(184, 184, 184)');
    await expect(unavailableGlyph).toHaveCSS('color', 'rgb(184, 184, 184)');
    await terminal.evaluate((node) => node.setAttribute('data-theme', 'light'));
    const menuGeometry = await menu.evaluate((node) => {
      const rows = [...node.querySelectorAll('[role="menuitem"]')].map(
        (row) => row.getBoundingClientRect().height,
      );
      const eyebrows = [...node.querySelectorAll('.replay-menu-eyebrow')].map(
        (row) => row.getBoundingClientRect().height,
      );
      const labels = [...node.querySelectorAll('.metrics-menu-label')].map((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        return range.getBoundingClientRect().width;
      });
      // clientWidth leaves out a scrollbar, which a short window gives the menu.
      return {
        rows: [...new Set(rows)],
        eyebrows: [...new Set(eyebrows)],
        extra: node.clientWidth - Math.max(...labels),
      };
    });
    expect(menuGeometry.rows).toEqual([32]);
    expect(menuGeometry.eyebrows).toEqual([24]);
    expect(menuGeometry.extra).toBeCloseTo(56, 0);
    // A desktop window: flush under the button, its left edge 2px in from the button's, as
    // TradingView's (re-measured 2026-10-27 at 1301 and 1916).
    const menuBox = (await menu.boundingBox())!;
    const buttonBox = (await details.getByRole('button', { name: 'Metrics' }).boundingBox())!;
    expect(menuBox.x - buttonBox.x).toBeCloseTo(2, 1);
    expect(menuBox.y - (buttonBox.y + buttonBox.height)).toBeCloseTo(0, 1);
    await financialsRow.click();

    const header = page.locator('header.chart-topbar .fin-header');
    await expect(header.getByRole('heading', { level: 1 })).toHaveText(
      'Applied Optoelectronics, Inc.• Financials',
    );
    // TradingView's view frame rounds its top-right corner 4 against the widget bar's gutter
    // (re-measured 2026-10-31); the header overlay carries the frame's top, so it draws it.
    await expect(header).toHaveCSS('border-radius', '0px 4px 0px 0px');
    await expect(financialsView(page)).toHaveCSS('border-radius', '0px 4px 0px 0px');
    await expect(page.getByRole('button', { name: 'Back to chart' })).toBeFocused();
    await expect(sectionTabs(page)).toHaveText([
      'Overview',
      'Statements',
      'Statistics',
      'Dividends',
      'Earnings',
      'Segments',
    ]);
    await expect(sectionTabs(page).filter({ hasText: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    await expect(financialsView(page).getByRole('button', { name: 'Share link' })).toBeDisabled();
    await selectStatements(page);
    await expect(rowByLabel(page, 'Total revenue')).toContainText('455.71');

    // The request carries the account's session, and the URL holds no view state.
    expect(log.financialsRequests[0]).toMatchObject({ symbol: 'STOCK:AAOI' });
    expect(log.financialsRequests[0]?.authorization).toMatch(/^Bearer \S+/);
    expect(new URL(page.url()).searchParams.get('view')).toBeNull();

    // The command bar's controls are hidden; the panes stay mounted (never display: none).
    await expect(page.getByRole('button', { name: 'Symbol search' })).toBeHidden();
    const pane = await page.locator('.chart-stage canvas').first().evaluate((canvas) => ({
      width: canvas.getBoundingClientRect().width,
      visibility: getComputedStyle(canvas).visibility,
    }));
    expect(pane.width).toBeGreaterThan(0);
    expect(pane.visibility).toBe('hidden');
    await expect(page.locator('.wb-container')).toBeVisible();

    await page.getByRole('button', { name: 'Back to chart' }).click();
    await expect(financialsView(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Symbol search' })).toBeVisible();
    await expect(page.locator('.chart-stage canvas').first()).toBeVisible();
    // Back unmounted the focused button: focus returns to the button that opened the view.
    await expect(details.getByRole('button', { name: 'Metrics' })).toBeFocused();
  });

  test('statements switch, change period, expand rows and link periods to SEC filings', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:AAOI');

    // Annual income statement: the newest year, its YoY, its filing, then TTM.
    const columnHeaders = statementTable(page).getByRole('columnheader');
    await expect(columnHeaders.filter({ hasText: '2025' })).toContainText('Dec 2025');
    await expect(columnHeaders.last()).toHaveText('TTM');
    await expect(statementTable(page).getByRole('link', { name: /2025/ })).toHaveAttribute(
      'href',
      'https://www.sec.gov/Archives/edgar/data/1158114/000143774926005875/0001437749-26-005875-index.htm',
    );
    await expect(rowByLabel(page, 'Net income')).toContainText(`${MINUS}38.23`);

    // A parent row expands its children.
    const expand = financialsView(page).getByRole('button', { name: 'Show Cost of goods sold breakdown' });
    await expand.click();
    await expect(financialsView(page).getByRole('button', { name: 'Hide Cost of goods sold breakdown' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(rowByLabel(page, 'Other cost of goods sold')).toBeVisible();

    // Quarterly: quarter columns and the charted rows' "YoY growth" line.
    await financialsView(page).getByRole('button', { name: 'Quarterly' }).click();
    await expect(financialsView(page).getByRole('button', { name: 'Quarterly' })).toHaveAttribute('aria-pressed', 'true');
    await expect(columnHeaders.filter({ hasText: "Q2 '26" })).toHaveCount(1);
    await expect(rowByLabel(page, 'Total revenue')).toContainText('YoY growth');

    // Balance sheet has no TTM column.
    await financialsView(page).getByRole('tab', { name: 'Balance sheet' }).click();
    await expect(rowByLabel(page, 'Total assets')).toBeVisible();
    await expect(columnHeaders.filter({ hasText: 'TTM' })).toHaveCount(0);

    // At this width Segments is still a pill; it opens the segment revenue blocks.
    await sectionTabs(page).filter({ hasText: 'Segments' }).click();
    await expect(financialsView(page).getByRole('heading', { level: 2 })).toHaveText([
      'By source',
      'By country',
    ]);
  });

  // TradingView's DetailsChart (AAOI and KO, re-measured 2026-11-01): values map onto its 129px
  // pane between the outer rules, so with zero on the 4th rule every bar of both signs starts on
  // 104.75, painted from row 105 (its bar boxes land on whole pixels); the y labels are 17px HTML
  // line boxes from 8 above their value rows (re-measured 2026-11-07); a 0 or a value under a
  // pixel still draws a 1px bar.
  test("the Statements chart draws on TradingView's value and label rows, every bar at least 1px", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:AAOI');
    const chart = financialsView(page).locator('.fin-paged-chart svg.fin-chart');
    await expect(chart.locator('rect.fin-mark').first()).toBeVisible();
    // Each bar's painted box: its clip rect (BarMark), the mark run past the square end.
    const readFrame = () =>
      chart.evaluate((svg) => {
        const boxes = Array.from(svg.querySelectorAll('rect.fin-mark'), (mark) => {
          const clipId = mark.getAttribute('clip-path')?.slice(5, -1);
          const clip = (clipId && svg.querySelector(`[id="${clipId}"] rect`)) || mark;
          const top = Number(clip.getAttribute('y'));
          const height = Number(clip.getAttribute('height'));
          const isSquareOnTop = Number(mark.getAttribute('y')) < top;
          return { start: isSquareOnTop ? top : top + height, height };
        });
        return {
          barStarts: [...new Set(boxes.map((box) => box.start))],
          heights: boxes.map((box) => Math.round(box.height * 100) / 100),
        };
      });
    const income = await readFrame();
    // Each label's baseline where this window's 17px line box puts it, from its box top.
    expect(await readLabelBoxTops(chart, 'text.is-value', 17)).toEqual([
      0, 32.25, 64.5, 96.75, 129,
    ]);
    expect(await readLabelBoxTops(chart, 'text[text-anchor="middle"]', 17)).toEqual(
      Array.from({ length: 7 }, () => 145),
    );
    expect(income.barStarts).toEqual([105]);

    // Cash flow 2019: operating −1.75 M on a 220 M step is a 0.26px drop, drawn as TradingView's
    // 1px bar, its lower edge on the value (104.01 to 105.01, row 104); every 2019–2025 bar is
    // drawn.
    await financialsView(page).getByRole('tab', { name: 'Cash flow' }).click();
    await expect(chart.locator('rect.fin-mark')).toHaveCount(21);
    const cashFlow = await readFrame();
    expect(cashFlow.heights[0]).toBe(1);
    expect(cashFlow.barStarts[0]).toBe(104);
  });

  // TradingView's filmstrip draws pagers only when the columns overflow its seven visible items
  // (re-measured 2026-11-01): CRWV's four Statements years are 4 × 356.66 from x 40 at 1916 with
  // no pager, while AAOI's Quarterly pages between 28px pagers at x 40 and x 1498.
  test('a six-year history draws no pager and divides the whole plot; a longer one pages', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1916, height: 1038 });
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:NVDA');
    const view = financialsView(page);
    const chart = view.locator('.fin-paged-chart svg.fin-chart');
    // SEC's FY2021 to FY2026 under TradingView's labels: its year to January 2026 is "2025".
    await expect(chart).toHaveAccessibleName('Income statement, annual, 2020 to 2025');
    await expect(view.getByRole('button', { name: /^(Earlier|Later) periods$/ })).toHaveCount(0);
    const readPlacement = () =>
      chart.evaluate((svg) => {
        const grid = svg.querySelector('rect.fin-grid');
        const frame = svg.closest('.fin-paged')?.getBoundingClientRect();
        return {
          plotWidth: Number(grid?.getAttribute('width')),
          labels: Array.from(svg.querySelectorAll('text[text-anchor="middle"]'), (label) =>
            Number(label.getAttribute('x')),
          ),
          svgLeft: svg.getBoundingClientRect().left - (frame?.left ?? 0),
          svgWidth: svg.getBoundingClientRect().width,
          frameWidth: frame?.width ?? 0,
        };
      });
    const short = await readPlacement();
    // The SVG fills the frame from its left edge (the content's x 40), the pagers' 72 included.
    expect(short.svgLeft).toBe(0);
    expect(Math.abs(short.svgWidth - short.frameWidth)).toBeLessThanOrEqual(1);
    const pitch = short.plotWidth / 6;
    expect(short.labels).toHaveLength(6);
    short.labels.forEach((x, index) =>
      expect(Math.abs(x - (index + 0.5) * pitch)).toBeLessThanOrEqual(0.02),
    );

    // Quarterly holds 26 quarters: seven a page between the pagers, the plot 72 narrower.
    await view.getByRole('button', { name: 'Quarterly' }).click();
    await expect(view.getByRole('button', { name: 'Later periods' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expect(view.getByRole('button', { name: 'Earlier periods' })).toHaveAttribute(
      'aria-disabled',
      'false',
    );
    const paged = await readPlacement();
    expect(paged.labels).toHaveLength(7);
    expect(Math.round(short.svgWidth - paged.svgWidth)).toBe(72);
  });

  test("the view takes TradingView's font with tabular figures, and its y labels set the axis column", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:AAOI');
    const chart = financialsView(page).locator('svg.fin-chart[aria-label^="Income statement"]');
    await expect(chart.locator('rect.fin-mark').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    // The family is read through canvas text, not the CSS name: the view's stack renders in a
    // system font, not the app's Rubik. Every text takes tabular, lining figures, labels included.
    const type = await financialsView(page).evaluate((view) => {
      const style = getComputedStyle(view);
      const context = document.createElement('canvas').getContext('2d')!;
      const measure = (family: string) => {
        context.font = `400 16px ${family}`;
        return context.measureText('Income statement 1,234.56').width;
      };
      const label = view.querySelector('.fin-subtabs [role="tab"]')!;
      const probe = (text: string) => {
        const span = document.createElement('span');
        span.textContent = text;
        label.append(span);
        const width = span.getBoundingClientRect().width;
        span.remove();
        return width;
      };
      return {
        features: style.fontFeatureSettings,
        rendering: style.textRendering,
        viewWidth: measure(style.fontFamily),
        rubikWidth: measure(getComputedStyle(document.body).fontFamily),
        labelFeatures: getComputedStyle(label).fontFeatureSettings,
        ones: probe('1111'),
        zeros: probe('0000'),
      };
    });
    expect(type.features).toBe('"lnum", "tnum"');
    expect(type.labelFeatures).toBe('"lnum", "tnum"');
    expect(type.rendering).toBe('auto');
    expect(type.viewWidth).not.toBeCloseTo(type.rubikWidth, 0);
    expect(type.ones).toBeCloseTo(type.zeros, 1);

    // The y label column is the widest label as rendered (tabular figures included), rounded up to
    // a layout unit (a 64th of a px), 16 off the plot: TradingView's own rule ("−200.00 M" 61.09 at
    // 12px in its font).
    const axis = await chart.evaluate((svg) => {
      const width = (svg as SVGSVGElement).viewBox.baseVal.width;
      const plotRight = Math.max(
        ...[...svg.querySelectorAll('rect.fin-grid')].map(
          (rule) => Number(rule.getAttribute('x')) + Number(rule.getAttribute('width')),
        ),
      );
      const labels = [...svg.querySelectorAll('text')].filter(
        (text) => text.getAttribute('text-anchor') === 'end',
      );
      const widest = Math.max(...labels.map((text) => text.getComputedTextLength()));
      return { column: width - 16 - plotRight, widest: Math.ceil(widest * 64 - 1e-4) / 64 };
    });
    // The grid's end is written to two decimals.
    expect(Math.abs(axis.column - axis.widest)).toBeLessThanOrEqual(0.005);

    // The chart tooltip lives outside the view and takes the same type.
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.9, box.y + 60);
    const tip = page.locator('.fin-tip');
    await expect(tip).toBeVisible();
    const tipType = await tip.evaluate((node) => {
      const style = getComputedStyle(node);
      return [style.fontFamily, style.fontFeatureSettings];
    });
    const viewFamily = await financialsView(page).evaluate(
      (view) => getComputedStyle(view).fontFamily,
    );
    expect(tipType).toEqual([viewFamily, '"lnum", "tnum"']);
  });

  // TradingView's light palette (re-measured 2026-10-27 at windows 801, 1101 and 1916): black ink,
  // pills on #f2f2f2 with the committed one #1a1a1a and white, the segment's resting label #464646
  // on an 18px line, and the chart tooltip #2b2b2b with white ink in both themes. Dark: the committed
  // pill #f2f2f2 with black ink, a hovered pill's ink white. The chart grid is #f2f2f2 (re-measured
  // 2026-10-31 at 1916 and 801).
  test("the light view takes TradingView's inks and pills, and the tooltip is #2b2b2b in both themes", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:AAOI');
    await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('header.chart-topbar .fin-header .fin-title')).toHaveCSS('color', 'rgb(0, 0, 0)');

    const committed = sectionTabs(page).filter({ hasText: 'Statements' });
    const rest = sectionTabs(page).filter({ hasText: 'Overview' });
    await expect(committed).toHaveCSS('background-color', 'rgb(26, 26, 26)');
    await expect(committed).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(rest).toHaveCSS('background-color', 'rgb(242, 242, 242)');
    await expect(rest).toHaveCSS('color', 'rgb(0, 0, 0)');
    await rest.hover();
    await expect(rest).toHaveCSS('background-color', 'rgb(235, 235, 235)');
    await expect(rest).toHaveCSS('color', 'rgb(0, 0, 0)');
    await committed.hover();
    await expect(committed).toHaveCSS('background-color', 'rgb(26, 26, 26)');
    const statementPill = financialsView(page)
      .getByRole('tablist', { name: 'Statement' })
      .getByRole('tab', { selected: true });
    await expect(statementPill).toHaveCSS('background-color', 'rgb(26, 26, 26)');

    const period = financialsView(page).getByRole('group', { name: 'Period' });
    await expect(period.locator('.fin-segment-btn[aria-pressed="true"]')).toHaveCSS('color', 'rgb(0, 0, 0)');
    await expect(period.locator('.fin-segment-btn[aria-pressed="false"]')).toHaveCSS('color', 'rgb(70, 70, 70)');
    await expect(period.locator('.fin-segment-btn').first()).toHaveCSS('line-height', '18px');

    const chart = financialsView(page).locator('svg.fin-chart[aria-label^="Income statement"]');
    await expect(chart.locator('rect.fin-mark').first()).toBeVisible();
    await expect(chart.locator('rect.fin-grid').first()).toHaveCSS('fill', 'rgb(242, 242, 242)');
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.9, box.y + 60);
    const tooltip = page.locator('.fin-tip .fin-tooltip');
    await expect(tooltip).toHaveCSS('background-color', 'rgb(43, 43, 43)');
    await expect(tooltip).toHaveCSS('color', 'rgb(255, 255, 255)');
    // The dark --fin-* block keeps the same tooltip and takes TradingView's dark committed pill.
    await page.locator('.chart-terminal').evaluate((terminal) => terminal.setAttribute('data-theme', 'dark'));
    await expect(tooltip).toHaveCSS('background-color', 'rgb(43, 43, 43)');
    await expect(tooltip).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(committed).toHaveCSS('background-color', 'rgb(242, 242, 242)');
    await expect(committed).toHaveCSS('color', 'rgb(0, 0, 0)');
    await rest.hover();
    await expect(rest).toHaveCSS('color', 'rgb(255, 255, 255)');
    await committed.hover();
    await expect(committed).toHaveCSS('background-color', 'rgb(242, 242, 242)');
    await expect(committed).toHaveCSS('color', 'rgb(0, 0, 0)');
  });

  // TradingView's black theme (re-measured 2026-10-27 at windows 1301 and 1916, AAOI and AAPL): a
  // #000 page with #b8b8b8 ink; pills on #222 hovering #2b2b2b with white ink; the segment's
  // white label on a #464646 thumb with a 0 0 6px black shadow in a #222 track (pills and track
  // #1a1a1a until early November, TradingView's --color-cold-gray-800, re-measured 2026-11-07,
  // where its pill hover reads #303030, left to the grey-ramp follow-up); the search ring
  // and divider #464646; charted rows #132042 over a #131313 rule, as is the row just above one;
  // plain rows with no hover band; the column band #1a1a1a at 50%; a black seam; the chart grid
  // #222222, not the row rule (re-measured 2026-11-06 at 801 to 1916). The plain rows' rule is
  // #303030, TradingView's --color-cold-gray-750 since early November (#2b2b2b until then;
  // re-measured 2026-11-07 on JPM and AAOI at 1916 and 801).
  test("the dark view takes TradingView's black theme", async ({ page }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:AAOI');
    await page.locator('.chart-terminal').evaluate((terminal) => terminal.setAttribute('data-theme', 'dark'));
    const view = financialsView(page);
    await expect(view).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    await expect(page.locator('header.chart-topbar .fin-header .fin-title')).toHaveCSS('color', 'rgb(184, 184, 184)');

    const rest = sectionTabs(page).filter({ hasText: 'Overview' });
    await expect(rest).toHaveCSS('background-color', 'rgb(34, 34, 34)');
    await expect(rest).toHaveCSS('color', 'rgb(184, 184, 184)');
    await rest.hover();
    await expect(rest).toHaveCSS('background-color', 'rgb(43, 43, 43)');
    await expect(rest).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(view.locator('.fin-round-btn')).toHaveCSS('border-top-color', 'rgb(70, 70, 70)');
    await expect(view.locator('.fin-tabbar-divider')).toHaveCSS('background-color', 'rgb(70, 70, 70)');

    const period = view.getByRole('group', { name: 'Period' });
    await expect(period).toHaveCSS('background-color', 'rgb(34, 34, 34)');
    const pressed = period.locator('.fin-segment-btn[aria-pressed="true"]');
    await expect(pressed).toHaveCSS('background-color', 'rgb(70, 70, 70)');
    await expect(pressed).toHaveCSS('box-shadow', 'rgb(0, 0, 0) 0px 0px 6px 0px');
    await expect(pressed).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(period.locator('.fin-segment-btn[aria-pressed="false"]')).toHaveCSS('color', 'rgb(184, 184, 184)');

    // The chart first: hovering a row below scrolls the chart out of the view.
    const chart = view.locator('svg.fin-chart[aria-label^="Income statement"]');
    await expect(chart.locator('rect.fin-mark').first()).toBeVisible();
    await expect(chart.locator('rect.fin-grid').first()).toHaveCSS('fill', 'rgb(34, 34, 34)');
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.9, box.y + 60);
    await expect(chart.locator('.fin-band')).toHaveCSS('fill', 'rgba(26, 26, 26, 0.5)');

    const charted = rowByLabel(page, 'Total revenue').locator('td:not(.fin-fill)').first();
    await expect(charted).toHaveCSS('background-color', 'rgb(19, 32, 66)');
    await expect(charted).toHaveCSS('border-bottom-color', 'rgb(19, 19, 19)');
    const beforeCharted = statementTable(page).locator('tr.before-charted').first().locator('td:not(.fin-fill)').first();
    await expect(beforeCharted).toHaveCSS('border-bottom-color', 'rgb(19, 19, 19)');
    const plainRow = statementTable(page).locator('tr.fin-row:not(.is-charted):not(.before-charted)').first();
    const plainCell = plainRow.locator('td:not(.fin-fill)').last();
    await expect(plainCell).toHaveCSS('border-bottom-color', 'rgb(48, 48, 48)');
    await plainCell.hover();
    await expect(plainCell).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    await expect(plainRow.locator('th.lead')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    // The table opens on its newest columns, so the frozen column shows its seam.
    expect((await readSeam(plainRow))?.shadow).toBe('rgb(0, 0, 0) 0px 0px 6px 0px');
  });

  // TradingView's header logo (re-measured 2026-10-31 at 1916, AAOI and SPY, both themes): the
  // ticker's first letter (re-measured 2026-11-01: KO's is K) at 11/700/16 in a 20px circle,
  // #636363 on #1a1a1a in dark and white on #ebebeb in light, with the symbol's image laid over it
  // when one loads. The mocks carry no image, so the letter shows; the widget bar logo's own
  // fallback stays hidden.
  test("the header's logo is TradingView's letter in both themes", async ({ page }) => {
    await installFinancialsMocks(page);
    const read: Record<string, unknown> = {};
    for (const theme of ['light', 'dark'] as const) {
      await page.goto('/?symbol=STOCK:AAOI');
      await expect(page.locator('.wb-details')).toBeVisible();
      await setChartThemeThroughLayout(page, theme);
      await openMetricsRow(page, 'Financials');
      const logo = page.locator('header.chart-topbar .fin-header .fin-logo');
      await expect(logo).toBeVisible();
      read[theme] = await logo.evaluate((node) => {
        const style = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        const fallback = node.querySelector('.symbol-logo-fallback');
        return {
          letter: [...node.childNodes]
            .filter((child) => child.nodeType === Node.TEXT_NODE)
            .map((child) => child.textContent)
            .join(''),
          size: [box.width, box.height],
          type: `${style.fontSize}/${style.fontWeight}/${style.lineHeight}`,
          fill: style.backgroundColor,
          ink: style.color,
          hidden: node.getAttribute('aria-hidden'),
          fallback: fallback ? getComputedStyle(fallback).display : null,
        };
      });
    }
    const letter = { letter: 'A', size: [20, 20], type: '11px/700/16px', hidden: 'true', fallback: 'none' };
    expect(read).toEqual({
      light: { ...letter, fill: 'rgb(235, 235, 235)', ink: 'rgb(255, 255, 255)' },
      dark: { ...letter, fill: 'rgb(34, 34, 34)', ink: 'rgb(99, 99, 99)' },
    });

    // The ticker's letter, not the name's: "The Coca-Cola Company" is KO's.
    await openFinancials(page, 'STOCK:KO');
    await expect(page.locator('header.chart-topbar .fin-header .fin-title')).toContainText(
      'The Coca-Cola Company',
    );
    await expect
      .poll(() =>
        page.locator('header.chart-topbar .fin-header .fin-logo').evaluate((node) =>
          [...node.childNodes]
            .filter((child) => child.nodeType === Node.TEXT_NODE)
            .map((child) => child.textContent)
            .join(''),
        ),
      )
      .toBe('K');
  });

  // TradingView's Back to chart (re-measured 2026-11-01 at windows 801, 1101, 1301 and 1916, AAOI
  // and VXX, both themes): an icon-only 34 × 34 × at every width, padding 0 2, radius 8, its right
  // edge on Share's, hovering #f2f2f2 with black ink in light and #222 with white ink in dark (#1a1a1a
  // until early November, re-measured 2026-11-07).
  test("Back to chart is TradingView's icon-only × at every width", async ({ page }) => {
    await installFinancialsMocks(page);
    const read: Record<string, unknown> = {};
    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 1916, height: 1038 });
      await page.goto('/?symbol=STOCK:AAOI');
      await expect(page.locator('.wb-details')).toBeVisible();
      await setChartThemeThroughLayout(page, theme);
      await openMetricsRow(page, 'Financials');
      await expect(financialsView(page).locator('.fin-scroll h2').first()).toBeVisible();
      const back = page.getByRole('button', { name: 'Back to chart' });
      for (const windowWidth of [1916, 801]) {
        await page.setViewportSize({ width: windowWidth, height: 1038 });
        await expect
          .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
          .toBe(windowWidth - 350);
        await page.mouse.move(5, 1030);
        read[`${theme} ${windowWidth}`] = await back.evaluate((button) => {
          const view = document.querySelector('.fin-view')!.getBoundingClientRect();
          const share = document
            .querySelector('.fin-tabbar button[aria-label="Share link"]')!
            .getBoundingClientRect();
          const box = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          const paths = [...button.querySelectorAll('svg path')];
          return {
            size: [box.width, box.height],
            endGap: view.right - box.right,
            onShare: box.right === share.right && box.left === share.left,
            padding: style.padding,
            radius: style.borderRadius,
            text: button.textContent,
            glyph: paths.map((path) => [path.getAttribute('fill-rule'), path.getAttribute('d')]),
            rest: [style.backgroundColor, style.color, style.borderTopColor],
          };
        });
      }
      await back.hover();
      // TradingView's hovered × draws its 1px border in the fill too, so the corners are the fill's.
      read[`${theme} hover`] = await back.evaluate((button) => {
        const style = getComputedStyle(button);
        return [
          style.backgroundColor,
          style.color,
          [
            style.borderTopColor,
            style.borderRightColor,
            style.borderBottomColor,
            style.borderLeftColor,
          ],
        ];
      });
    }
    const glyph = [
      [
        'evenodd',
        'm21.354 7.354-.707-.708L14 13.293 7.354 6.646l-.708.708L13.293 14l-6.647 6.647.708.707L14 14.707l6.647 6.647q.352-.354.707-.707L14.707 14z',
      ],
    ];
    const clear = 'rgba(0, 0, 0, 0)';
    const shape = {
      size: [34, 34],
      onShare: true,
      padding: '0px 2px',
      radius: '8px',
      text: '',
      glyph,
    };
    expect(read).toEqual({
      'light 1916': { ...shape, endGap: 40, rest: [clear, 'rgb(0, 0, 0)', clear] },
      'light 801': { ...shape, endGap: 20, rest: [clear, 'rgb(0, 0, 0)', clear] },
      'light hover': ['rgb(242, 242, 242)', 'rgb(0, 0, 0)', Array(4).fill('rgb(242, 242, 242)')],
      'dark 1916': { ...shape, endGap: 40, rest: [clear, 'rgb(184, 184, 184)', clear] },
      'dark 801': { ...shape, endGap: 20, rest: [clear, 'rgb(184, 184, 184)', clear] },
      'dark hover': ['rgb(34, 34, 34)', 'rgb(255, 255, 255)', Array(4).fill('rgb(34, 34, 34)')],
    });
  });

  // TradingView's chart tooltip (re-measured 2026-10-27 at 1916, both themes): 18px rows whose label
  // and figure lines are 16, the unit 11/16 tracked 0.4px, and a 150ms linear fade on first show and
  // again on each new column, with no slide and no fade-out.
  test("the chart tooltip fades in per column and takes TradingView's row type", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:AAOI');
    const chart = financialsView(page).locator('svg.fin-chart[aria-label^="Income statement"]');
    await expect(chart.locator('rect.fin-mark').first()).toBeVisible();
    const box = (await chart.boundingBox())!;
    const tip = page.locator('.fin-tip');
    const tooltip = tip.locator('.fin-tooltip');

    // Record the layer on every frame from just before the pointer arrives.
    const record = () =>
      page.evaluate(() => {
        const samples: { node: Element | null; opacity: number | null }[] = [];
        (window as unknown as { finTipSamples: typeof samples }).finTipSamples = samples;
        const startedAt = performance.now();
        const tick = () => {
          const node = document.querySelector('.fin-tip');
          samples.push({ node, opacity: node ? Number(getComputedStyle(node).opacity) : null });
          if (performance.now() - startedAt < 600) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    const readFrames = () =>
      page.evaluate(() => {
        const samples = (
          window as unknown as {
            finTipSamples: { node: Element | null; opacity: number | null }[];
          }
        ).finTipSamples;
        const shown = samples.filter((sample) => sample.node !== null);
        return {
          nodes: new Set(shown.map((sample) => sample.node)).size,
          first: shown[0]?.opacity ?? null,
          last: shown.at(-1)?.opacity ?? null,
        };
      });
    // The live layer's fade, read from its animation rather than from sampled frames, so a slow
    // runner cannot miss the ramp: one CSS animation from opacity 0 to 1 over 150ms, linear.
    const readFade = () =>
      tip.evaluate((node) => {
        const style = getComputedStyle(node);
        const animations = node.getAnimations();
        const effect = animations[0]?.effect as KeyframeEffect | undefined;
        return {
          css: [style.animationName, style.animationDuration, style.animationTimingFunction],
          animations: animations.length,
          keyframes: effect?.getKeyframes().map((frame) => frame.opacity) ?? [],
          duration: effect?.getComputedTiming().duration ?? null,
          marked: node.hasAttribute('data-earlier-layer'),
        };
      });
    const fadeIn = {
      css: ['fin-tip-in', '0.15s', 'linear'],
      animations: 1,
      keyframes: ['0', '1'],
      duration: 150,
      marked: false,
    };

    await record();
    await page.mouse.move(box.x + box.width * 0.9, box.y + 60);
    await page.waitForTimeout(650);
    const firstShow = await readFrames();
    expect(firstShow.nodes).toBe(1);
    expect(firstShow.last).toBe(1);
    expect(await readFade()).toEqual(fadeIn);

    // Rows 18 tall, their lines 16; the unit tracked 0.4px on a 16px line.
    await expect(tooltip.locator('.label').first()).toHaveCSS('line-height', '16px');
    await expect(tooltip.locator('.value').first()).toHaveCSS('line-height', '16px');
    const unit = tooltip.locator('.fin-unit').first();
    await expect(unit).toHaveCSS('letter-spacing', '0.4px');
    await expect(unit).toHaveCSS('line-height', '16px');
    const rows = await tooltip.evaluate((node) => ({
      height: node.getBoundingClientRect().height,
      rows: node.querySelectorAll(':scope > .label').length,
    }));
    expect(rows.height).toBeCloseTo(rows.rows * 18 + 12, 1);

    // The next column mounts a new layer, which fades in again.
    await tip.evaluate((node) => node.setAttribute('data-earlier-layer', ''));
    await page.mouse.move(box.x + box.width * 0.7, box.y + 60);
    await expect(page.locator('.fin-tip[data-earlier-layer]')).toHaveCount(0);
    await expect(tip).toHaveCount(1);
    await expect(tip).toHaveCSS('opacity', '1');
    expect(await readFade()).toEqual(fadeIn);

    // Leaving removes it at once: no frame shows a fading-out layer.
    await record();
    await page.mouse.move(box.x + box.width * 0.7, box.y - 200);
    await page.waitForTimeout(300);
    const left = await readFrames();
    expect(left.nodes).toBeLessThanOrEqual(1);
    if (left.nodes === 1) expect([left.first, left.last]).toEqual([1, 1]);
    await expect(tip).toHaveCount(0);
  });

  test('the statements scroll inside the view under a pinned header row', async ({ page }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:AAOI');
    await expect(rowByLabel(page, 'Total revenue')).toBeVisible();

    // The view never grows the page: the stage keeps the window's height and the scroller scrolls.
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
    // Scrolled to the end, the table's header row sits at the top of the scroller.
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

  test('Shift+Tab up the table never leaves a chevron under the pinned header row', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:AAOI');
    const chevron = (label: string) =>
      financialsView(page).getByRole('button', { name: `Show ${label} breakdown` });
    await expect(chevron('Cost of goods sold')).toBeVisible();

    // A chevron the header covers scrolls clear of it (WCAG 2.4.11).
    await shiftTabOntoCoveredControl(
      chevron('Operating expenses (excl. COGS)'),
      chevron('Non-operating income (total)'),
    );
    expect(
      await readGapBelowTableHead(chevron('Operating expenses (excl. COGS)')),
    ).toBeGreaterThanOrEqual(0);

    // The header's own filing links are never covered: with the header stuck, Shift+Tab from the
    // first chevron moves onto the newest filing link without a scroll.
    const scroller = financialsView(page).locator('.fin-scroll');
    const readScroll = () =>
      scroller.evaluate((element) => ({
        scrollTop: element.scrollTop,
        headTop:
          element.querySelector('.fin-table-head')!.getBoundingClientRect().top -
          element.getBoundingClientRect().top,
      }));
    await scroller.evaluate((element) => {
      const block = element.querySelector('.fin-table-block')!;
      element.scrollTop += block.getBoundingClientRect().top - element.getBoundingClientRect().top + 10;
    });
    await chevron('Cost of goods sold').evaluate((element: HTMLElement) =>
      element.focus({ preventScroll: true }),
    );
    expect(await readGapBelowTableHead(chevron('Cost of goods sold'))).toBeGreaterThanOrEqual(0);
    const beforeLink = await readScroll();
    expect(beforeLink.headTop).toBe(0);
    await page.keyboard.press('Shift+Tab');
    await expect(statementTable(page).getByRole('link', { name: /2025/ })).toBeFocused();
    expect(await readScroll()).toEqual(beforeLink);
  });

  // At 1100 the header is narrower than two label columns, so a link that Chromium centres on Tab
  // lands under the label cell.
  for (const width of [1280, 1100]) {
    test(`Tab along the header never leaves a filing link under the frozen Metrics cell at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 720 });
      await installFinancialsMocks(page);
      await openStatements(page, 'STOCK:AAOI');
      const links = statementTable(page).locator('.fin-table-head a.name');
      await expect(links.last()).toHaveText('2025');
      const linkCount = await links.count();
      const readScrollLefts = () =>
        statementTable(page).evaluate((block) => ({
          head: block.querySelector('.fin-table-head')!.scrollLeft,
          body: block.querySelector('.fin-table-body')!.scrollLeft,
        }));
      const opening = await readScrollLefts();

      // Every link takes focus in view and clear of the label column, 2px focus ring included
      // (WCAG 2.4.11), and the body follows the header.
      const pressOntoLink = async (key: 'Tab' | 'Shift+Tab', index: number) => {
        await page.keyboard.press(key);
        const link = links.nth(index);
        await expect(link).toBeFocused();
        await expect(link).toBeInViewport();
        expect(await readGapRightOfLabelColumn(link)).toBeGreaterThanOrEqual(2);
        const { head } = await readScrollLefts();
        await expect.poll(readScrollLefts).toEqual({ head, body: head });
      };
      await links.last().evaluate((element: HTMLElement) => element.focus({ preventScroll: true }));
      for (let index = linkCount - 2; index >= 0; index -= 1) {
        await pressOntoLink('Shift+Tab', index);
      }
      // The walk passed under the frozen column: the header scrolled toward the oldest years.
      expect((await readScrollLefts()).head).toBeLessThan(opening.head);
      for (let index = 1; index < linkCount; index += 1) {
        await pressOntoLink('Tab', index);
      }
    });
  }

  test('Back repaints a chart resized while the view covered it', async ({ page }) => {
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');
    await page.setViewportSize({ width: 1400, height: 820 });
    await page.getByRole('button', { name: 'Back to chart' }).click();

    // The backing store follows the new box, and the first frame after Back painted it.
    await expect
      .poll(() =>
        page.locator('.chart-stage canvas').first().evaluate((canvas: HTMLCanvasElement) => {
          const box = canvas.getBoundingClientRect();
          const context = canvas.getContext('2d')!;
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          const colours = new Set<number>();
          // A prime stride, so the samples do not land on one column of a canvas its multiple wide.
          for (let index = 0; index < pixels.length && colours.size < 3; index += 4 * 89) {
            colours.add((pixels[index]! << 16) | (pixels[index + 1]! << 8) | pixels[index + 2]!);
          }
          return {
            sized: canvas.width === Math.ceil(box.width * devicePixelRatio),
            painted: colours.size > 1,
          };
        }),
      )
      .toEqual({ sized: true, painted: true });
  });

  test("a multi-class issuer's per-share rows come from TradingView, drawn plain", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:BRK-B');

    // TradingView's per-share rows carry no badge (GOOGL, re-measured 2026-11-07); the model keeps
    // badgeSource, so get_financials still leaves them out.
    const dilutedEps = rowByLabel(page, 'Diluted earnings per share (diluted EPS)');
    await expect(dilutedEps).toBeVisible();
    await expect(statementTable(page).getByRole('img', { name: 'Source: TradingView' })).toHaveCount(
      0,
    );
  });

  test("KO's equity-method income is the Pretax equity in earnings row, as TradingView's", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:KO');

    // KO's pretax income includes it, so Equity in earnings is all empty and hidden (TradingView
    // prints —), and the figure sits two levels under Non-operating income: 1.44 to 2.03 B for
    // 2021-2025 there.
    await expect(rowByLabel(page, 'Pretax income')).toBeVisible();
    await expect(rowByLabel(page, 'Equity in earnings')).toHaveCount(0);
    await financialsView(page)
      .getByRole('button', { name: 'Show Non-operating income (total) breakdown' })
      .click();
    await financialsView(page)
      .getByRole('button', { name: 'Show Non-operating income, excl. interest expenses breakdown' })
      .click();
    const pretaxEquity = rowByLabel(page, 'Pretax equity in earnings');
    await expect(pretaxEquity).toContainText('1.44');
    await expect(pretaxEquity).toContainText('2.03');
  });

  test("JPM, a bank, draws TradingView's banking template: its rows, five series and two YoY lines", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:JPM');

    // TradingView's banking rows (report_type banking), collapsed: the top-level rows with SEC
    // figures, in TradingView's order (NYSE:JPM in-chart, 2026-11-01).
    const bodyLabels = statementTable(page).locator('tbody tr.fin-row th.lead');
    await expect(bodyLabels).toHaveText([
      'Net revenue',
      'Net interest income',
      'Non-interest income',
      'Provision for credit losses',
      'Net revenue after provisions',
      'Non-interest expense',
      'Net operating profit',
      'Non-operating income (expense)',
      'Pretax income',
      'Income tax expense',
      'Net income from continuing operations',
      'After tax other income/expense',
      'Net income',
      'Total revenue',
      'Dilution adjustment',
      'Preferred dividends',
      'Diluted net income available to common stockholders',
      'Basic EPS',
      'Diluted EPS',
      'Average basic shares outstanding',
      'Diluted shares outstanding',
    ]);
    await expect(
      financialsView(page).locator('.fin-legend').first().locator('.fin-chip'),
    ).toHaveText([
      'Net revenue',
      'Net revenue after provisions',
      'Net operating profit',
      'Pretax income',
      'Net income',
    ]);
    await expect(statementTable(page).locator('tr.fin-row.has-yoy th.lead')).toHaveText([
      'Net revenue',
      'Net income',
    ]);
    await expect(statementTable(page).locator('tr.fin-row.is-charted')).toHaveCount(5);
    // FY2024 and FY2025 from SEC (TradingView's FactSet figure is 177.33 B for 2024).
    await expect(rowByLabel(page, 'Net revenue')).toContainText('177.56');
    await expect(rowByLabel(page, 'Net revenue')).toContainText('182.45');
    // The participating securities' 344 M come out of Net income, as on TradingView (58.13 B).
    await expect(rowByLabel(page, 'Net income')).toContainText('58.13');
    await expect(rowByLabel(page, 'Net income')).toContainText(`${MINUS}2.32%`);
    await financialsView(page)
      .getByRole('button', { name: 'Show Net interest income breakdown' })
      .click();
    await expect(rowByLabel(page, 'Interest income')).toContainText('193.93');
    await expect(rowByLabel(page, 'Interest expense')).toContainText(`${MINUS}101.35`);

    await financialsView(page).getByRole('tab', { name: 'Balance sheet' }).click();
    await expect(
      financialsView(page).locator('.fin-legend').first().locator('.fin-chip'),
    ).toHaveText(['Total assets', 'Total liabilities']);
    await expect(statementTable(page).locator('tr.fin-row.has-yoy th.lead')).toHaveText([
      'Total assets',
      'Total liabilities',
      'Total liabilities & equity',
    ]);
    await financialsView(page)
      .getByRole('button', { name: 'Show Total liabilities breakdown' })
      .click();
    await expect(rowByLabel(page, 'Total deposits')).toContainText('2.41');
    await expect(rowByLabel(page, 'Loan losses (actual)')).toContainText('10.52');
    // TradingView's Quarterly balance sheet leaves its annual-only rows out.
    await financialsView(page).getByRole('button', { name: 'Show Total assets breakdown' }).click();
    await expect(rowByLabel(page, 'Interbank placements & reverse repos')).toBeVisible();
    await financialsView(page).getByRole('button', { name: 'Quarterly' }).click();
    await expect(rowByLabel(page, 'Total deposits')).toBeVisible();
    await expect(rowByLabel(page, 'Interbank placements & reverse repos')).toHaveCount(0);
    await expect(rowByLabel(page, 'Loan losses (actual)')).toHaveCount(0);
    await financialsView(page).getByRole('button', { name: 'Annual' }).click();

    await financialsView(page).getByRole('tab', { name: 'Cash flow' }).click();
    await expect(
      financialsView(page).locator('.fin-legend').first().locator('.fin-chip'),
    ).toHaveText([
      'Cash flow from operating activities',
      'Cash flow from investing activities',
      'Cash flow from financing activities',
    ]);
    await expect(rowByLabel(page, 'Net change in cash')).toContainText(`${MINUS}154.83`);
    await expect(rowByLabel(page, 'Miscellaneous funds')).toContainText('0.00');
    await financialsView(page)
      .getByRole('button', { name: 'Show Cash flow from financing activities breakdown' })
      .click();
    await expect(rowByLabel(page, 'Issuance/retirement of stock (net)')).toContainText(
      `${MINUS}26.18`,
    );
    await expect(rowByLabel(page, 'Issuance/retirement of debt (net)')).toContainText('102.58');
  });

  // TradingView (NYSE:JPM in-chart, re-measured 2026-11-07 and 2026-11-08 at 801 and 1916): no rule
  // under a table's last row; the chevron's arrow `M8 5l3.5 3.5L8 12` is a 1px stroke with butt
  // caps and miter joins; a row's cells sit 0.5 above its box (they take its height in the 39
  // above its hidden rule), their text 9 under their top. In Quarterly every YoY row has its
  // caption, charted or not (Total liabilities & equity). The label and the caption share a title
  // column as wide as the wider line, after the chevron when there is one, up to the label column
  // less its insets and the chevron's 16, so the caption's box is the label's (Total assets 76.78
  // over the caption's 68.39); under an expanded (700) label the caption stays 400. Under a 548
  // area (801) the label column is 200 on the banking tables too. Box widths are compared with the
  // text's own, never pinned: the text's width is the font's.
  test('statement tables: no last rule, a caption on every Quarterly YoY row, under the label', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await page.setViewportSize({ width: 1916, height: 1038 });
    await openStatements(page, 'STOCK:JPM');
    const lastCells = statementTable(page).locator('tbody tr.fin-row').last().locator('th, td');
    await expect(lastCells.first()).toHaveCSS('border-bottom-color', 'rgba(0, 0, 0, 0)');
    await expect(lastCells.last()).toHaveCSS('border-bottom-color', 'rgba(0, 0, 0, 0)');
    // The chevron is TradingView's arrow: a 1px stroke with butt caps and miter joins.
    const arrow = statementTable(page).locator('.fin-expand path').first();
    await expect(arrow).toHaveAttribute('d', 'M8 5l3.5 3.5L8 12');
    await expect(arrow).toHaveCSS('stroke-width', '1px');
    await expect(arrow).toHaveCSS('stroke-linecap', 'butt');
    await expect(arrow).toHaveCSS('stroke-linejoin', 'miter');
    // The first row's cells, 0.5 above the body's top, and their 18px line 8.5 under it.
    expect(
      await financialsView(page)
        .locator('.fin-table-body')
        .first()
        .evaluate((body) => {
          const top = body.getBoundingClientRect().top;
          const cells = body.querySelectorAll('tr.fin-row:first-child > :is(.lead, .num)');
          const offsets = [...cells].map((cell) => {
            const box = cell.getBoundingClientRect().top - top;
            return `${box} ${box + parseFloat(getComputedStyle(cell).paddingTop)}`;
          });
          return [...new Set(offsets)];
        }),
    ).toEqual(['-0.5 8.5']);

    await financialsView(page).getByRole('tab', { name: 'Balance sheet' }).click();
    await financialsView(page).getByRole('button', { name: 'Quarterly' }).click();
    const readCaption = (label: string) =>
      rowByLabel(page, label)
        .locator('th.lead')
        .evaluate((lead) => {
          const column = lead.querySelector('.fin-title-column');
          const label = column?.querySelector('.fin-title-text');
          const caption = column?.querySelector('.fin-yoy-label');
          if (!column || !label || !caption) return null;
          const readText = (element: Element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getBoundingClientRect();
          };
          const style = getComputedStyle(lead);
          const room =
            lead.clientWidth -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight) -
            (lead.querySelector('.fin-expand') ? 16 : 0);
          const box = caption.getBoundingClientRect();
          const wider = Math.min(room, Math.max(readText(label).width, readText(caption).width));
          return {
            x: Math.round(box.left - readText(label).left),
            // Layout widths are 1/64 px; a text range's need not be.
            isAsWide: Math.abs(box.width - wider) < 0.05,
            weights: [getComputedStyle(label).fontWeight, getComputedStyle(caption).fontWeight],
          };
        });
    const asTradingView = (weights = ['400', '400']) => ({ x: 0, isAsWide: true, weights });
    for (const label of ['Total assets', 'Total liabilities', 'Total liabilities & equity']) {
      expect(await readCaption(label), label).toEqual(asTradingView());
    }
    await expect(rowByLabel(page, 'Total liabilities & equity')).not.toHaveClass(/is-charted/);
    await financialsView(page).getByRole('button', { name: 'Show Total assets breakdown' }).click();
    expect(await readCaption('Total assets')).toEqual(asTradingView(['700', '400']));
    await financialsView(page).getByRole('button', { name: 'Hide Total assets breakdown' }).click();

    await page.setViewportSize({ width: 801, height: 1038 });
    await expect
      .poll(() =>
        rowByLabel(page, 'Total assets')
          .locator('th.lead')
          .evaluate((lead) => lead.getBoundingClientRect().width),
      )
      .toBe(200);
    for (const label of ['Total assets', 'Total liabilities', 'Total liabilities & equity']) {
      expect(await readCaption(label), label).toEqual(asTradingView());
    }
  });

  // TradingView (NYSE:JPM and NASDAQ:AAOI in-chart, re-measured 2026-11-07 at 801 and 1916, both
  // themes): once the table has scrolled off its oldest end, a 5px strip at the label column's
  // edge, twice its row's height, casts a 0 0 6px shade clipped to the 20px past the edge and to
  // its row (a body row's rule included, the head's 48 between its rules), so the shade is even
  // down the row. Ours: the filler cell, sticky at the edge, holds the strip as its ::after and
  // clips it to the row with its own overflow clip, which snaps to device pixels as TradingView's
  // overflow-hidden box does (a body row sits 0.5 off whole pixels); a body filler draws no rule,
  // so its clip is the whole row.
  test("the frozen column's seam is TradingView's strip at the label column's edge", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await page.setViewportSize({ width: 801, height: 1038 });
    await openStatements(page, 'STOCK:JPM');
    const seam = {
      gap: 0,
      position: 'sticky',
      content: '""',
      overflow: 'visible clip',
      shadow: 'rgb(235, 235, 235) 0px 0px 6px 0px',
      clip: 'inset(0px -20px 0px 5px)',
      box: ['-5px', '5px', '-24px', '-24px'],
    };
    // The table opens on its newest columns.
    expect(await readSeam(rowByLabel(page, 'Net interest income'))).toEqual({
      ...seam,
      rule: '0px',
    });
    const headRow = financialsView(page).locator('.fin-table-head thead tr');
    expect(await readSeam(headRow)).toEqual({ ...seam, rule: '1px' });

    // At its oldest end there is none.
    await financialsView(page)
      .locator('.fin-table-body')
      .evaluate((body) => {
        body.scrollLeft = 0;
        body.dispatchEvent(new Event('scroll'));
      });
    await expect
      .poll(async () => (await readSeam(rowByLabel(page, 'Net interest income')))?.content)
      .toBe('none');
  });

  test('a bank whose quote is not ready yet draws the industrial rows', async ({ page }) => {
    const jpm = readFinancialsFixture('jpm') as { sections: Record<string, unknown> };
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(route, {
          ...jpm,
          sections: { ...jpm.sections, quote: 'unavailable' },
        }),
    });
    await openStatements(page, 'STOCK:JPM');

    await expect(statementTable(page).locator('tbody tr.fin-row th.lead').first()).toHaveText(
      'Total revenue',
    );
    await expect(rowByLabel(page, 'Net revenue')).toHaveCount(0);
  });

  test("a depositary receipt reads TradingView's headline rows, with no ADR note", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:TSM');

    // TradingView prints only "Currency: USD" over an ADR's table: its figures are per ADR already
    // (TSM, re-measured 2026-11-07).
    await expect(statementTable(page).locator('thead')).toContainText('Currency: USD');
    await expect(financialsView(page)).not.toContainText('per ADR');
    await expect(financialsView(page).getByRole('tab', { name: 'Income statement' })).toHaveCount(0);
    await expect(rowByLabel(page, 'Capital expenditures')).toBeVisible();
    // TradingView periods are plain text: no SEC filing link.
    await expect(statementTable(page).getByRole('link')).toHaveCount(0);
    // Static period names over TradingView's period ends; TTM has no date line.
    await expect(
      statementTable(page).getByRole('columnheader').filter({ hasText: '2025' }),
    ).toContainText('Dec 2025');
    await expect(
      statementTable(page).getByRole('columnheader', { name: 'TTM' }).locator('.date'),
    ).toHaveCount(0);
    // Without statement pills the Annual | Quarterly segment keeps the row's right end.
    const rowBox = await financialsView(page).locator('.fin-subtabs').boundingBox();
    const segmentBox = await financialsView(page)
      .getByRole('group', { name: 'Period' })
      .boundingBox();
    expect(segmentBox!.x + segmentBox!.width).toBeCloseTo(rowBox!.x + rowBox!.width - 20, 0);
  });

  test('a symbol the worker is preparing polls until its statements arrive', async ({ page }) => {
    let calls = 0;
    await installFinancialsMocks(page, {
      financials: (route) => {
        calls += 1;
        if (calls === 1) {
          return fulfilFinancialsJson(
            route,
            {
              status: 'pending',
              symbol: 'AAOI',
              sections: { statements: 'pending', tradingview: 'pending' },
              retryAfterMs: 1_000,
            },
            { 'retry-after': '1' },
            202,
          );
        }
        return fulfilFinancialsJson(route, readFinancialsFixture('aaoi'));
      },
    });
    await openFinancials(page, 'STOCK:AAOI');

    await expect(financialsView(page).getByText('Preparing financial data for AAOI')).toBeVisible();
    await selectStatements(page);
    await expect(rowByLabel(page, 'Total revenue')).toBeVisible({ timeout: 10_000 });
    expect(calls).toBe(2);
  });

  test('a service failure offers Retry, which asks again', async ({ page }) => {
    let calls = 0;
    await installFinancialsMocks(page, {
      financials: (route) => {
        calls += 1;
        return calls === 1
          ? fulfilFinancialsJson(route, { error: 'unavailable' }, undefined, 503)
          : fulfilFinancialsJson(route, readFinancialsFixture('aaoi'));
      },
    });
    await openFinancials(page, 'STOCK:AAOI');

    const alert = financialsView(page).getByRole('alert');
    await expect(alert).toContainText("Couldn't load financial data for AAOI");
    await alert.getByRole('button', { name: 'Retry' }).click();
    await selectStatements(page);
    await expect(rowByLabel(page, 'Total revenue')).toBeVisible();
    expect(calls).toBe(2);
  });

  test('an expired session shows the sign-in card after one refresh', async ({ page }) => {
    let calls = 0;
    await installFinancialsMocks(page, {
      financials: (route) => {
        calls += 1;
        return fulfilFinancialsJson(route, { error: 'unauthorized' }, undefined, 401);
      },
    });
    await openFinancials(page, 'STOCK:AAOI');

    await expect(financialsView(page)).toContainText('Sign in to see financial data.');
    // One request, then one more with a refreshed session; never a loop.
    expect(calls).toBe(2);
  });

  test('a first request turned away by the rate limit shows Preparing, then the statements', async ({
    page,
  }) => {
    let calls = 0;
    await installFinancialsMocks(page, {
      financials: (route) => {
        calls += 1;
        return calls === 1
          ? fulfilFinancialsJson(route, { error: 'rate limited' }, { 'retry-after': '1' }, 429)
          : fulfilFinancialsJson(route, readFinancialsFixture('aaoi'));
      },
    });
    await openFinancials(page, 'STOCK:AAOI');

    await expect(financialsView(page).getByText('Preparing financial data for AAOI')).toBeVisible();
    await selectStatements(page);
    await expect(rowByLabel(page, 'Total revenue')).toBeVisible({ timeout: 10_000 });
  });

  // TradingView's ••• pill (52 × 34, a 28px three-dot glyph) and its More menu, flush under the pill
  // at its left edge; Share holds the bar's trailing end, so the menu stays inside the view
  // (DESIGN.md § Financials view, Layout).
  test('the overflow menu opens inside the analysis area at 451 and 751px', async ({ page }) => {
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');
    const overflowPill = financialsView(page).getByRole('button', { name: 'More sections' });
    const menu = page.getByRole('menu', { name: 'More sections' });
    const narrowAreas = [
      { windowWidth: 801, areaWidth: 451 },
      { windowWidth: 1101, areaWidth: 751 },
    ];
    for (const { windowWidth, areaWidth } of narrowAreas) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
      await overflowPill.click();
      await expect(menu).toBeVisible();
      const placement = await menu.evaluate((menuElement) => {
        const round = (value: number) => Math.round(value * 100) / 100;
        const menuBox = menuElement.getBoundingClientRect();
        const viewBox = menuElement.closest('section.fin-view')!.getBoundingClientRect();
        const pillBox = menuElement.previousElementSibling!.getBoundingClientRect();
        // A box can lie inside the view and still be painted under another layer.
        const topmost = document.elementFromPoint(
          menuBox.right - 2,
          menuBox.top + menuBox.height / 2,
        );
        const glyph = menuElement.previousElementSibling!.querySelector('svg')!;
        return {
          insideView:
            menuBox.left >= viewBox.left &&
            menuBox.right <= viewBox.right &&
            menuBox.bottom <= viewBox.bottom,
          leftEdgeFromPill: round(menuBox.left - pillBox.left),
          gapBelowPill: round(menuBox.top - pillBox.bottom),
          paintsItsRightEdge: topmost !== null && menuElement.contains(topmost),
          pill: [round(pillBox.width), round(pillBox.height)],
          glyph: [
            round(glyph.getBoundingClientRect().width),
            round(glyph.getBoundingClientRect().height),
            glyph.getAttribute('aria-hidden'),
          ],
        };
      });
      expect(placement).toEqual({
        insideView: true,
        leftEdgeFromPill: 0,
        gapBelowPill: 0,
        paintsItsRightEdge: true,
        pill: [52, 34],
        glyph: [28, 28, 'true'],
      });
      // TradingView's More menu (re-measured 2026-10-27 at 801 and 1101): white, radius 6, a 0 2px
      // 4px shadow, padding 6 0, a "More" title in #808080, 32px rows of black 14px hovering
      // #f2f2f2; the pill keeps the committed colours while the menu is open, under the pointer too.
      await expect(menu).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await expect(menu).toHaveCSS('box-shadow', 'rgba(0, 0, 0, 0.2) 0px 2px 4px 0px');
      await expect(menu).toHaveCSS('border-radius', '6px');
      await expect(menu).toHaveCSS('padding', '6px 0px');
      await expect(menu.locator('.fin-overflow-title')).toHaveText('More');
      await expect(menu.locator('.fin-overflow-title')).toHaveCSS('color', 'rgb(128, 128, 128)');
      const firstItem = menu.getByRole('menuitem').first();
      await expect(firstItem).toHaveCSS('color', 'rgb(0, 0, 0)');
      await expect(firstItem).toHaveCSS('font-size', '14px');
      expect((await firstItem.boundingBox())!.height).toBeCloseTo(32, 1);
      await firstItem.hover();
      await expect(firstItem).toHaveCSS('background-color', 'rgb(242, 242, 242)');
      await expect(firstItem).toHaveCSS('color', 'rgb(0, 0, 0)');
      // Dark (TradingView, 2026-10-27): the hovered row with #c9c9c9 ink, on #222 since early
      // November (re-measured 2026-11-07 on the Metrics menu).
      await page.locator('.chart-terminal').evaluate((terminal) => terminal.setAttribute('data-theme', 'dark'));
      await expect(firstItem).toHaveCSS('background-color', 'rgb(34, 34, 34)');
      await expect(firstItem).toHaveCSS('color', 'rgb(201, 201, 201)');
      await page.locator('.chart-terminal').evaluate((terminal) => terminal.setAttribute('data-theme', 'light'));
      await overflowPill.hover();
      await expect(overflowPill).toHaveCSS('background-color', 'rgb(26, 26, 26)');
      await expect(overflowPill).toHaveCSS('color', 'rgb(255, 255, 255)');
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
  });

  test('a narrow analysis area moves Segments into the overflow menu', async ({ page }) => {
    // 1100px of window leaves a 750px analysis area beside the widget bar.
    await page.setViewportSize({ width: 1100, height: 900 });
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');

    const segments = sectionTabs(page).filter({ hasText: 'Segments' });
    await expect(segments).toBeHidden();
    await financialsView(page).getByRole('button', { name: 'More sections' }).click();
    const menu = page.getByRole('menu', { name: 'More sections' });
    await menu.getByRole('menuitem', { name: 'Segments' }).click();
    await expect(
      financialsView(page).getByRole('img', {
        name: 'By source revenue, stacked by segment, 2019 to 2025',
      }),
    ).toBeVisible();
    // The selected pill is hidden, so the first visible pill keeps the tablist's tab stop.
    await expect(sectionTabs(page).filter({ hasText: 'Overview' })).toHaveAttribute('tabindex', '0');
    await financialsView(page).getByRole('button', { name: 'More sections' }).click();
    await expect(menu.getByRole('menuitem', { name: 'Segments' })).toHaveAttribute('aria-current', 'true');
  });

  // The ••• pill is a desktop window's: a phone window (≤767) keeps every pill in a row that
  // scrolls sideways, and a desktop window measures again (DESIGN.md § Financials view, Phone).
  test('a phone window keeps every pill in the row; a desktop window brings the ••• pill back', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');
    const overflowPill = financialsView(page).getByRole('button', { name: 'More sections' });
    const segments = sectionTabs(page).filter({ hasText: 'Segments' });
    await expect(overflowPill).toBeVisible();
    await expect(segments).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(overflowPill).toHaveCount(0);
    await expect(sectionTabs(page).filter({ visible: true })).toHaveCount(6);
    await expect(
      financialsView(page).locator('.fin-pill[data-clipped], .fin-pill[data-overflow]'),
    ).toHaveCount(0);

    await page.setViewportSize({ width: 1100, height: 900 });
    await expect(overflowPill).toBeVisible();
    await expect(segments).toBeHidden();
  });

  // The ••• pill follows the visible pills (financials-earnings-dividends.html, the 450 and 750
  // frames). 451 comes first, so the pills the menu took there must come back at 751.
  test('the overflow pill follows the last visible pill at 451 and 751px of analysis area', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');
    const visibleTabs = sectionTabs(page).filter({ visible: true });
    const overflowPill = financialsView(page).getByRole('button', { name: 'More sections' });
    const readGapAfterLastTab = async () => {
      const lastTab = await visibleTabs.last().boundingBox();
      const overflow = await overflowPill.boundingBox();
      return lastTab && overflow ? overflow.x - (lastTab.x + lastTab.width) : null;
    };
    const narrowAreas = [
      { windowWidth: 801, areaWidth: 451, tabs: ['Overview', 'Statements'] },
      {
        windowWidth: 1101,
        areaWidth: 751,
        tabs: ['Overview', 'Statements', 'Statistics', 'Dividends', 'Earnings'],
      },
    ];
    for (const { windowWidth, areaWidth, tabs } of narrowAreas) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
      await expect(visibleTabs).toHaveText(tabs);
      await expect.poll(readGapAfterLastTab).toBeCloseTo(8, 0);
    }
  });

  // TradingView's own row also carries an Estimates pill, which this view does not draw, so its
  // Segments leaves the row under an 898 area (re-measured 2026-10-31: 897 in the menu, 898 in the
  // row); ours follows that step (DESIGN.md § Financials view, Layout).
  test('Segments joins the ••• pill under an 898px analysis area, as on TradingView', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');
    const visibleTabs = sectionTabs(page).filter({ visible: true });
    const overflowPill = financialsView(page).getByRole('button', { name: 'More sections' });
    const fivePills = ['Overview', 'Statements', 'Statistics', 'Dividends', 'Earnings'];
    const areas = [
      { windowWidth: 1247, areaWidth: 897, tabs: fivePills, overflowCount: 1 },
      { windowWidth: 1248, areaWidth: 898, tabs: [...fivePills, 'Segments'], overflowCount: 0 },
    ];
    for (const { windowWidth, areaWidth, tabs, overflowCount } of areas) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
      await expect(visibleTabs).toHaveText(tabs);
      await expect(overflowPill).toHaveCount(overflowCount);
    }
  });

  // TradingView's side gap (re-measured 2026-10-31; the analysis area is the window − 350): 20
  // under a 1214 area, 40 from 1214, 100 from 1854. The header and the tab bar pad it, the search
  // button and the first heading start at it, Overview sits 55 past it, and Share ends at the area
  // less it. The first heading sits 16 under the tab bar's 9px margin under a 1214 area and 24
  // from 1214, TradingView's --v-rhythm-header-3-space (re-measured 2026-11-01; DESIGN.md §
  // Financials view, Layout). Its spacing-4 sets the gap between Overview sections, 48 under 1214,
  // 64 to 1373 and 80 from 1374 (re-measured 2026-11-01 at areas 1213, 1214 and 1374). Share and
  // the × (Back to chart) end at the area less the gap, one above the other.
  test("the side gap steps at TradingView's 1214 and 1854px analysis areas", async ({ page }) => {
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');
    // The lazy chunk's fallback has no tab bar: wait for the Overview's first heading.
    await expect(financialsView(page).locator('.fin-scroll h2').first()).toBeVisible();
    const areas = [
      { windowWidth: 1563, areaWidth: 1213, gap: 20, headingTop: 9 + 16, sectionGap: 48 },
      { windowWidth: 1564, areaWidth: 1214, gap: 40, headingTop: 9 + 24, sectionGap: 64 },
      { windowWidth: 1723, areaWidth: 1373, gap: 40, headingTop: 9 + 24, sectionGap: 64 },
      { windowWidth: 1724, areaWidth: 1374, gap: 40, headingTop: 9 + 24, sectionGap: 80 },
      { windowWidth: 2203, areaWidth: 1853, gap: 40, headingTop: 9 + 24, sectionGap: 80 },
      { windowWidth: 2204, areaWidth: 1854, gap: 100, headingTop: 9 + 24, sectionGap: 80 },
    ];
    for (const { windowWidth, areaWidth, gap, headingTop, sectionGap } of areas) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
      const read = await financialsView(page).evaluate((viewElement) => {
        const view = viewElement.getBoundingClientRect();
        const round = (value: number) => Math.round(value * 100) / 100;
        const left = (element: Element) => round(element.getBoundingClientRect().left - view.left);
        const tabBar = viewElement.querySelector('.fin-tabbar')!;
        const share = tabBar.querySelector('button[aria-label="Share link"]')!;
        const headerRow = document.querySelector('.fin-header-row')!;
        const back = headerRow.querySelector('button[aria-label="Back to chart"]')!;
        return {
          header: `${getComputedStyle(headerRow).paddingLeft} ${getComputedStyle(headerRow).paddingRight}`,
          logo: left(headerRow.querySelector('.fin-logo')!),
          search: left(tabBar.querySelector('.fin-round-btn')!),
          overview: left(tabBar.querySelector('[role="tab"]')!),
          shareEnd: round(view.right - share.getBoundingClientRect().right),
          backEnd: round(view.right - back.getBoundingClientRect().right),
          heading: left(viewElement.querySelector('.fin-scroll h2')!),
          headingTop: round(
            viewElement.querySelector('.fin-scroll h2')!.getBoundingClientRect().top -
              tabBar.getBoundingClientRect().bottom,
          ),
          sectionGap: round(
            viewElement.querySelector('.fin-scroll > .fin-section:nth-child(2)')!.getBoundingClientRect().top -
              viewElement.querySelector('.fin-scroll > .fin-section:first-child')!.getBoundingClientRect().bottom,
          ),
        };
      });
      expect(read, `area ${areaWidth}`).toEqual({
        header: `${gap}px ${gap}px`,
        logo: gap,
        search: gap,
        overview: gap + 55,
        shareEnd: gap,
        backEnd: gap,
        heading: gap,
        headingTop,
        sectionGap,
      });
    }
  });

  // TradingView's rhythm on the other tabs (re-measured 2026-11-01 at areas 1213, 1214 and 1374;
  // DESIGN.md § Financials view, Layout): the first content 16 under the tab bar's 9px margin
  // under a 1214 area and 24 from it (header-3), so Earnings' facts and Segments' first block sit
  // 25, then 33, under the tab bar, and Statements' chart 8 lower from 1214; Earnings' table 16,
  // then 24, under its chart legend; the Segments blocks and each table under its legend 32 under
  // 1214, 40 to 1373 and 48 from 1374 (spacing-5).
  test("Earnings, Segments and Statements step with TradingView's vertical rhythm", async ({ page }) => {
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');
    await expect(financialsView(page).locator('.fin-scroll h2').first()).toBeVisible();
    const areas = [
      { windowWidth: 1563, areaWidth: 1213, firstTop: 9 + 16, earningsTable: 16, segmentsGap: 32 },
      { windowWidth: 1564, areaWidth: 1214, firstTop: 9 + 24, earningsTable: 24, segmentsGap: 40 },
      { windowWidth: 1723, areaWidth: 1373, firstTop: 9 + 24, earningsTable: 24, segmentsGap: 40 },
      { windowWidth: 1724, areaWidth: 1374, firstTop: 9 + 24, earningsTable: 24, segmentsGap: 48 },
    ];
    const setArea = async (windowWidth: number, areaWidth: number) => {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
    };
    const readTab = () =>
      financialsView(page).evaluate((viewElement) => {
        const tabBarBottom = viewElement.querySelector('.fin-tabbar')!.getBoundingClientRect().bottom;
        const scroll = viewElement.querySelector('.fin-scroll')!;
        const below = (element: Element) => element.getBoundingClientRect().top - tabBarBottom;
        const tableUnderLegend = (chart: Element | null) =>
          chart
            ? chart.nextElementSibling!.getBoundingClientRect().top -
              chart.querySelector('.fin-legend')!.getBoundingClientRect().bottom
            : null;
        const blocks = [...scroll.querySelectorAll('.fin-seg-block')];
        const pagedChart = scroll.querySelector('.fin-paged-chart svg');
        return {
          firstTop: below(scroll.firstElementChild!),
          earningsTable: tableUnderLegend(scroll.querySelector('.fin-metric-chart')),
          segmentsTable: tableUnderLegend(scroll.querySelector('.fin-seg-chart')),
          segmentsGap:
            blocks.length > 1
              ? blocks[1].getBoundingClientRect().top - blocks[0].getBoundingClientRect().bottom
              : null,
          chartTop: pagedChart ? below(pagedChart) : null,
        };
      });

    for (const tab of ['Earnings', 'Segments', 'Statements'] as const) {
      await setArea(1916, 1566);
      const pill = sectionTabs(page).filter({ hasText: tab });
      await pill.click();
      await expect(pill).toHaveAttribute('aria-selected', 'true');
      const ready = {
        Earnings: '.fin-metric-chart .fin-legend',
        Segments: '.fin-seg-block + .fin-seg-block .fin-seg-chart',
        Statements: '.fin-paged-chart svg',
      }[tab];
      await expect(financialsView(page).locator(ready).first()).toBeVisible();
      let chartTopAt1213 = 0;
      for (const { windowWidth, areaWidth, firstTop, earningsTable, segmentsGap } of areas) {
        await setArea(windowWidth, areaWidth);
        const read = await readTab();
        const where = `${tab}, area ${areaWidth}`;
        if (tab === 'Earnings') {
          expect({ firstTop: read.firstTop, table: read.earningsTable }, where).toEqual({
            firstTop,
            table: earningsTable,
          });
        } else if (tab === 'Segments') {
          expect(
            { firstTop: read.firstTop, gap: read.segmentsGap, table: read.segmentsTable },
            where,
          ).toEqual({ firstTop, gap: segmentsGap, table: segmentsGap });
        } else if (areaWidth === 1213) {
          chartTopAt1213 = read.chartTop!;
        } else {
          expect(read.chartTop! - chartTopAt1213, where).toBe(8);
        }
      }
    }
  });

  // TradingView's in-chart statement row (DESIGN.md § Financials view, Layout): a statement pill
  // that does not fit joins a ••• pill whole, never clipped, and the period segment takes its own
  // row 16 under the pills, at the left, when the two do not fit together.
  test('a narrow analysis area moves the statement pills that do not fit into a ••• menu', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    // The thresholds are content fits read from the rendered pills, as TradingView's are: the
    // three pills, 8 apart, inside 20 a side (455.68 in TradingView's font on macOS), and the
    // segment beside them with its own 20 a side (680.68). Text widths depend on the platform's
    // system font, so the widths below are derived from the measured pills, not pinned.
    await page.setViewportSize({ width: 1917, height: 1038 });
    await openStatements(page, 'STOCK:AAOI');
    const fit = await financialsView(page).evaluate((view) => {
      const pills = [...view.querySelectorAll('.fin-subtabs [role="tab"]')].map(
        (pill) => pill.getBoundingClientRect().width,
      );
      const segment = view.querySelector('.fin-subtabs .fin-segment')!.getBoundingClientRect();
      const pillsArea =
        20 + pills.reduce((sum, width) => sum + width, 0) + 8 * (pills.length - 1) + 20;
      return {
        pillsArea,
        rowArea: pillsArea + 20 + segment.width + 20,
        chrome: window.innerWidth - view.getBoundingClientRect().width,
      };
    });
    const setArea = async (area: number) => {
      await page.setViewportSize({ width: area + fit.chrome, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(area);
    };
    const narrowArea = Math.floor(fit.pillsArea) - 5;
    await setArea(narrowArea);
    const statementTabs = financialsView(page)
      .getByRole('tablist', { name: 'Statement' })
      .getByRole('tab');
    const visibleStatementTabs = statementTabs.filter({ visible: true });
    const overflowPill = financialsView(page).getByRole('button', { name: 'More statements' });
    const segment = financialsView(page).getByRole('group', { name: 'Period' });
    const readRow = () =>
      financialsView(page).evaluate((view) => {
        const viewBox = view.getBoundingClientRect();
        const box = (element: Element | null) => {
          const rect = element!.getBoundingClientRect();
          return {
            left: rect.left - viewBox.left,
            right: rect.right - viewBox.left,
            top: rect.top,
            bottom: rect.bottom,
          };
        };
        const row = view.querySelector('.fin-subtabs [role="tablist"]')!;
        const pills = [...row.querySelectorAll('[role="tab"]')].filter(
          (pill) => pill.getClientRects().length > 0,
        );
        return {
          rowRight: box(row).right,
          pills: pills.map(box),
          overflow:
            view.querySelector('.fin-subtabs .is-overflow') &&
            box(view.querySelector('.fin-subtabs .is-overflow')),
          segment: box(view.querySelector('.fin-subtabs .fin-segment')),
        };
      });

    // Under the pills' fit (450 on macOS): Cash flow is in the menu; the ••• pill follows Balance
    // sheet by 8 and nothing is cut.
    await expect(visibleStatementTabs).toHaveText(['Income statement', 'Balance sheet']);
    await expect(overflowPill).toBeVisible();
    let row = await readRow();
    expect(row.overflow!.left - row.pills[1].right).toBeCloseTo(8, 0);
    for (const pill of row.pills) expect(pill.right).toBeLessThanOrEqual(row.rowRight);
    // The segment on its own row 16 under the pills, at the left.
    expect(row.segment.left).toBe(20);
    expect(row.segment.top - row.pills[0].bottom).toBeCloseTo(16, 0);

    // The menu opens Cash flow; the ••• pill is committed and the first pill keeps the tab stop.
    await overflowPill.click();
    const menu = page.getByRole('menu', { name: 'More statements' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Cash flow']);
    // Flush under the pill at its left edge, as TradingView's statement row (re-measured 2026-10-27
    // at 801).
    const statementMenuBox = (await menu.boundingBox())!;
    const statementPillBox = (await overflowPill.boundingBox())!;
    expect(statementMenuBox.x - statementPillBox.x).toBeCloseTo(0, 1);
    expect(statementMenuBox.y - (statementPillBox.y + statementPillBox.height)).toBeCloseTo(0, 1);
    await menu.getByRole('menuitem', { name: 'Cash flow' }).click();
    await expect(financialsView(page).getByRole('table', { name: 'Cash flow' })).toBeVisible();
    await expect(overflowPill).toBeFocused();
    await expect(overflowPill).toHaveClass(/\bis-active\b/);
    await expect(statementTabs.filter({ hasText: 'Income statement' })).toHaveAttribute(
      'tabindex',
      '0',
    );
    await overflowPill.click();
    await expect(menu.getByRole('menuitem', { name: 'Cash flow' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await page.keyboard.press('Escape');

    // The arrow keys move between the visible pills only, selection following focus.
    await statementTabs.filter({ hasText: 'Income statement' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(statementTabs.filter({ hasText: 'Balance sheet' })).toBeFocused();
    await expect(financialsView(page).getByRole('table', { name: 'Balance sheet' })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(statementTabs.filter({ hasText: 'Income statement' })).toBeFocused();
    await expect(overflowPill).not.toHaveClass(/\bis-active\b/);

    // Past the pills' fit (470 on macOS): every pill fits again, the menu goes, whatever width
    // came before.
    await setArea(Math.ceil(fit.pillsArea) + 14);
    await expect(visibleStatementTabs).toHaveText([
      'Income statement',
      'Balance sheet',
      'Cash flow',
    ]);
    await expect(overflowPill).toHaveCount(0);
    row = await readRow();
    expect(row.segment.left).toBe(20);

    // The segment wraps exactly where the row no longer holds both, not at a breakpoint: one px
    // under the fit (680 on macOS) it is on its own row, at the fit (681) beside the pills.
    await setArea(Math.ceil(fit.rowArea) - 1);
    row = await readRow();
    expect(row.segment.left).toBe(20);
    await setArea(Math.ceil(fit.rowArea));
    row = await readRow();
    expect(row.segment.top).toBe(row.pills[0].top);

    // Wider (750 on macOS): pills and segment share one row, the segment at its right end.
    const wideArea = Math.ceil(fit.rowArea) + 69;
    await setArea(wideArea);
    row = await readRow();
    expect(row.segment.top).toBe(row.pills[0].top);
    expect(row.segment.right).toBe(wideArea - 20);
    expect(row.segment.left - row.pills[2].right).toBeGreaterThanOrEqual(40);
    await expect(segment).toBeVisible();
  });

  test('a fund offers Profile, which loads the fund answer', async ({ page }) => {
    const log = await installFinancialsMocks(page);
    await page.goto('/?symbol=STOCK:SPY');
    await expect(page.locator('.wb-details')).toBeVisible();

    await page.locator('.wb-details').getByRole('button', { name: 'Metrics' }).click();
    const menu = page.getByRole('menu', { name: 'Metrics' });
    await expect(menu.getByRole('menuitem', { name: 'Financials' })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'Forecast' })).toHaveCount(0);
    await menu.getByRole('menuitem', { name: 'Profile' }).click();

    await expect(page.locator('header.chart-topbar .fin-header')).toContainText('• Profile');
    await expect(sectionTabs(page, 'Profile')).toHaveText(['Overview', 'Holdings']);
    await expect(financialsView(page).getByRole('button', { name: 'Search symbol' })).toHaveCount(0);
    await expect(financialsView(page).getByRole('button', { name: 'Share link' })).toHaveCount(0);
    await expect(financialsView(page).getByRole('heading', { name: 'Key stats' })).toBeVisible();
    expect(log.financialsRequests.map((request) => request.symbol)).toEqual(['STOCK:SPY']);
  });

  test('crypto has no metrics: the button is disabled with TradingView\'s tooltip', async ({ page }) => {
    await installFinancialsMocks(page);
    await page.goto('/?symbol=BTCUSDT');
    const metrics = page.locator('.wb-details').getByRole('button', { name: 'Metrics' });
    await expect(metrics).toHaveAttribute('aria-disabled', 'true');
    await expect(metrics).toHaveAttribute('title', 'There are currently no metrics for this symbol');
    // aria-disabled keeps it focusable for the tooltip; a click still opens nothing.
    await metrics.click({ force: true });
    await expect(page.getByRole('menu', { name: 'Metrics' })).toHaveCount(0);
  });

  test('chart hotkeys do not reach the hidden chart', async ({ page }) => {
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');

    // Shift+W opens the watchlist picker over the chart; behind the view it does nothing.
    await page.keyboard.press('Shift+W');
    await expect(page.getByRole('dialog', { name: 'Open list' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Back to chart' }).click();
    await page.locator('.chart-stage canvas').first().click({ position: { x: 200, y: 200 } });
    await page.keyboard.press('Shift+W');
    await expect(page.getByRole('dialog', { name: 'Open list' })).toBeVisible();
  });
});
