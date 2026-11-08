import { expect, test, type Locator, type Page } from '@playwright/test';

import { installFinancialsFixtureClock, installFinancialsMocks } from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The Financials view at phone width (design/DESIGN.md § Financials view, Phone): a 390 × 844
 * touch phone, reached the way a phone user reaches it, ☰ Menu → Watchlist (the widget drawer) →
 * the details header's Metrics. Each test pins one defect the 2026-10-19 probe measured, with hit
 * tests and right edges: the Statements label column covering the values, the chart's year labels
 * touching (and its 1px bars), Holdings' name column collapsing to one letter with units past the
 * edge, the sunburst labels past the edge, and Metrics and Back under 44px. Then the ones that fix
 * left open: the statement pills clipped at the edge, Returns and the payout history squeezed
 * instead of scrolling, the Overview cards' 1px bars and the waterfall's colliding labels, the
 * exposure list before the sunburst, and the 28px pagers. Then the tab pills (Phase 7 decision 6):
 * every section in one row that scrolls sideways, as on TradingView's phone page, with no ••• pill.
 */

const VIEWPORT = { width: 390, height: 844 };

test.use({ viewport: VIEWPORT, isMobile: true, hasTouch: true });

const financialsView = (page: Page) => page.locator('section.fin-view');

/** ☰ Menu → Watchlist, then Metrics → `row` in the drawer's details header. */
const openFromDrawer = async (page: Page, chartKey: string, row: 'Financials' | 'Profile') => {
  await page.goto(`/?symbol=${chartKey}`);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Menu', exact: true })
    .getByRole('button', { name: 'Watchlist', exact: true })
    .click();
  const details = page.locator('.wb-details');
  await expect(details).toBeVisible();
  await details.getByRole('button', { name: 'Metrics' }).click();
  await page.getByRole('menu', { name: 'Metrics' }).getByRole('menuitem', { name: row }).click();
  await expect(financialsView(page)).toBeVisible();
};

const sectionPills = (page: Page, kind: 'Financials' | 'Profile' = 'Financials') =>
  financialsView(page).getByRole('tablist', { name: `${kind} sections` });

/** Every section is a pill in the row; Playwright scrolls a pill into view to press it. */
const openSection = async (page: Page, name: string) => {
  await sectionPills(page).getByRole('tab', { name, exact: true }).click();
};

/** The element under a viewport point, described by its cell and text. */
const hitTest = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([pointX, pointY]) => {
      const cell = document.elementFromPoint(pointX, pointY)?.closest('th, td');
      return cell
        ? { tag: cell.tagName, isLead: cell.classList.contains('lead'), text: cell.textContent }
        : null;
    },
    [x, y],
  );

const readBox = async (locator: Locator) => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
};

/** At least 44 × 44, and a press 21px out from the centre on every side lands on the control. */
const expectTouchTarget = async (control: Locator) => {
  const box = await readBox(control);
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  for (const [dx, dy] of [
    [-21, 0],
    [21, 0],
    [0, -21],
    [0, 21],
  ]) {
    const isHit = await control.evaluate(
      (element, point) => element.contains(document.elementFromPoint(point.x, point.y)),
      { x: centre.x + dx, y: centre.y + dy },
    );
    expect(isHit).toBe(true);
  }
};

test.beforeEach(async ({ page }) => {
  await signInAsTestUser(page);
  await installFinancialsFixtureClock(page);
  await installFinancialsMocks(page);
});

test('the drawer path opens the view over the whole window, with no sideways page scroll', async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  // Choosing a row closes the drawer; the view fills the window under the 56px header.
  await expect(page.locator('.wb-mobile-drawer-header')).toBeHidden();
  const header = await readBox(page.locator('header.chart-topbar .fin-header'));
  expect(header).toMatchObject({ x: 0, y: 0, width: VIEWPORT.width, height: 56 });
  // The frame's corner meets the window edge here, with no gutter beside it: square.
  await expect(page.locator('header.chart-topbar .fin-header')).toHaveCSS('border-radius', '0px');
  await expect(financialsView(page)).toHaveCSS('border-radius', '0px');
  const view = await readBox(financialsView(page));
  expect(view.width).toBe(VIEWPORT.width);
  expect(view.y + view.height).toBe(VIEWPORT.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(VIEWPORT.width);
});

// TradingView's phone pages (re-measured 2026-11-01 at 402): text selects with the I-beam, the
// pills are links with the pointer, other buttons keep the arrow. The in-chart view selects none.
/** The computed cursor and user-select of an element. */
const readCursorAndSelect = (locator: Locator) =>
  locator.evaluate((element) => {
    const computed = getComputedStyle(element);
    return [computed.cursor, computed.userSelect];
  });

