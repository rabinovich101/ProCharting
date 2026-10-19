import { expect, test, type Locator, type Page } from '@playwright/test';

import { installFinancialsFixtureClock, installFinancialsMocks } from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The Financials view at phone width (design/DESIGN.md § Financials view, Phone): a 390 × 844
 * touch phone, reached the way a phone user reaches it, ☰ Menu → Watchlist (the widget drawer) →
 * the details header's Metrics. Each test pins one defect the 2026-10-19 probe measured, with hit
 * tests and right edges: the Statements label column covering the values, the chart's year labels
 * touching (and its 1px bars), Holdings' name column collapsing to one letter with units past the
 * edge, the sunburst labels past the edge, and Metrics and Back under 44px.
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

/** At 390 only Overview shows; the other sections are in the ••• menu. */
const openSection = async (page: Page, name: string) => {
  await financialsView(page).getByRole('button', { name: 'More sections' }).click();
  await page.getByRole('menuitem', { name }).click();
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
  const view = await readBox(financialsView(page));
  expect(view.width).toBe(VIEWPORT.width);
  expect(view.y + view.height).toBe(VIEWPORT.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(VIEWPORT.width);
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

test('Statements chart: year labels clear each other and the bars have width', async ({ page }) => {
  await openFromDrawer(page, 'STOCK:AAOI', 'Financials');
  await openSection(page, 'Statements');
  const chart = financialsView(page).locator('.fin-paged-plot svg.fin-chart');
  await expect(chart).toHaveAttribute('aria-label', 'Income statement, annual, 2019 to 2025');

  for (const period of ['Annual', 'Quarterly'] as const) {
    if (period === 'Quarterly') {
      await financialsView(page).getByRole('button', { name: 'Quarterly' }).click();
      await expect(chart).toHaveAttribute('aria-label', /quarterly/);
    }
    const layout = await chart.evaluate((svg) => {
      const labels = [...svg.querySelectorAll('text[text-anchor="middle"]')].map((text) => {
        const box = text.getBoundingClientRect();
        return { text: text.textContent, left: box.left, right: box.right };
      });
      const bars = [...svg.querySelectorAll('path.fin-mark')].map(
        (bar) => bar.getBoundingClientRect().width,
      );
      return { labels, narrowestBar: Math.min(...bars) };
    });
    expect(layout.labels).toHaveLength(7);
    // Space between neighbours ("2019202020212022…" had none); Quarterly's "Q4 '25" is the
    // widest label, about 3px apart, as on TradingView's 40.4 pitch.
    for (let index = 1; index < layout.labels.length; index += 1) {
      expect(layout.labels[index].left - layout.labels[index - 1].right).toBeGreaterThanOrEqual(2);
    }
    expect(layout.labels.at(-1)!.right).toBeLessThanOrEqual(VIEWPORT.width - 20);
    // TradingView's phone column gap: 4.28px bars, not the desktop rule's 1px.
    expect(layout.narrowestBar).toBeGreaterThanOrEqual(3);
  }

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

test('Metrics and Back to chart are 44px touch targets', async ({ page }) => {
  await page.goto('/?symbol=STOCK:AAOI');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Menu', exact: true })
    .getByRole('button', { name: 'Watchlist', exact: true })
    .click();
  const metrics = page.locator('.wb-details').getByRole('button', { name: 'Metrics' });
  await expect(metrics).toBeVisible();

  const expectTouchTarget = async (control: Locator) => {
    const box = await readBox(control);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    // A press 21px out from the centre on every side still lands on the control.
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

  await back.click();
  await expect(financialsView(page)).toHaveCount(0);
});
