import { expect, test, type Page } from '@playwright/test';

import {
  fulfilFinancialsJson,
  installFinancialsMocks,
  openMetricsRow,
  readFinancialsFixture,
  readGapBelowTableHead,
  readGapRightOfLabelColumn,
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
/** A body row by its label cell; the cell may also hold the "TV" badge or "YoY growth". */
const rowByLabel = (page: Page, label: string) =>
  statementTable(page)
    .getByRole('row')
    .filter({
      has: page.locator('th.lead', {
        hasText: new RegExp(`^${escapeRegExp(label)}(TV|YoY growth)?$`),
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
    for (const unavailable of ['Documents', 'Technicals', 'Seasonals', 'News', 'Forecast', 'Community', 'Options', 'Bonds', 'ETFs']) {
      await expect(menu.getByRole('menuitem', { name: unavailable })).toHaveAttribute('aria-disabled', 'true');
    }
    await menu.getByRole('menuitem', { name: 'Financials' }).click();

    const header = page.locator('header.chart-topbar .fin-header');
    await expect(header.getByRole('heading', { level: 1 })).toHaveText(
      'Applied Optoelectronics, Inc.• Financials',
    );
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

  test("a multi-class issuer's per-share rows come from TradingView, badged", async ({ page }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:BRK-B');

    const dilutedEps = rowByLabel(page, 'Diluted earnings per share (diluted EPS)');
    await expect(dilutedEps).toBeVisible();
    await expect(dilutedEps.getByRole('img', { name: 'Source: TradingView' })).toBeVisible();
    await expect(rowByLabel(page, 'Net income').getByRole('img', { name: 'Source: TradingView' })).toHaveCount(0);
  });

  test("a depositary receipt reads TradingView's headline rows per ADR", async ({ page }) => {
    await installFinancialsMocks(page);
    await openStatements(page, 'STOCK:TSM');

    await expect(financialsView(page)).toContainText('USD · per ADR');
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

  // The ••• pill sits at the tab bar's trailing end and the view clips its overflow, so the
  // menu opens 6px below the pill with right edges aligned (DESIGN.md § Financials view, ≤750).
  test('the overflow menu opens inside the analysis area at 450 and 750px', async ({ page }) => {
    await installFinancialsMocks(page);
    await openFinancials(page, 'STOCK:AAOI');
    const overflowPill = financialsView(page).getByRole('button', { name: 'More sections' });
    const menu = page.getByRole('menu', { name: 'More sections' });
    const narrowAreas = [
      { windowWidth: 801, areaWidth: 450 },
      { windowWidth: 1101, areaWidth: 750 },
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
        return {
          insideView:
            menuBox.left >= viewBox.left &&
            menuBox.right <= viewBox.right &&
            menuBox.bottom <= viewBox.bottom,
          rightEdgeFromPill: round(menuBox.right - pillBox.right),
          gapBelowPill: round(menuBox.top - pillBox.bottom),
          paintsItsRightEdge: topmost !== null && menuElement.contains(topmost),
        };
      });
      expect(placement).toEqual({
        insideView: true,
        rightEdgeFromPill: 0,
        gapBelowPill: 6,
        paintsItsRightEdge: true,
      });
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
  });

  test('a narrow analysis area moves Segments into the overflow menu', async ({ page }) => {
    // 1100px of window leaves about 749px of analysis area beside the widget bar.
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
  // frames). 450 comes first, so the pills the menu took there must come back at 750.
  test('the overflow pill follows the last visible pill at 450 and 750px of analysis area', async ({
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
      { windowWidth: 801, areaWidth: 450, tabs: ['Overview', 'Statements'] },
      {
        windowWidth: 1101,
        areaWidth: 750,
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

  // TradingView's in-chart statement row (DESIGN.md § Financials view, Layout): a statement pill
  // that does not fit joins a ••• pill whole, never clipped, and the period segment takes its own
  // row 16 under the pills, at the left, when the two do not fit together.
  test('a narrow analysis area moves the statement pills that do not fit into a ••• menu', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await page.setViewportSize({ width: 801, height: 1038 });
    await openStatements(page, 'STOCK:AAOI');
    await expect
      .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
      .toBe(450);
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

    // 450: Cash flow is in the menu; the ••• pill follows Balance sheet by 8 and nothing is cut.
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

    // 470: every pill fits again, coming from 450: the menu goes, whatever width came before.
    await page.setViewportSize({ width: 821, height: 1038 });
    await expect(visibleStatementTabs).toHaveText([
      'Income statement',
      'Balance sheet',
      'Cash flow',
    ]);
    await expect(overflowPill).toHaveCount(0);
    row = await readRow();
    expect(row.segment.left).toBe(20);

    // 750: pills and segment share one row, the segment at its right end.
    await page.setViewportSize({ width: 1101, height: 1038 });
    await expect
      .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
      .toBe(750);
    row = await readRow();
    expect(row.segment.top).toBe(row.pills[0].top);
    expect(row.segment.right).toBe(750 - 20);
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