// TradingView's phone pages (re-measured 2026-11-01 at 402: AAOI Overview, Income statement,
// Statistics and Earnings): text selects with the I-beam, but charts, their legends and the table
// bodies show the arrow; the pills (links) take the pointer; pill, card toggle, Show more and
// Forecast text does not select; selected text paints on #bbd9fb.
test("text selects, charts and tables show the arrow and control text does not select, as TradingView's phone pages", async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  const style = readCursorAndSelect;
  const view = financialsView(page);
  const label = view.locator('div.fin-fact-label').first();
  await expect(label).toBeVisible();
  expect(await style(label)).toEqual(['auto', 'auto']);
  expect(await style(page.locator('header.chart-topbar .fin-header .fin-title'))).toEqual([
    'auto',
    'auto',
  ]);
  expect(await style(view.locator('.fin-about-text'))).toEqual(['auto', 'text']);
  expect(
    await view
      .locator('.fin-about-text')
      .evaluate((element) => getComputedStyle(element, '::selection').backgroundColor),
  ).toBe('rgb(187, 217, 251)');
  expect(await style(sectionPills(page).getByRole('tab', { name: 'Statements' }))).toEqual([
    'pointer',
    'none',
  ]);
  expect((await style(page.locator('header.chart-topbar .fin-back')))[0]).toBe('default');
  expect(await style(view.locator('.fin-about .fin-more'))).toEqual(['default', 'none']);
  expect(await style(view.locator('.fin-toggle-btn').first())).toEqual(['default', 'none']);
  expect(await style(view.locator('.fin-card svg.fin-chart text').first())).toEqual([
    'default',
    'auto',
  ]);
  expect(await style(view.locator('.fin-card .fin-legend .fin-chip').first())).toEqual([
    'default',
    'auto',
  ]);
  expect(await style(view.locator('.fin-donut-center').first())).toEqual(['auto', 'auto']);

  await openSection(page, 'Statements');
  const cell = view.locator('.fin-table-body td.num').first();
  await expect(cell).toBeVisible();
  expect(await style(cell)).toEqual(['default', 'auto']);
  expect(await style(view.locator('.fin-table-head .fin-period .date').first())).toEqual([
    'auto',
    'auto',
  ]);
  expect(await style(view.locator('.fin-segment-btn').first())).toEqual(['default', 'auto']);

  await openSection(page, 'Earnings');
  const forecast = view.locator('.fin-forecast-chip').first();
  await expect(forecast).toBeVisible();
  expect(await style(forecast)).toEqual(['auto', 'none']);
});

// TradingView's phone fund pages (re-measured 2026-11-01 at 402, SPY Profile and Holdings): the
// Returns table, the Top 10, the payout history and the CFI code show the arrow; the sunburst keeps
// the I-beam; the range buttons, See all holdings and the holdings list select no text.
test("the fund Profile's tables show the arrow and its controls and holdings select no text, as TradingView's phone pages", async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:SPY', 'Profile');
  const style = readCursorAndSelect;
  const view = financialsView(page);
  const returns = view.locator('.fin-dtable.is-returns .fin-drow span.num').first();
  await expect(returns).toBeVisible();
  expect(await style(returns)).toEqual(['default', 'auto']);
  expect(await style(view.locator('.fin-dtable.is-top10 .fin-symbol .name').first())).toEqual([
    'default',
    'auto',
  ]);
  expect(await style(view.locator('.fin-history-row span').first())).toEqual(['default', 'auto']);
  expect(await style(view.locator('.fin-dotted'))).toEqual(['default', 'auto']);
  expect(await style(view.locator('.fin-sunburst text.is-label').first())).toEqual([
    'auto',
    'auto',
  ]);
  expect(await style(view.locator('.fin-stat-label').first())).toEqual(['auto', 'auto']);
  expect(await style(view.locator('.fin-range-btn').first())).toEqual(['default', 'none']);
  expect(await style(view.getByRole('button', { name: 'See all holdings' }))).toEqual([
    'pointer',
    'none',
  ]);

  await view
    .getByRole('navigation', { name: 'Profile sections' })
    .getByRole('tab', { name: 'Holdings' })
    .click();
  const holding = view.locator('.fin-dtable.is-holdings .fin-drow:not(.fin-dhead) .name').first();
  await expect(holding).toBeVisible();
  expect(await style(holding)).toEqual(['default', 'none']);
});

test('Statements: the 200px label column leaves 2025 and TTM readable', async ({ page }) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  await openSection(page, 'Statements');
  const table = financialsView(page).getByRole('table', { name: 'Income statement' });
  await expect(table).toBeVisible();

  const lead = await readBox(table.locator('.fin-table-head th.lead'));
  expect(lead.width).toBe(200);

  // Hit tests along Total revenue: the label in the column, then 2025, then TTM.
  const row = await readBox(
    table.locator('.fin-table-body tr', { hasText: 'Total revenue' }).first(),
  );
  const y = row.y + 16;
  expect(await hitTest(page, 100, y)).toMatchObject({ isLead: true, text: 'Total revenue' });
  expect(await hitTest(page, 240, y)).toMatchObject({ tag: 'TD', isLead: false });
  expect((await hitTest(page, 240, y))?.text).toContain('455.71');
  expect(await hitTest(page, 340, y)).toMatchObject({ tag: 'TD', isLead: false });
  expect((await hitTest(page, 340, y))?.text).toContain('595.97');

  // The two period names sit wholly right of the column and inside the window.
  for (const name of [
    table.getByRole('link', { name: /2025/ }),
    table.getByText('TTM', { exact: true }),
  ]) {
    const box = await readBox(name);
    expect(box.x).toBeGreaterThanOrEqual(lead.x + lead.width);
    expect(box.x + box.width).toBeLessThanOrEqual(VIEWPORT.width);
  }
});

/** The Statements chart's x labels and their line counts, its narrowest bar and its height. */
const readStatementsChartLayout = (chart: Locator) =>
  chart.evaluate((svg) => {
    const labels = [...svg.querySelectorAll('text[text-anchor="middle"]')].map((text) => {
      const box = text.getBoundingClientRect();
      return {
        text: text.textContent,
        left: box.left,
        right: box.right,
        lines: text.querySelectorAll('tspan').length || 1,
      };
    });
    const bars = [...svg.querySelectorAll('.fin-mark')].map(
      (bar) => bar.getBoundingClientRect().width,
    );
    return {
      labels,
      narrowestBar: Math.min(...bars),
      height: svg.getBoundingClientRect().height,
    };
  });

const expectLabelsClear = (labels: { left: number; right: number }[]) => {
  expect(labels).toHaveLength(7);
  for (let index = 1; index < labels.length; index += 1) {
    expect(labels[index].left - labels[index - 1].right).toBeGreaterThanOrEqual(2);
  }
  expect(labels.at(-1)!.right).toBeLessThanOrEqual(VIEWPORT.width - 20);
};

test('Statements chart: year labels clear each other and the bars have width', async ({ page }) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  await openSection(page, 'Statements');
  const chart = financialsView(page).locator('.fin-paged-plot svg.fin-chart');
  await expect(chart).toHaveAttribute('aria-label', 'Income statement, annual, 2019 to 2025');

  // Space between neighbours ("2019202020212022…" had none): "2019" is 30.23 in a 38.99 pitch.
  const layout = await readStatementsChartLayout(chart);
  expectLabelsClear(layout.labels);
  // A year has no space to wrap at: one line, and the chart keeps its 162.
  expect(layout.labels.map((label) => label.lines)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  expect(layout.height).toBe(162);
  // TradingView's phone column gap: 4.21px bars, not the desktop rule's 1px.
  expect(layout.narrowestBar).toBeGreaterThanOrEqual(3);

  // The pagers sit in a row under the x labels, ‹ at the left edge and › at the right.
  const plot = await readBox(financialsView(page).locator('.fin-paged-plot'));
  const earlier = await readBox(
    financialsView(page).getByRole('button', { name: 'Earlier periods' }),
  );
  const later = await readBox(financialsView(page).getByRole('button', { name: 'Later periods' }));
  expect(plot.width).toBe(350);
  expect(earlier.y).toBeGreaterThanOrEqual(plot.y + plot.height);
  expect(earlier.x).toBe(20);
  expect(later.x + later.width).toBe(370);
});

// In TradingView's font "Q4 '24" is 38.88 wide, more than the 38.99 pitch less its 5px a side, so
// each quarter label wraps at its space ("Q4" / "'24") as TradingView's does, and the lines clear.
test('Statements chart: quarter labels clear each other', async ({ page }) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  await openSection(page, 'Statements');
  const chart = financialsView(page).locator('.fin-paged-plot svg.fin-chart');
  await financialsView(page).getByRole('button', { name: 'Quarterly' }).click();
  await expect(chart).toHaveAttribute('aria-label', /quarterly/);
  // Two 17px lines a label, so the chart grows one line to 179.
  await expect(chart).toHaveAttribute('height', '179');
  const layout = await readStatementsChartLayout(chart);
  expect(layout.labels.map((label) => label.lines)).toEqual([2, 2, 2, 2, 2, 2, 2]);
  expectLabelsClear(layout.labels);
  expect(layout.narrowestBar).toBeGreaterThanOrEqual(3);
});

test('Holdings: the Symbol column keeps the ticker and every unit ends inside its cell', async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:SPY', 'Profile');
  await financialsView(page)
    .getByRole('navigation', { name: 'Profile sections' })
    .getByRole('tab', { name: 'Holdings' })
    .click();
  const table = financialsView(page).getByRole('table', { name: 'Fund composition' });
  await expect(table).toBeVisible();

  const symbols = await table
    .locator('.fin-drow:not(.fin-dhead) .fin-symbol')
    .evaluateAll((cells) =>
      cells.slice(0, 10).map((cell) => {
        const ticker = cell.querySelector('.fin-ticker')!;
        const name = cell.querySelector('.name')!;
        const cellBox = cell.getBoundingClientRect();
        const tickerBox = ticker.getBoundingClientRect();
        const hit = document.elementFromPoint(
          tickerBox.left + tickerBox.width / 2,
          tickerBox.top + tickerBox.height / 2,
        );
        return {
          ticker: ticker.textContent,
          cellWidth: cellBox.width,
          tickerInside: tickerBox.right <= cellBox.right,
          tickerHit: hit === ticker,
          // No stray letter: the name is either whole or visually hidden (1px), never clipped.
          nameClipped:
            name.getBoundingClientRect().width > 1 && name.scrollWidth > name.clientWidth,
        };
      }),
    );
  expect(symbols.map((symbol) => symbol.ticker)).toEqual([
    'NVDA',
    'AAPL',
    'MSFT',
    'AMZN',
    'GOOGL',
    'GOOG',
    'AVGO',
    'META',
    'MU',
    'TSLA',
  ]);
  for (const symbol of symbols) {
    expect(symbol).toMatchObject({
      cellWidth: 160,
      tickerInside: true,
      tickerHit: true,
      nameClipped: false,
    });
  }
  // The name stays for screen readers.
  await expect(table.getByRole('cell', { name: 'NVDA NVIDIA Corporation' })).toHaveCount(1);

  // Scrolled to its end, each Market value's unit ends inside its cell's 20px inset.
  const units = await table.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    return [...element.querySelectorAll('.fin-drow:not(.fin-dhead)')].slice(0, 10).map((row) => {
      const cell = row.lastElementChild!;
      const unit = cell.querySelector('.fin-dunit')!;
      return {
        unitRight: unit.getBoundingClientRect().right,
        contentRight:
          cell.getBoundingClientRect().right - parseFloat(getComputedStyle(cell).paddingRight),
      };
    });
  });
  for (const unit of units) {
    expect(unit.unitRight).toBeLessThanOrEqual(unit.contentRight + 0.5);
    expect(unit.unitRight).toBeLessThanOrEqual(VIEWPORT.width - 20 + 0.5);
  }

  // The frozen column's seam shows only once the table has scrolled 5px, as TradingView's phone
  // page (re-measured 2026-11-08 at 402: none at scrollLeft 0 to 4, shown from 5).
  const readSeam = (left: number) =>
    table.evaluate(async (element, value) => {
      element.scrollLeft = value;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return getComputedStyle(element.querySelector('.fin-drow .fin-symbol')!, '::after').boxShadow;
    }, left);
  expect(await readSeam(0)).toBe('none');
  expect(await readSeam(4)).toBe('none');
  expect(await readSeam(5)).toMatch(/0px 0px 6px 0px$/);
  // TradingView's scroller shows no scrollbar and does not scroll down under the shown seam.
  expect(
    await table.evaluate((element) => ({
      scrollbar: getComputedStyle(element).scrollbarWidth,
      overflow: element.scrollHeight - element.clientHeight,
    })),
  ).toEqual({ scrollbar: 'none', overflow: 0 });
  expect(await readSeam(0)).toBe('none');
});

test('Overview: the sunburst labels stay inside the content', async ({ page }) => {
  await openFromDrawer(page, 'STOCK:SPY', 'Profile');
  const sunburst = financialsView(page).locator('.fin-sunburst svg');
  await sunburst.scrollIntoViewIfNeeded();
  const box = await readBox(sunburst);
  expect(box).toMatchObject({ x: 95, width: 200, height: 215 });
  const labels = await sunburst.locator('text.is-label').evaluateAll((texts) =>
    texts.map((text) => {
      const rect = text.getBoundingClientRect();
      return {
        text: text.textContent,
        left: rect.left,
        right: rect.right,
        fontSize: getComputedStyle(text).fontSize,
      };
    }),
  );
  expect(labels.map((label) => label.text)).toEqual([
    'Electronic',
    'Technology',
    'Technology',
    'Services',
    'Finance',
  ]);
  for (const label of labels) {
    expect(label.left).toBeGreaterThanOrEqual(20);
    expect(label.right).toBeLessThanOrEqual(VIEWPORT.width - 20);
  }
});

// TradingView's phone pages stack the donut cards as its in-chart view does under a 958 area
// (re-measured 2026-11-01 at 402, AAOI): in the 362 card Ownership's donut is centred 32 under the
// card's top, its list across the card 12 under the donut, and the card 252 tall. A section's
// description is 14/18.
test('Overview: Ownership stacks its donut over the list, as on the phone pages', async ({ page }) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  const ownership = financialsView(page)
    .locator('.fin-card')
    .filter({ has: page.getByRole('heading', { level: 3, name: 'Ownership', exact: true }) });
  await ownership.scrollIntoViewIfNeeded();
  const read = await ownership.evaluate((card) => {
    const box = card.getBoundingClientRect();
    const donut = card.querySelector('svg.fin-donut')!.getBoundingClientRect();
    const legend = card.querySelector('.fin-side-legend')!.getBoundingClientRect();
    return {
      donutTop: donut.top - box.top,
      isDonutCentred: Math.abs(donut.left + donut.width / 2 - (box.left + box.width / 2)) < 0.5,
      legend: [legend.left - box.left, legend.top - box.top, legend.width - box.width],
      height: box.height,
    };
  });
  expect(read).toEqual({ donutTop: 32, isDonutCentred: true, legend: [0, 204, 0], height: 252 });
  await expect(financialsView(page).locator('.fin-sub').first()).toHaveCSS('font-size', '14px');
  await expect(financialsView(page).locator('.fin-sub').first()).toHaveCSS('line-height', '18px');
});

test('Metrics and Back to chart are 44px touch targets', async ({ page }) => {
  await page.goto('/?symbol=STOCK:AAOI');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Menu', exact: true })
    .getByRole('button', { name: 'Watchlist', exact: true })
    .click();
  const metrics = page.locator('.wb-details').getByRole('button', { name: 'Metrics' });
  await expect(metrics).toBeVisible();

  await expectTouchTarget(metrics);
  await metrics.click();
  await page
    .getByRole('menu', { name: 'Metrics' })
    .getByRole('menuitem', { name: 'Financials' })
    .click();

  const back = page.getByRole('button', { name: 'Back to chart' });
  await expect(back).toBeFocused();
  await expectTouchTarget(back);
  // The header keeps its 56px and holds the button.
  const header = await readBox(page.locator('header.chart-topbar .fin-header'));
  const backBox = await readBox(back);
  expect(header.height).toBe(56);
  expect(backBox.y).toBeGreaterThanOrEqual(header.y);
  expect(backBox.y + backBox.height).toBeLessThanOrEqual(header.y + header.height);
  expect(backBox.x + backBox.width).toBeLessThanOrEqual(VIEWPORT.width);
  // The × keeps the 34 × 34 button's place: its glyph ends 3px inside the 20px side gap.
  const glyphBox = await readBox(back.locator('svg'));
  expect(header.x + header.width - (glyphBox.x + glyphBox.width)).toBe(20 + 3);

  await back.click();
  await expect(financialsView(page)).toHaveCount(0);
});

test('Statements: the statement pills scroll sideways under the window edges, the segment on its own row', async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  await openSection(page, 'Statements');
  const pills = financialsView(page).getByRole('tablist', { name: 'Statement' });
  await expect(pills).toBeVisible();

  // TradingView's phone row: padding 4px 20px against a −4px −20px margin, so it spans the window.
  const row = await readBox(pills);
  expect(row).toMatchObject({ x: 0, width: VIEWPORT.width });
  const tabs = pills.getByRole('tab');
  const first = await readBox(tabs.first());
  expect(first.x).toBe(20);
  const scroller = await pills.evaluate((element) => ({
    overflowX: getComputedStyle(element).overflowX,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(scroller.overflowX).toBe('auto');
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);

  // Annual | Quarterly: its own row 16 under the pills, at the left, as on TradingView.
  const segment = await readBox(financialsView(page).getByRole('group', { name: 'Period' }));
  expect(segment.x).toBe(20);
  expect(segment.y).toBeCloseTo(first.y + first.height + 16, 0);

  // A sideways wheel over the row moves it; a clipped row (overflow hidden) would not.
  await page.mouse.move(row.x + 100, row.y + row.height / 2);
  await page.mouse.wheel(120, 0);
  await expect.poll(() => pills.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);

  // At its end Cash flow ends 20 inside the window, whole and pressable.
  await pills.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  const cashFlow = tabs.filter({ hasText: 'Cash flow' });
  const cashFlowBox = await readBox(cashFlow);
  expect(cashFlowBox.x + cashFlowBox.width).toBeCloseTo(VIEWPORT.width - 20, 0);
  const isCashFlowHit = await cashFlow.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
    );
  });
  expect(isCashFlowHit).toBe(true);
  await cashFlow.click();
  await expect(cashFlow).toHaveAttribute('aria-selected', 'true');
  await expect(financialsView(page).getByRole('table', { name: 'Cash flow' })).toBeVisible();

  // The arrow keys bring a partly hidden pill in whole, 20 inside the edge (Chromium's own focus
  // scroll would leave Income statement at −57).
  await cashFlow.focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  const incomeStatement = tabs.filter({ hasText: 'Income statement' });
  await expect(incomeStatement).toBeFocused();
  await expect(incomeStatement).toHaveAttribute('aria-selected', 'true');
  await expect.poll(async () => (await readBox(incomeStatement)).x).toBe(20);
});

test('Profile: Returns scrolls sideways under a frozen 200px label column', async ({ page }) => {
  await openFromDrawer(page, 'STOCK:SPY', 'Profile');
  const table = financialsView(page).getByRole('table', { name: 'Returns' });
  await table.scrollIntoViewIfNeeded();

  // TradingView's phone Returns: 200 + 6 × 144 = 1,064 under the 390 window.
  const layout = await table.evaluate((element) => ({
    columns: [...element.querySelector('[role=row]')!.children].map(
      (cell) => cell.getBoundingClientRect().width,
    ),
    left: element.getBoundingClientRect().left,
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    // A header or value wider than its cell would run into the next one.
    overflowing: [...element.querySelectorAll('.num')]
      .filter((cell) => cell.scrollWidth > cell.clientWidth)
      .map((cell) => cell.textContent),
  }));
  expect(layout).toMatchObject({
    columns: [200, 144, 144, 144, 144, 144, 144],
    left: 0,
    clientWidth: VIEWPORT.width,
    scrollWidth: 1064,
    overflowing: [],
  });

  // Scrolled to its end, the labels stay at the left edge, over the periods, and 5 years shows.
  await table.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  for (const name of ['Price performance', 'NAV total return']) {
    const label = table.getByRole('cell', { name, exact: true });
    expect(await readBox(label)).toMatchObject({ x: 0, width: 200 });
    const isLabelHit = await label.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(100, box.top + box.height / 2));
    });
    expect(isLabelHit).toBe(true);
  }
  const fiveYears = await readBox(table.getByRole('columnheader', { name: '5 years' }));
  expect(fiveYears.x + fiveYears.width).toBe(VIEWPORT.width);
});

test('Dividend payout history scrolls sideways at a 604px row, every date and head whole', async ({
  page,
}) => {
  const expectPayoutHistory = async () => {
    const history = financialsView(page).getByRole('table', { name: 'Dividend payout history' });
    await history.scrollIntoViewIfNeeded();
    const layout = await history.evaluate((element) => {
      const rows = [...element.querySelectorAll('[role=row]')];
      const textEdges = (cell: Element) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        const box = range.getBoundingClientRect();
        return { left: Math.round(box.left * 10) / 10, right: Math.round(box.right * 10) / 10 };
      };
      return {
        left: element.getBoundingClientRect().left,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        headHeight: rows[0].getBoundingClientRect().height,
        clipped: rows.flatMap((row) =>
          [...row.children]
            .filter((cell) => cell.scrollWidth > cell.clientWidth)
            .map((cell) => cell.textContent),
        ),
        firstRow: [...rows[1].children].map(textEdges),
      };
    });
    // TradingView's phone minimum row at a ≤567 window: five 116.8 tracks and the 20px inset.
    expect(layout).toMatchObject({
      left: 0,
      clientWidth: VIEWPORT.width,
      scrollWidth: 604,
      headHeight: 50,
      clipped: [],
    });
    // TradingView's text edges at 390: Ex-date at 20, Record date at 132.8, Payment date at
    // 249.6, Amount ending at 426.3, Frequency at 499.2.
    const [exDate, recordDate, paymentDate, amount, frequency] = layout.firstRow;
    expect(exDate.left).toBe(20);
    expect(recordDate.left).toBeCloseTo(132.8, 0);
    expect(paymentDate.left).toBeCloseTo(249.6, 0);
    expect(amount.right).toBeCloseTo(426.3, 0);
    expect(frequency.left).toBeCloseTo(499.2, 0);
  };

  // The fund's, under the amount per distribution chart.
  await openFromDrawer(page, 'STOCK:SPY', 'Profile');
  await expectPayoutHistory();
  // The stock Dividends tab's.
  await openFromDrawer(page, 'STOCK:AAPL', 'Financials');
  await openSection(page, 'Dividends');
  await expectPayoutHistory();
});

test("Overview: the cards' grouped bars take the phone rule; Financial position's bars abut", async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  const readBars = async (namePrefix: string) => {
    const chart = financialsView(page).locator(`svg.fin-chart[aria-label^="${namePrefix}"]`);
    await chart.scrollIntoViewIfNeeded();
    return chart.evaluate((svg) =>
      [...svg.querySelectorAll('rect.fin-mark')].map((bar) => {
        const box = bar.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width };
      }),
    );
  };

  // TradingView at 390: Performance 13.19, Debt level and coverage 11.72 (painted 13 or 14 and 11
  // or 12 pixels wide, on whole pixels); the desktop rule left 1px.
  for (const [namePrefix, narrowest] of [
    ['Performance, annual', 13],
    ['Debt level and coverage, annual', 11],
  ] as const) {
    const bars = await readBars(namePrefix);
    expect(bars.length).toBeGreaterThan(0);
    expect(Math.min(...bars.map((bar) => bar.width))).toBeGreaterThanOrEqual(narrowest);
  }

  // Short term and Long term: Assets and Liabilities touch, 62.31 each on TradingView.
  const position = await readBars('Financial position analysis');
  expect(position).toHaveLength(4);
  for (const index of [0, 2]) {
    expect(position[index + 1].left).toBeCloseTo(position[index].right, 1);
    expect(position[index].width).toBeGreaterThanOrEqual(60);
  }
});

test('Profile: the Dividends amount bars take the phone rule', async ({ page }) => {
  await openFromDrawer(page, 'STOCK:SPY', 'Profile');
  const chart = financialsView(page).locator(
    'svg.fin-chart[aria-label^="Dividend amount per distribution"]',
  );
  await chart.scrollIntoViewIfNeeded();
  const bars = await chart.evaluate((svg) =>
    [...svg.querySelectorAll('rect.fin-mark')].map((bar) => bar.getBoundingClientRect().width),
  );
  // Seven distributions; TradingView's are 25.44 in a 44 pitch at 390, the desktop rule left 1px.
  expect(bars).toHaveLength(7);
  expect(Math.min(...bars)).toBeGreaterThanOrEqual(25);
});

test('Overview: Revenue to profit conversion folds to five columns at 390, its labels clear', async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  const chart = financialsView(page).locator(
    'svg.fin-chart[aria-label^="Revenue to profit conversion"]',
  );
  await chart.scrollIntoViewIfNeeded();
  // Expenses & adjustments: one decrease from Gross profit (136.91 M) to Net income (−38.23 M).
  await expect(chart).toHaveAttribute(
    'aria-label',
    /^Revenue to profit conversion, 2025\. Revenue [^,]+, COGS [^,]+, Gross profit 136\.91\sM USD, Expenses & adjustments −175\.14\sM USD, Net income −38\.23\sM USD$/,
  );
  const labels = await chart.evaluate((svg) => {
    const plotRight = Math.max(
      ...[...svg.querySelectorAll('rect.fin-grid, rect.fin-baseline')].map(
        (rule) => rule.getBoundingClientRect().right,
      ),
    );
    return {
      plotRight,
      left: svg.getBoundingClientRect().left,
      columns: [...svg.querySelectorAll('text.is-category')].map((text) => {
        const lines = text.querySelectorAll('tspan').length
          ? [...text.querySelectorAll('tspan')]
          : [text];
        return lines.map((line) => {
          const box = line.getBoundingClientRect();
          return { text: line.textContent, left: box.left, right: box.right };
        });
      }),
    };
  });
  // TradingView's breaks (word-break: break-word): between words, and inside a word wider than its
  // column ("Expenses" / "&" / "adjustme" / "nts" at 390 in its font on macOS). Where they fall
  // depends on the platform's system font, so the lines are checked to rebuild each label.
  expect(labels.columns.map((lines) => lines.map((line) => line.text).join(''))).toEqual([
    'Revenue',
    'COGS',
    'Grossprofit',
    'Expenses&adjustments',
    'Netincome',
  ]);
  // On every line, each label ends before the next one starts, and all stay over the plot.
  const lineCount = Math.max(...labels.columns.map((lines) => lines.length));
  for (let lineIndex = 0; lineIndex < lineCount; lineIndex += 1) {
    const row = labels.columns.flatMap((lines) => lines[lineIndex] ?? []);
    for (let index = 1; index < row.length; index += 1) {
      expect(row[index].left - row[index - 1].right).toBeGreaterThanOrEqual(2);
    }
  }
  for (const line of labels.columns.flat()) {
    expect(line.left).toBeGreaterThanOrEqual(labels.left);
    expect(line.right).toBeLessThanOrEqual(labels.plotRight);
  }

  // From a 568 window up, TradingView draws all eight.
  await page.setViewportSize({ width: 600, height: VIEWPORT.height });
  await expect(chart.locator('text.is-category')).toHaveCount(8);
  await expect(chart).toHaveAttribute('aria-label', /Op expenses .*Non-Op income\/expenses /);
});

test("Profile: What's in the fund draws the sunburst before the exposure list", async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:SPY', 'Profile');
  const sunburst = financialsView(page).locator('.fin-sunburst svg');
  await sunburst.scrollIntoViewIfNeeded();
  const box = await readBox(sunburst);
  const stocks = await readBox(
    financialsView(page).getByRole('list', { name: 'Stocks' }).getByRole('listitem').first(),
  );
  // TradingView's phone page: the 200px circle, then the list 32 under it.
  expect(stocks.y).toBeCloseTo(box.y + 200 + 32, 0);
  expect(stocks.x).toBe(20);
});

test('Paged charts: each pager is a 44px touch target in the row under the plot', async ({
  page,
}) => {
  const expectPagers = async () => {
    const pagers = await financialsView(page)
      .getByRole('button', { name: /^(Earlier|Later) periods$/ })
      .all();
    expect(pagers.length).toBeGreaterThan(0);
    for (const pager of pagers) {
      await pager.scrollIntoViewIfNeeded();
      await expectTouchTarget(pager);
      // The legend stays clear: it starts 8 under the pager row.
      const legendTop = await pager.evaluate(
        (element) =>
          element.closest('.fin-paged')!.nextElementSibling?.getBoundingClientRect().top ?? null,
      );
      const pagerBox = await readBox(pager);
      if (legendTop !== null)
        expect(legendTop).toBeGreaterThanOrEqual(pagerBox.y + pagerBox.height);
    }
  };

  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  for (const section of ['Statements', 'Statistics', 'Earnings', 'Segments']) {
    await openSection(page, section);
    await expectPagers();
  }
  // AAPL's six dividend years fit one page: no pager, as TradingView draws none for seven or
  // fewer columns. TSM's twenty page by seven.
  await openFromDrawer(page, 'STOCK:AAPL', 'Financials');
  await openSection(page, 'Dividends');
  await expect(financialsView(page).locator('.fin-paged-chart svg.fin-chart')).toBeVisible();
  await expect(
    financialsView(page).getByRole('button', { name: /^(Earlier|Later) periods$/ }),
  ).toHaveCount(0);
  await openFromDrawer(page, 'STOCK:TSM', 'Financials');
  await openSection(page, 'Dividends');
  await expect(financialsView(page).locator('.fin-paged-chart svg.fin-chart')).toBeVisible();
  await expectPagers();
});

test('Tab pills: every section in one row that scrolls sideways, with no ••• pill and no Share', async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  const view = financialsView(page);
  const pills = sectionPills(page);
  const tabs = pills.getByRole('tab');
  await expect(tabs).toHaveText([
    'Overview',
    'Statements',
    'Statistics',
    'Dividends',
    'Earnings',
    'Segments',
  ]);
  // No pill is moved into a menu or hidden, and Share leaves the bar, as on TradingView's phone
  // page.
  await expect(view.getByRole('button', { name: 'More sections' })).toHaveCount(0);
  await expect(tabs.filter({ visible: true })).toHaveCount(6);
  await expect(view.getByRole('button', { name: 'Share link' })).toBeHidden();

  // TradingView's row: the search button at 20, the row clipped at 63 and running to the window's
  // edge, Overview at 75.
  const search = await readBox(view.getByRole('button', { name: 'Search symbol' }));
  expect(search).toMatchObject({ x: 20, width: 34 });
  const row = await readBox(pills);
  expect(row.x).toBe(63);
  expect(row.x + row.width).toBe(VIEWPORT.width);
  expect((await readBox(tabs.first())).x).toBe(75);
  const scroller = await pills.evaluate((element) => ({
    overflowX: getComputedStyle(element).overflowX,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(scroller.overflowX).toBe('auto');
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);

  // A sideways wheel over the row moves it; a clipped row (overflow hidden) would not.
  await page.mouse.move(row.x + 100, row.y + row.height / 2);
  await page.mouse.wheel(120, 0);
  await expect.poll(() => pills.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);

  // At its end Segments ends 20 inside the window, whole and pressable by a tap.
  await pills.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  const segments = tabs.filter({ hasText: 'Segments' });
  const segmentsBox = await readBox(segments);
  expect(segmentsBox.x + segmentsBox.width).toBeCloseTo(VIEWPORT.width - 20, 0);
  const isSegmentsHit = await segments.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
    );
  });
  expect(isSegmentsHit).toBe(true);
  await page.touchscreen.tap(
    segmentsBox.x + segmentsBox.width / 2,
    segmentsBox.y + segmentsBox.height / 2,
  );
  await expect(segments).toHaveAttribute('aria-selected', 'true');
  await expect(
    view.getByRole('img', { name: 'By source revenue, stacked by segment, 2019 to 2025' }),
  ).toBeVisible();
});

test('Tab pills: a chosen pill not wholly in view is centred, by tap, arrow key or content link', async ({
  page,
}) => {
  const pills = sectionPills(page);
  const statistics = pills.getByRole('tab', { name: 'Statistics', exact: true });
  const readScrollLeft = () => pills.evaluate((element) => element.scrollLeft);
  // TradingView's row rests with such a pill centred between x 20 and the window's edge: 205.
  const readCentre = async () => {
    const box = await readBox(statistics);
    return box.x + box.width / 2;
  };
  const waitForEffects = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );

  // A tap on the part of Statistics that shows: at rest it runs past the window's edge.
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  const atRest = await readBox(statistics);
  expect(atRest.x + atRest.width).toBeGreaterThan(VIEWPORT.width);
  await page.touchscreen.tap(atRest.x + 20, atRest.y + atRest.height / 2);
  await expect(statistics).toHaveAttribute('aria-selected', 'true');
  await expect.poll(readCentre).toBeCloseTo(205, 0);

  // A pill wholly in view does not move the row.
  const centredScrollLeft = await readScrollLeft();
  const dividends = pills.getByRole('tab', { name: 'Dividends', exact: true });
  const dividendsBox = await readBox(dividends);
  expect(dividendsBox.x + dividendsBox.width).toBeLessThanOrEqual(VIEWPORT.width);
  await page.touchscreen.tap(dividendsBox.x + 20, dividendsBox.y + dividendsBox.height / 2);
  await expect(dividends).toHaveAttribute('aria-selected', 'true');
  await waitForEffects();
  expect(await readScrollLeft()).toBe(centredScrollLeft);

  // The arrow keys: from Statements, wholly in view at rest, to Statistics. Chromium's own focus
  // scroll would leave it past the edge.
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  await pills.getByRole('tab', { name: 'Statements', exact: true }).click();
  await waitForEffects();
  expect(await readScrollLeft()).toBe(0);
  await page.keyboard.press('ArrowRight');
  await expect(statistics).toBeFocused();
  await expect(statistics).toHaveAttribute('aria-selected', 'true');
  await expect.poll(readCentre).toBeCloseTo(205, 0);

  // A link in the content: Valuation's chevron opens Statistics and focuses its pill.
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  await financialsView(page)
    .getByRole('heading', { level: 2, name: 'Valuation' })
    .getByRole('button')
    .press(' ');
  await expect(statistics).toBeFocused();
  await expect.poll(readCentre).toBeCloseTo(205, 0);
});

test('Tab pills: the fund Profile keeps both pills in the row, nothing behind •••', async ({
  page,
}) => {
  await openFromDrawer(page, 'STOCK:SPY', 'Profile');
  const view = financialsView(page);
  const pills = sectionPills(page, 'Profile');
  const tabs = pills.getByRole('tab');
  await expect(tabs).toHaveText(['Overview', 'Holdings']);
  await expect(view.getByRole('button', { name: 'More sections' })).toHaveCount(0);
  await expect(tabs.filter({ visible: true })).toHaveCount(2);

  // No search button before them: the pills start at 20 and fit, so nothing scrolls.
  expect((await readBox(tabs.first())).x).toBe(20);
  const scroller = await pills.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(scroller.scrollWidth).toBe(scroller.clientWidth);

  const holdings = tabs.filter({ hasText: 'Holdings' });
  const holdingsBox = await readBox(holdings);
  await page.touchscreen.tap(
    holdingsBox.x + holdingsBox.width / 2,
    holdingsBox.y + holdingsBox.height / 2,
  );
  await expect(holdings).toHaveAttribute('aria-selected', 'true');
  await expect(view.getByRole('table', { name: 'Fund composition' })).toBeVisible();
});
