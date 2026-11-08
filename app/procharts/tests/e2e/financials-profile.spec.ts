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
  readPayoutLayout,
  setChartThemeThroughLayout,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The fund Profile (design/DESIGN.md § Fund Profile, Phase 6): Overview and Holdings for an ETF,
 * the ETN layout, the view following the answer's view kind both ways, and the pending states.
 * `/api/financials` answers from the committed SPY, BND and VXX fixtures, which the scanner's real
 * normalizers built from captured TradingView answers.
 */

const financialsView = (page: Page) => page.locator('section.fin-view');
const header = (page: Page) => page.locator('header.chart-topbar .fin-header');
const sectionTabs = (page: Page, kind: 'Financials' | 'Profile') =>
  financialsView(page).getByRole('navigation', { name: `${kind} sections` }).getByRole('tab');
const sectionTitles = (page: Page) => financialsView(page).locator('h2.fin-h2');

const openProfile = async (page: Page, chartKey: string) => {
  await page.goto(`/?symbol=${chartKey}`);
  await expect(page.locator('.wb-details')).toBeVisible();
  await openMetricsRow(page, 'Profile');
  await expect(financialsView(page)).toBeVisible();
};

test.describe('signed in', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTestUser(page);
    await installFinancialsFixtureClock(page);
  });

  test('SPY: the Overview in TradingView order, and See all holdings opens a sortable Holdings tab', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    await expect(header(page)).toContainText('• Profile');
    await expect(sectionTitles(page)).toHaveText([
      'Key stats',
      'Fund info',
      'Classification',
      'Returns',
      "What's in the fund",
      'Dividends',
      'Assets under management (AUM)',
      'Fund Flows',
    ]);
    const keyStats = financialsView(page).locator('.fin-section').first();
    await expect(keyStats.locator('.fin-stat-value').first()).toHaveText(/^818\.71\sBUSD$/);
    await expect(financialsView(page).getByRole('list', { name: 'Breakdown by region' }).getByRole('listitem')).toHaveCount(7);
    await expect(financialsView(page).getByRole('table', { name: 'Returns' }).getByRole('row')).toHaveCount(3);

    // Every payout behind Show more.
    const history = financialsView(page).getByRole('table', { name: 'Dividend payout history' });
    await expect(history.getByRole('row')).toHaveCount(8);
    await financialsView(page).getByRole('button', { name: 'Show more', exact: true }).last().click();
    await expect.poll(() => history.getByRole('row').count()).toBeGreaterThan(8);

    // The About keeps the description's line breaks.
    await expect(financialsView(page).locator('.fin-about.is-fund .fin-about-text')).toHaveCSS(
      'white-space',
      'pre-line',
    );

    await financialsView(page).getByRole('button', { name: 'See all holdings' }).click();
    await expect(sectionTabs(page, 'Profile').filter({ hasText: 'Holdings' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const table = financialsView(page).getByRole('table', { name: 'Fund composition' });
    await expect(table.getByRole('row')).toHaveCount(506);
    const weightHeader = table.getByRole('columnheader', { name: 'Weight %' });
    await expect(weightHeader).toHaveAttribute('aria-sort', 'descending');
    const sharesHeader = table.getByRole('columnheader', { name: 'Shares' });
    await sharesHeader.getByRole('button').click();
    await expect(sharesHeader).toHaveAttribute('aria-sort', 'descending');
    await expect(weightHeader).not.toHaveAttribute('aria-sort', /./);
    await sharesHeader.getByRole('button').click();
    await expect(sharesHeader).toHaveAttribute('aria-sort', 'ascending');
  });

  // TradingView (SPY, re-measured 2026-10-27 at 1301): the About's Show more #2962ff in light and
  // #5b9cf6 in dark; the payout history's Show more button black (white in dark) in a #ebebeb
  // (#464646) ring, whose hover fills it and its ring #f2f2f2 (#222 in dark since early November,
  // TradingView's --color-cold-gray-800, re-measured 2026-11-07).
  test("SPY: the Show more controls take TradingView's inks in both themes", async ({ page }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    const about = financialsView(page).locator('.fin-about.is-fund .fin-more');
    const button = financialsView(page).locator('.fin-more-btn');
    const terminal = page.locator('.chart-terminal');
    for (const [theme, link, ink, ring, fill] of [
      ['light', 'rgb(41, 98, 255)', 'rgb(0, 0, 0)', 'rgb(235, 235, 235)', 'rgb(242, 242, 242)'],
      ['dark', 'rgb(91, 156, 246)', 'rgb(255, 255, 255)', 'rgb(70, 70, 70)', 'rgb(34, 34, 34)'],
    ] as const) {
      await terminal.evaluate((node, value) => node.setAttribute('data-theme', value), theme);
      await expect(about).toHaveCSS('color', link);
      await page.mouse.move(0, 0);
      await expect(button).toHaveCSS('color', ink);
      await expect(button).toHaveCSS('border-top-color', ring);
      await button.hover();
      await expect(button).toHaveCSS('background-color', fill);
      await expect(button).toHaveCSS('border-top-color', fill);
    }
  });

  // TradingView (SPY, re-measured 2026-10-27 at 1916 and 801): a range button rests in the body ink
  // inside a transparent 1px border, and hovered or committed takes the fill, as background and
  // border, with the strong ink, the committed one unchanged under the pointer; See all holdings is #2962ff (#5b9cf6 in dark) and hovers #1e53e5 (#3179f5) on #e3effd
  // (#142e61) with no underline, the fill 10px past the line each side and 4px above and below; the
  // Home page link and its glyph hover #1e53e5 in both themes, from anywhere in its box: padding 2
  // and margin -2 (107 × 28 for ssga.com at 1916, re-measured 2026-10-31), so the host keeps its
  // place. The letter logos are 11/700, #636363 on #222 in dark (re-measured 2026-11-07; #1a1a1a until
  // early November) and white on #ebebeb in light,
  // in the Issuer's 18px circle and the Top 10's 24px ones.
  test("SPY: the range buttons and the fund links take TradingView's inks in both themes", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    const view = financialsView(page);
    const ranges = view
      .locator('section.fin-section', {
        has: page.getByRole('heading', { name: 'Assets under management (AUM)' }),
      })
      .getByRole('group', { name: 'Range' });
    const committed = ranges.getByRole('button', { name: '1M' });
    const resting = ranges.getByRole('button', { name: '3M' });
    const seeAll = view.getByRole('button', { name: 'See all holdings' });
    const home = view.locator('.fin-stat-value > .fin-ext-link');
    const terminal = page.locator('.chart-terminal');
    const seeAllLine = (await seeAll.locator('svg').boundingBox())!;
    const seeAllBox = (await seeAll.boundingBox())!;
    expect(seeAllBox.height).toBe(32);
    expect(seeAllLine.x + seeAllLine.width + 10).toBeCloseTo(seeAllBox.x + seeAllBox.width, 1);
    await expect(resting).toHaveCSS('border-left-width', '1px');
    await expect(resting).toHaveCSS('border-right-width', '1px');
    expect((await resting.boundingBox())!.height).toBe(40);
    await expect(home).toHaveCSS('padding', '2px');
    await expect(home).toHaveCSS('margin', '-2px');
    const homeBox = (await home.boundingBox())!;
    const homeValue = (await home.locator('xpath=..').boundingBox())!;
    expect(homeBox.height).toBe(28);
    expect(homeBox.x).toBeCloseTo(homeValue.x - 2, 1);
    expect(homeBox.y).toBeCloseTo(homeValue.y - 2, 1);
    const issuerLogo = view.locator('.fin-stat-value.is-issuer > .fin-logo');
    const holdingLogo = view.locator('.fin-logo.is-md').first();
    for (const [logo, size] of [
      [issuerLogo, 18],
      [holdingLogo, 24],
    ] as const) {
      const logoBox = (await logo.boundingBox())!;
      expect([logoBox.width, logoBox.height]).toEqual([size, size]);
      await expect(logo).toHaveCSS('font-size', '11px');
      await expect(logo).toHaveCSS('font-weight', '700');
    }
    for (const [theme, ink, strong, fill, link, linkHover, linkFill, logoFill, logoInk] of [
      ['light', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)', 'rgb(242, 242, 242)', 'rgb(41, 98, 255)', 'rgb(30, 83, 229)', 'rgb(227, 239, 253)', 'rgb(235, 235, 235)', 'rgb(255, 255, 255)'],
      ['dark', 'rgb(184, 184, 184)', 'rgb(255, 255, 255)', 'rgb(34, 34, 34)', 'rgb(91, 156, 246)', 'rgb(49, 121, 245)', 'rgb(20, 46, 97)', 'rgb(34, 34, 34)', 'rgb(99, 99, 99)'],
    ] as const) {
      await terminal.evaluate((node, value) => node.setAttribute('data-theme', value), theme);
      for (const logo of [issuerLogo, holdingLogo]) {
        await expect(logo).toHaveCSS('background-color', logoFill);
        await expect(logo).toHaveCSS('color', logoInk);
      }
      await page.mouse.move(0, 0);
      await expect(committed).toHaveAttribute('aria-pressed', 'true');
      await expect(committed).toHaveCSS('background-color', fill);
      await expect(committed).toHaveCSS('border-top-color', fill);
      await expect(committed).toHaveCSS('color', strong);
      await expect(resting).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(resting).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
      await expect(resting).toHaveCSS('color', ink);
      await committed.hover();
      await expect(committed).toHaveCSS('background-color', fill);
      await expect(committed).toHaveCSS('border-top-color', fill);
      await expect(committed).toHaveCSS('color', strong);
      await resting.hover();
      await expect(resting).toHaveCSS('background-color', fill);
      await expect(resting).toHaveCSS('border-top-color', fill);
      await expect(resting).toHaveCSS('color', strong);

      await page.mouse.move(0, 0);
      await expect(seeAll).toHaveCSS('color', link);
      await expect(seeAll).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await seeAll.hover();
      await expect(seeAll).toHaveCSS('color', linkHover);
      await expect(seeAll).toHaveCSS('background-color', linkFill);
      await expect(seeAll).toHaveCSS('text-decoration-line', 'none');

      await home.hover();
      await expect(home).toHaveCSS('color', 'rgb(30, 83, 229)');
      await expect(home.locator('.fin-ext')).toHaveCSS('color', 'rgb(30, 83, 229)');
      // The 2px rim past the host is the link too.
      await page.mouse.move(0, 0);
      const rim = (await home.boundingBox())!;
      await page.mouse.move(rim.x + 1, rim.y + rim.height / 2);
      await expect(home).toHaveCSS('color', 'rgb(30, 83, 229)');
    }
  });

  // TradingView's container steps on the fund stat grids (re-measured 2026-10-31, SPY, at areas
  // 701, 702, 957, 958, 1213, 1214 and 1854): one per row under 702, 20 apart, with the values at
  // 16/600/24 (the Home page link 98.95 wide); two from 702, three from 958, four from 1214 and
  // five from 1854, the values 18/600/24. The Home page link stays 28 tall and its glyph 4 under
  // the value line's top at either size. Top 10 holdings: one list of ten under 1214 (one head,
  // rows 49 apart with a rule between each), two tables from 1214 (re-measured 2026-11-01 at areas
  // 1213 and 1214; 2026-10-31 at 957 and 958). From the title's top: the 40px head at 36, the rows
  // from 76 with their rule on top, the weight row's rule (566 one list, 272 two tables) and its
  // caption 41 under that rule (TradingView's 607 and 313).
  test("SPY: the stat grids and Top 10 step where TradingView's in-chart view does", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    const view = financialsView(page);
    await expect(view.locator('.fin-stat-value > .fin-ext-link')).toBeVisible();
    const wide = { gap: '24px 32px', value: '18px', home: 107 };
    const areas = [
      { areaWidth: 701, columns: 1, gap: '20px', value: '16px', home: 98.95, top10: 1 },
      { areaWidth: 702, columns: 2, ...wide, top10: 1 },
      { areaWidth: 957, columns: 2, ...wide, top10: 1 },
      { areaWidth: 958, columns: 3, ...wide, top10: 1 },
      { areaWidth: 1213, columns: 3, ...wide, top10: 1 },
      { areaWidth: 1214, columns: 4, ...wide, top10: 2 },
      { areaWidth: 1854, columns: 5, ...wide, top10: 2 },
    ];
    for (const { areaWidth, columns, ...expected } of areas) {
      await page.setViewportSize({ width: areaWidth + 350, height: 1038 });
      await expect.poll(() => view.evaluate((node) => node.getBoundingClientRect().width)).toBe(areaWidth);
      const read = await view.evaluate((node) => {
        const grids = [...node.querySelectorAll('.fin-stats')];
        const link = node.querySelector('.fin-stat-value > .fin-ext-link')!;
        const value = link.parentElement!;
        const linkBox = link.getBoundingClientRect();
        return {
          // The shown stats: Fund info holds both identifier shapes and draws one.
          columns: grids.map(
            (grid) =>
              new Set(
                [...grid.children]
                  .filter((stat) => stat.getClientRects().length > 0)
                  .map((stat) => Math.round(stat.getBoundingClientRect().x)),
              ).size,
          ),
          gap: getComputedStyle(grids[0]).gap,
          value: getComputedStyle(value).fontSize,
          home: Math.round(linkBox.width * 100) / 100,
          link: linkBox.height,
          glyph: link.querySelector('svg')!.getBoundingClientRect().y - value.getBoundingClientRect().y,
          top10: new Set(
            [...node.querySelector('.fin-top10')!.children].map((half) =>
              Math.round(half.getBoundingClientRect().x),
            ),
          ).size,
          top10Heads: [...node.querySelectorAll('.fin-top10 .fin-dhead')].filter(
            (head) => head.getBoundingClientRect().height > 1,
          ).length,
          top10Steps: (() => {
            const tops = [...node.querySelectorAll('.fin-top10 .fin-drow:not(.fin-dhead)')].map(
              (row) => Math.round(row.getBoundingClientRect().top),
            );
            return [...new Set(tops.slice(1).map((top, index) => top - tops[index]))].sort(
              (left, right) => left - right,
            );
          })(),
          top10Box: (() => {
            const titleTop = node.querySelector('h3.fin-subhead.is-top10')!.getBoundingClientRect().top;
            const head = [...node.querySelectorAll('.fin-top10 .fin-dhead')].find(
              (candidate) => candidate.getBoundingClientRect().height > 1,
            )!;
            const rows = [...node.querySelectorAll('.fin-top10 .fin-drow:not(.fin-dhead)')];
            const closingRule = node.querySelector('.fin-top10 .fin-dtable.is-closed')!.getBoundingClientRect().bottom - 1;
            return {
              head: [head.getBoundingClientRect().top - titleTop, head.getBoundingClientRect().height],
              firstRow: rows[0].getBoundingClientRect().top - titleTop,
              rulesOnTop: rows.every((row) => {
                const style = getComputedStyle(row);
                return style.borderTopWidth === '1px' && style.borderBottomWidth === '0px';
              }),
              closingRule: closingRule - titleTop,
              caption: node.querySelector('.fin-top10 .fin-progress-caption')!.getBoundingClientRect().top - closingRule,
            };
          })(),
        };
      });
      const isOneList = expected.top10 === 1;
      expect(read, `area ${areaWidth}`).toEqual({
        columns: [columns, columns, columns],
        ...expected,
        link: 28,
        glyph: 4,
        top10Heads: isOneList ? 1 : 2,
        // One list: ten rows on a 49 pitch. Two tables: six then four, both from the same top.
        top10Steps: isOneList ? [49] : [-245, 49],
        top10Box: { head: [36, 40], firstRow: 76, rulesOnTop: true, closingRule: isOneList ? 566 : 272, caption: 41 },
      });
    }
  });

  // TradingView's row rules (re-measured 2026-10-31 on SPY at 1916, both themes): Returns, Top 10,
  // What's in the fund, Breakdown by region and the Holdings rows #222 in dark (TradingView's
  // --color-cold-gray-800, #1a1a1a until early November, re-measured 2026-11-07), a step under the
  // payout history's rule (#303030 since early November, re-measured 2026-11-07 on KO); every row
  // #f2f2f2 in light; the Holdings head #464646 (#ebebeb).
  test("SPY: the fund rows take TradingView's rules in both themes", async ({ page }) => {
    await installFinancialsMocks(page);
    const rule = (locator: Locator) => locator.evaluate((node) => getComputedStyle(node).borderBottomColor);
    // Top 10 rows carry their rule on top, as TradingView's.
    const topRule = (locator: Locator) => locator.evaluate((node) => getComputedStyle(node).borderTopColor);
    const read: Record<string, Record<string, string>> = {};
    for (const theme of ['light', 'dark'] as const) {
      await page.goto('/?symbol=STOCK:SPY');
      await expect(page.locator('.wb-details')).toBeVisible();
      await setChartThemeThroughLayout(page, theme);
      await openMetricsRow(page, 'Profile');
      const view = financialsView(page);
      await expect(view.locator('.fin-list-row').first()).toBeVisible();
      await expect(view.locator('.fin-history-row:not(.is-head)').first()).toBeVisible();
      const rules: Record<string, string> = {
        returns: await rule(view.locator('.fin-dtable.is-returns > .fin-drow').nth(1)),
        top10: await topRule(view.locator('.fin-dtable.is-top10 > .fin-drow').nth(1)),
        top10Close: await rule(view.locator('.fin-dtable.is-closed')),
        list: await rule(view.locator('.fin-list-row').first()),
        history: await rule(view.locator('.fin-history-row:not(.is-head)').first()),
      };
      await sectionTabs(page, 'Profile').filter({ hasText: 'Holdings' }).click();
      const holdings = view.locator('.fin-dtable.is-holdings.is-hoverable');
      await expect(holdings.locator('.fin-drow').nth(2)).toBeVisible();
      rules.holdingsHead = await rule(holdings.locator('.fin-dhead'));
      rules.holdings = await rule(holdings.locator('.fin-drow:not(.fin-dhead)').first());
      read[theme] = rules;
    }
    const rows = (soft: string, history: string, head: string) => ({
      returns: soft,
      top10: soft,
      top10Close: soft,
      list: soft,
      history,
      holdingsHead: head,
      holdings: soft,
    });
    expect(read).toEqual({
      light: rows('rgb(242, 242, 242)', 'rgb(242, 242, 242)', 'rgb(235, 235, 235)'),
      dark: rows('rgb(34, 34, 34)', 'rgb(48, 48, 48)', 'rgb(70, 70, 70)'),
    });
  });

  test('SPY: AUM and Fund Flows hover, step by keyboard and switch range', async ({ page }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    const aum = financialsView(page).getByRole('group', { name: /^Assets under management \(AUM\), last month/ });
    await aum.scrollIntoViewIfNeeded();
    await expect(aum.locator('.fin-series-line')).toBeVisible();
    // The last value's badge on the axis.
    await expect(aum.locator('.fin-value-badge')).toHaveText(/^818\.71\sB$/);
    // The fixture clock is a Saturday: outside the AUM session, no last-point disc.
    await expect(aum.locator('.fin-series-last')).toHaveCount(0);

    // Hover: the crosshair, the dot and the tooltip beside the pointer.
    const box = (await aum.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + 100);
    await expect(aum.locator('.fin-series-crosshair')).toHaveCount(1);
    await expect(aum.locator('.fin-series-dot')).toHaveCount(1);
    const tip = aum.locator('.fin-series-tip');
    await expect(tip.locator('.value')).toHaveText(/^\d+(\.\d{2})?\sB$/);
    await expect(tip.locator('.date')).toHaveText(/^\d{2} [A-Z][a-z]{2} '\d{2}$/);
    const tipBox = (await tip.boundingBox())!;
    expect(tipBox.x).toBeGreaterThan(box.x + box.width * 0.5);
    // TradingView's lightweight-chart tooltip (re-measured 2026-10-27): #2b2b2b in both themes with
    // a 0 2px 4px shadow (20% black in light), padding 6 12, the date #b8b8b8 11/14 4px under the
    // value: 48 tall.
    await expect(tip).toHaveCSS('background-color', 'rgb(43, 43, 43)');
    await expect(tip).toHaveCSS('box-shadow', 'rgba(0, 0, 0, 0.2) 0px 2px 4px 0px');
    await expect(tip).toHaveCSS('padding', '6px 12px');
    await expect(tip.locator('.date')).toHaveCSS('color', 'rgb(184, 184, 184)');
    await expect(tip.locator('.date')).toHaveCSS('line-height', '14px');
    const tipRows = await tip.evaluate((node) => {
      const value = node.querySelector('.value')!.getBoundingClientRect();
      const date = node.querySelector('.date')!.getBoundingClientRect();
      return { gap: date.top - value.bottom, height: node.getBoundingClientRect().height };
    });
    expect(tipRows.gap).toBeCloseTo(4, 1);
    expect(tipRows.height).toBeCloseTo(48, 1);
    // A click focuses the chart without moving the point to the last day.
    const hoveredDate = await tip.locator('.date').textContent();
    await page.mouse.down();
    await page.mouse.up();
    await expect(tip.locator('.date')).toHaveText(hoveredDate ?? '');
    await expect(tip.locator('.value')).not.toHaveText(/^818\.71\sB$/);
    await page.mouse.move(box.x + box.width * 0.5, box.y - 40);
    await expect(tip).toHaveCount(0);

    // Keyboard: a keyboard focus shows the last point, Home the first, Right the next.
    await page.keyboard.press('Shift+Tab');
    await expect(tip).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(aum).toBeFocused();
    await expect(tip.locator('.value')).toHaveText(/^818\.71\sB$/);
    await page.keyboard.press('Home');
    const first = await tip.locator('.date').textContent();
    await page.keyboard.press('ArrowRight');
    await expect(tip.locator('.date')).not.toHaveText(first ?? '');

    // Ranges: 3M redraws the chart; 5Y has no history in the recorded 300 sessions.
    const aumSection = financialsView(page).locator('section.fin-section', {
      has: page.getByRole('heading', { name: 'Assets under management (AUM)' }),
    });
    const aumRanges = aumSection.getByRole('group', { name: 'Range' });
    await expect(aumRanges.getByRole('button', { name: '5Y' })).toBeDisabled();
    await aumRanges.getByRole('button', { name: '3M' }).click();
    await expect(aumRanges.getByRole('button', { name: '3M' })).toHaveAttribute('aria-pressed', 'true');
    await expect(
      financialsView(page).getByRole('group', { name: /^Assets under management \(AUM\), last 3 months/ }),
    ).toBeVisible();

    // Fund Flows: bars by sign, the crosshair over them, no dot.
    const flows = financialsView(page).getByRole('group', { name: /^Daily fund flows, last month/ });
    await flows.scrollIntoViewIfNeeded();
    expect(await flows.locator('rect.fin-mark').count()).toBeGreaterThan(15);
    const flowsBox = (await flows.boundingBox())!;
    await page.mouse.move(flowsBox.x + flowsBox.width * 0.3, flowsBox.y + 120);
    await expect(flows.locator('.fin-series-crosshair')).toHaveCount(1);
    await expect(flows.locator('.fin-series-dot')).toHaveCount(0);
    await expect(flows.locator('.fin-series-tip .value')).toHaveText(/^−?\d+(\.\d{2})?\s[KMB]$/);
  });

  // TradingView's lightweight chart (re-measured 2026-11-08, SPY at 1916): the value axis is the
  // widest of the first label, the last label and the badge text + 21, up to an even px; the badge
  // 17 tall from round(y) − 8, its text 10 in, the text rounded up + 16 wide, its fill a path
  // square at the plot and rounded 2 outside; the last-point disc while the AUM session is open;
  // the range row 24 under.
  test("SPY: the AUM and Fund Flows charts take TradingView's axis, badge, disc and range row", async ({
    page,
  }) => {
    // Friday 2026-10-09, 11:00 in New York: inside TradingView's AUM session.
    await page.clock.setFixedTime(new Date('2026-10-09T15:00:00Z'));
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    const readChart = (chart: Locator) =>
      chart.evaluate((box) => {
        const rect = (element: Element) => element.getBoundingClientRect();
        const svg = box.querySelector('svg')!;
        const ticks = [...svg.querySelectorAll<SVGTextElement>(':scope > text:not([text-anchor])')];
        const axis = box.querySelector('.fin-value-axis');
        const badge = box.querySelector('.fin-value-badge');
        let badgeTextWidth = 0;
        if (badge) {
          const probe = ticks[0].cloneNode(false) as SVGTextElement;
          probe.textContent = badge.textContent;
          svg.append(probe);
          badgeTextWidth = probe.getComputedTextLength();
          probe.remove();
        }
        const text = document.createRange();
        const badgeText = badge ? [...badge.childNodes].find((node) => node.nodeType === Node.TEXT_NODE) : null;
        if (badgeText) text.selectNodeContents(badgeText);
        const badgeFill = badge?.querySelector('svg.fin-value-badge-fill') ?? null;
        const lastPoint = svg.querySelector('.fin-series-line')?.getAttribute('d')?.split(' L').at(-1);
        const disc = svg.querySelector('.fin-series-last');
        const range = box.parentElement!.querySelector('.fin-range')!;
        return {
          boxWidth: rect(box).width,
          width: rect(svg).width,
          plotWidth: Number(ticks[0].getAttribute('x')) - 10,
          widest: Math.max(
            ticks[0].getComputedTextLength(),
            ticks[ticks.length - 1].getComputedTextLength(),
            badgeTextWidth,
          ),
          badgeTextWidth,
          axis: axis ? { left: rect(axis).left - rect(svg).left, width: rect(axis).width, height: rect(axis).height } : null,
          badge: badge
            ? {
                left: rect(badge).left - rect(svg).left,
                top: rect(badge).top - rect(svg).top,
                width: rect(badge).width,
                height: rect(badge).height,
                textLeft: text.getBoundingClientRect().left - rect(badge).left,
                radius: getComputedStyle(badge).borderRadius,
                fill: badgeFill
                  ? {
                      box: [rect(badgeFill).left - rect(badge).left, rect(badgeFill).top - rect(badge).top, rect(badgeFill).width, rect(badgeFill).height],
                      d: badgeFill.querySelector('path')!.getAttribute('d'),
                      color: getComputedStyle(badgeFill).fill,
                    }
                  : null,
                background: getComputedStyle(badge).backgroundColor,
                fontSize: getComputedStyle(badge).fontSize,
                tracking: getComputedStyle(badge).letterSpacing,
              }
            : null,
          lastPoint: lastPoint ? lastPoint.split(' ').map(Number) : null,
          disc: disc ? ['cx', 'cy', 'r'].map((name) => Number(disc.getAttribute(name))) : null,
          rangeGap: rect(range.querySelector('button')!).top - rect(svg).bottom,
          rangeWrap: getComputedStyle(range).flexWrap,
          rangeOverflow: getComputedStyle(range).overflowX,
          periodWeights: [...svg.querySelectorAll('text.is-period')].map((label) => getComputedStyle(label).fontWeight),
        };
      });
    const evenWidth = (widest: number) => {
      const width = Math.ceil(widest + 21);
      return width + (width % 2);
    };

    const aum = financialsView(page).getByRole('group', { name: /^Assets under management \(AUM\), last month/ });
    await aum.scrollIntoViewIfNeeded();
    await expect(aum.locator('.fin-series-line')).toBeVisible();
    const aumChart = await readChart(aum);
    const axisWidth = evenWidth(aumChart.widest);
    expect(aumChart.width - aumChart.plotWidth).toBe(axisWidth);
    expect(aumChart.axis).toEqual({ left: aumChart.plotWidth, width: axisWidth, height: 240 });
    const [lastX, lastY] = aumChart.lastPoint!;
    const badgeWidth = Math.ceil(aumChart.badgeTextWidth) + 16;
    expect(aumChart.badge).toEqual({
      left: aumChart.plotWidth,
      top: Math.round(lastY) - 8,
      width: badgeWidth,
      height: 17,
      textLeft: 10,
      radius: '0px',
      fill: {
        box: [0, 0, badgeWidth, 17],
        d: `M0 0H${badgeWidth - 2}A2 2 0 0 1 ${badgeWidth} 2V15A2 2 0 0 1 ${badgeWidth - 2} 17H0Z`,
        // SPY's 1M closes above where it opened: TradingView's green.
        color: 'rgb(8, 153, 129)',
      },
      background: 'rgba(0, 0, 0, 0)',
      fontSize: '12px',
      tracking: 'normal',
    });
    expect(aumChart.disc).toEqual([lastX, lastY, 3]);
    expect(aumChart).toMatchObject({ rangeGap: 24, rangeWrap: 'nowrap', rangeOverflow: 'auto' });
    // A period tick ("Oct") is TradingView's canvas "bold".
    expect(aumChart.periodWeights.length).toBeGreaterThan(0);
    expect(new Set(aumChart.periodWeights)).toEqual(new Set(['700']));

    const flows = financialsView(page).getByRole('group', { name: /^Daily fund flows, last month/ });
    await flows.scrollIntoViewIfNeeded();
    const flowsChart = await readChart(flows);
    expect(flowsChart.width - flowsChart.plotWidth).toBe(evenWidth(flowsChart.widest));
    expect(flowsChart).toMatchObject({ axis: null, badge: null, disc: null, rangeGap: 24 });

    // The lightweight chart floors its box to an even px (re-measured 2026-11-08, SPY): 710 of
    // a 711 box at a 751 area, 712 of 712 at 752; the plot is what the axis leaves.
    for (const [windowWidth, boxWidth, chartWidth] of [
      [1101, 711, 710],
      [1102, 712, 712],
    ] as const) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      for (const chart of [aum, flows]) {
        await chart.scrollIntoViewIfNeeded();
        await expect.poll(async () => (await readChart(chart)).width).toBe(chartWidth);
        const read = await readChart(chart);
        expect(read.boxWidth).toBe(boxWidth);
        expect(read.width - read.plotWidth).toBe(evenWidth(read.widest));
        if (read.axis) expect(read.axis.left).toBe(read.plotWidth);
      }
    }
  });

  // TradingView's lightweight chart draws the AUM and Fund Flows value and time labels in #000 in
  // light and #dbdbdb in dark (its canvases' fillStyle, re-measured 2026-11-08 on SPY at 1916);
  // the other charts' labels keep the view's ink.
  test('SPY: the AUM and Fund Flows labels take TradingView\'s canvas ink in both themes', async ({ page }) => {
    await installFinancialsMocks(page);
    const read: Record<string, string[]> = {};
    for (const theme of ['light', 'dark'] as const) {
      await page.goto('/?symbol=STOCK:SPY');
      await expect(page.locator('.wb-details')).toBeVisible();
      await setChartThemeThroughLayout(page, theme);
      await openMetricsRow(page, 'Profile');
      const view = financialsView(page);
      const charts = view.locator('.fin-series svg.fin-series-chart');
      await expect(charts).toHaveCount(2);
      await expect(charts.first().locator(':scope > text').first()).toBeVisible();
      read[theme] = await charts.evaluateAll((svgs) => [
        ...new Set(
          svgs.flatMap((svg) =>
            [...svg.querySelectorAll<SVGTextElement>(':scope > text')].map((text) => getComputedStyle(text).fill),
          ),
        ),
      ]);
    }
    expect(read).toEqual({ light: ['rgb(0, 0, 0)'], dark: ['rgb(219, 219, 219)'] });
  });

  // TradingView's in-chart Fund info and Holdings step at a 702 analysis area (re-measured
  // 2026-11-08, SPY at windows 801 to 1916): ISIN, CUSIP and FIGI as their own stats below it; the
  // Holdings columns 160 + at least 140 below it and 460 + at least 120 from it, the Symbol column
  // frozen at every width and its seam only once the table has scrolled 5px.
  test('SPY: Fund info and the Holdings table step at the 702 area, the seam once scrolled', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await page.setViewportSize({ width: 801, height: 1000 });
    await openProfile(page, 'STOCK:SPY');
    const fundInfo = financialsView(page).locator('section.fin-section', {
      has: page.getByRole('heading', { name: 'Fund info', exact: true }),
    });
    const readIdentifiers = () =>
      fundInfo.locator('.fin-stat').evaluateAll((stats) =>
        stats
          .filter((stat) => stat.getClientRects().length > 0)
          .map((stat) => stat.querySelector('.fin-stat-label')!.textContent)
          .filter((label) => /^(ISIN|CUSIP|FIGI|Identifiers)$/.test(label ?? '')),
      );
    await expect.poll(readIdentifiers).toEqual(['ISIN', 'CUSIP', 'FIGI']);
    await expect(fundInfo.getByRole('button', { name: 'Copy CUSIP' })).toBeVisible();
    await page.setViewportSize({ width: 1053, height: 1000 });
    await expect.poll(readIdentifiers).toEqual(['Identifiers']);

    await financialsView(page)
      .getByRole('navigation', { name: 'Profile sections' })
      .getByRole('tab', { name: 'Holdings', exact: true })
      .click();
    const table = financialsView(page).getByRole('table', { name: 'Fund composition' });
    await expect(table).toBeVisible();
    const readTable = () =>
      table.evaluate((element) => {
        const row = element.querySelectorAll('.fin-drow')[1]!;
        const first = row.firstElementChild!;
        const name = row.querySelector('.name')!;
        return {
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          cells: [...row.children].map((cell) => Math.round(cell.getBoundingClientRect().width * 100) / 100),
          sticky: getComputedStyle(first).position,
          nameShown: name.getBoundingClientRect().width > 1,
          seam: getComputedStyle(first, '::after').boxShadow,
        };
      });
    const scrollTo = (left: number) =>
      table.evaluate((element, value) => {
        element.scrollLeft = value;
      }, left);
    // 703: 460 + 120 × 3 = 820 scrolls; the name shows.
    expect(await readTable()).toEqual({
      scrollWidth: 820,
      clientWidth: 703,
      cells: [460, 120, 120, 120],
      sticky: 'sticky',
      nameShown: true,
      seam: 'none',
    });
    await scrollTo(4);
    await expect.poll(async () => (await readTable()).seam).toBe('none');
    await scrollTo(5);
    await expect.poll(async () => (await readTable()).seam).toMatch(/0px 0px 6px 0px$/);
    await scrollTo(0);
    await expect.poll(async () => (await readTable()).seam).toBe('none');

    // TradingView's scroller shows no scrollbar and has nothing to scroll down to: the seam
    // strips, half a row past the last row, do not overflow it once shown.
    const readScroll = () =>
      table.evaluate((element) => ({
        scrollbar: getComputedStyle(element).scrollbarWidth,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        lastCellEnd: element.querySelectorAll('.fin-drow')[1]!.lastElementChild!.getBoundingClientRect().right,
        tableEnd: element.getBoundingClientRect().right,
      }));
    for (const left of [5, 10_000]) {
      await scrollTo(left);
      await expect.poll(async () => (await readTable()).seam).toMatch(/0px 0px 6px 0px$/);
      const scroll = await readScroll();
      expect(scroll).toMatchObject({ scrollbar: 'none', scrollHeight: scroll.clientHeight });
      if (left > 5) expect(scroll.lastCellEnd).toBe(scroll.tableEnd);
    }
    await scrollTo(0);

    // Every head keeps TradingView's 18px arrow laid out, hidden until its column is sorted, 4
    // before the title (after it in the Symbol column, whose title stays 20 in), and its title
    // wraps, right-aligned, when the title and the arrow do not fit: "Market value" in a 120 cell
    // takes two lines (re-measured 2026-11-08 at 1053 and 1101; one line in a 140 cell at 801).
    const readHead = () =>
      table.evaluate((element) => {
        const tableLeft = element.getBoundingClientRect().left;
        return [...element.querySelector('.fin-dhead')!.children].map((cell) => {
          const label = cell.querySelector('.fin-sort-label')!;
          const icon = cell.querySelector('.fin-sort svg')!;
          const text = document.createRange();
          text.selectNodeContents(label);
          const lines = [...text.getClientRects()];
          (label as HTMLElement).style.whiteSpace = 'nowrap';
          const oneLine = text.getBoundingClientRect().width;
          (label as HTMLElement).style.whiteSpace = '';
          const style = getComputedStyle(cell);
          const cellBox = cell.getBoundingClientRect();
          const contentRight = cellBox.right - parseFloat(style.paddingRight);
          const content = cellBox.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          const iconBox = icon.getBoundingClientRect();
          const labelBox = label.getBoundingClientRect();
          const isNumeric = cell.classList.contains('num');
          return {
            label: label.textContent,
            lines: lines.length,
            fits: oneLine + 22 <= content,
            icon: [iconBox.width, getComputedStyle(icon).visibility],
            gap: isNumeric ? labelBox.left - iconBox.right : iconBox.left - labelBox.right,
            edge: isNumeric
              ? Math.max(...lines.map((line) => Math.abs(line.right - contentRight)))
              : lines[0].left - tableLeft,
          };
        });
      });
    const head = await readHead();
    expect(head.map(({ label, icon, gap }) => [label, icon, gap])).toEqual([
      ['Symbol', [18, 'hidden'], 4],
      ['Weight %', [18, 'visible'], 4],
      ['Shares', [18, 'hidden'], 4],
      ['Market value', [18, 'hidden'], 4],
    ]);
    expect(head[0].edge).toBe(20);
    for (const cell of head.slice(1)) expect(cell.edge).toBeLessThan(0.5);
    for (const cell of head) expect(cell.lines).toBe(cell.fits ? 1 : 2);
    expect(head[3]).toMatchObject({ fits: false, lines: 2 });

    // 451: 160 + 140 × 3 = 580 scrolls; the name is hidden after a ticker.
    await page.setViewportSize({ width: 801, height: 1000 });
    await expect.poll(async () => (await readTable()).cells).toEqual([160, 140, 140, 140]);
    expect(await readTable()).toMatchObject({ scrollWidth: 580, clientWidth: 451, nameShown: false });
    for (const cell of await readHead()) expect(cell.lines).toBe(cell.fits ? 1 : 2);

    // TradingView's cells start at the row's width and shrink in proportion to it less their
    // padding, so the three columns differ by width (re-measured 2026-11-08 on SPY): 701, then
    // 951 and 1566 (a 1526 table); none scrolls.
    await page.setViewportSize({ width: 1051, height: 1000 });
    await expect.poll(async () => (await readTable()).cells).toEqual([160, 178.28, 178.27, 184.45]);
    expect(await readTable()).toMatchObject({ scrollWidth: 701, clientWidth: 701, nameShown: false });
    await page.setViewportSize({ width: 1301, height: 1000 });
    await expect.poll(async () => (await readTable()).cells).toEqual([460, 161.41, 161.39, 168.2]);
    expect(await readTable()).toMatchObject({ scrollWidth: 951, clientWidth: 951, nameShown: true });
    await page.setViewportSize({ width: 1916, height: 1038 });
    await expect.poll(async () => (await readTable()).cells).toEqual([460, 353.25, 353.25, 359.5]);
    expect(await readTable()).toMatchObject({ scrollWidth: 1526, clientWidth: 1526, nameShown: true });
  });

  // TradingView's fund Profile steps its bars with a container query on the analysis area
  // (DESIGN.md § Financials view, Layout): column gap 16 and no floor at ≤479, 24 and 1 at ≤767,
  // 32 and 2 at ≤979, 48 and 2 above. The amount per distribution's bar is checked against it.
  test("SPY: the dividends bars take TradingView's fund gap for the analysis area", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    const chart = financialsView(page).locator('.fin-fund-dividends svg.fin-chart');
    /** The plot box, its widest y label, its column count and the first bar's edges. */
    const readBar = () =>
      chart.evaluate((svg) => {
        const bars = Array.from(svg.querySelectorAll<SVGRectElement>('rect.fin-mark'), (mark) =>
          mark.getBBox(),
        );
        return {
          boxWidth: svg.getBoundingClientRect().width,
          label: Math.max(
            ...Array.from(svg.querySelectorAll<SVGTextElement>('text.is-value'), (text) =>
              text.getComputedTextLength(),
            ),
          ),
          columnCount: bars.length,
          left: bars[0].x,
          right: bars[0].x + bars[0].width,
        };
      });
    const areas = [
      { windowWidth: 801, areaWidth: 451, gap: 16, floor: 0 },
      { windowWidth: 829, areaWidth: 479, gap: 16, floor: 0 },
      { windowWidth: 830, areaWidth: 480, gap: 24, floor: 1 },
      { windowWidth: 1101, areaWidth: 751, gap: 24, floor: 1 },
      { windowWidth: 1118, areaWidth: 768, gap: 32, floor: 2 },
      { windowWidth: 1330, areaWidth: 980, gap: 48, floor: 2 },
    ];
    for (const { windowWidth, areaWidth, gap, floor } of areas) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect
        .poll(() => financialsView(page).evaluate((view) => view.getBoundingClientRect().width))
        .toBe(areaWidth);
      await chart.scrollIntoViewIfNeeded();
      // One bar a column, as Chromium lays TradingView's out (`layoutBarColumns`): columns sized
      // from their bars, the gap as padding, spacers 4 shrinking to the floor, the bar 80
      // shrinking or centred; its edges on whole pixels, as Chromium paints the bar box.
      expect(resolveBarColumnOptions(gap, 'content', 1).spacerFloor).toBe(floor);
      await expect
        .poll(async () => {
          const { boxWidth, label, columnCount, left, right } = await readBar();
          const plotWidth = boxWidth - 16 - ceilToLayoutUnit(label, 1);
          const [first] = layoutBarColumns(
            plotWidth,
            columnCount,
            1,
            resolveBarColumnOptions(gap, 'content', 1),
          );
          return Math.max(
            Math.abs(left - Math.round(first.bars[0].x)),
            Math.abs(right - Math.round(first.bars[0].x + first.bars[0].width)),
          );
        }, `a ${areaWidth}px area`)
        .toBeLessThanOrEqual(0.02);
    }
  });

  // TradingView (SPY's Profile in-chart, re-measured 2026-11-07 at windows 1101 and 901; AAPL's
  // Dividends at 801): the payout row is at least 774 wide, 604 under a 548 area, in a scroller as
  // wide as the area with no bar, with the stock tab's text tops (+14 / +10 head, +9 / +11 rows).
  test("SPY: the payout history scrolls inside the area at TradingView's minimum rows", async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await page.setViewportSize({ width: 1101, height: 1038 });
    await openProfile(page, 'STOCK:SPY');
    const history = financialsView(page).getByRole('table', { name: 'Dividend payout history' });
    await history.scrollIntoViewIfNeeded();
    for (const [windowWidth, rowWidth] of [
      [1101, 774],
      [901, 774],
      [801, 604],
    ]) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      await expect.poll(async () => (await readPayoutLayout(history)).rowWidth).toBe(rowWidth);
      expect(await readPayoutLayout(history)).toMatchObject({
        clientWidth: windowWidth - 350,
        scrollWidth: rowWidth,
        scrollbarHeight: 0,
        headTops: [10, 10, 10, 10],
        exDateOffCentre: 0,
        rowTops: [9, 11, 11, 11, 11],
        exDateInset: 20,
        cutHeads: [],
      });
    }
  });

  // TradingView wraps a distribution label at its space once its width + 10 passes the column, its
  // 5px padding a side (SPY at 801, live 2026-11-07: "Mar '25", "Sep '25", "Dec '25", "Mar '26"
  // and "Sep '26" on two 17px lines, "Jun '25" and "Jun '26" on one, the pane 179 tall). The rule
  // is read against each label's rendered width, so it holds in any font.
  test("SPY: the dividends labels wrap where TradingView's do", async ({ page }) => {
    await installFinancialsMocks(page);
    await page.setViewportSize({ width: 801, height: 1038 });
    await openProfile(page, 'STOCK:SPY');
    const chart = financialsView(page).locator('.fin-fund-dividends svg.fin-chart');
    await chart.scrollIntoViewIfNeeded();
    await expect(chart.locator('rect.fin-mark').first()).toBeVisible();
    const layout = await chart.evaluate((svg) => {
      const labels = Array.from(svg.querySelectorAll<SVGTextElement>('text[text-anchor="middle"]'));
      const plotWidth = Number(svg.querySelector('rect.fin-grid')?.getAttribute('width'));
      const probe = labels[0].cloneNode(false) as SVGTextElement;
      probe.setAttribute('visibility', 'hidden');
      svg.append(probe);
      const rows = labels.map((label) => {
        const lines = Array.from(label.querySelectorAll('tspan'));
        const text = lines.length
          ? lines.map((line) => line.textContent).join(' ')
          : (label.textContent ?? '');
        probe.textContent = text;
        return {
          text,
          width: probe.getComputedTextLength(),
          lines: lines.length || 1,
          leading: lines.slice(1).map((line) => Number(line.getAttribute('dy'))),
        };
      });
      probe.remove();
      return { pitch: plotWidth / labels.length, rows, height: Number(svg.getAttribute('height')) };
    });
    expect(layout.rows).toHaveLength(7);
    for (const row of layout.rows) {
      expect(row.lines, row.text).toBe(row.width + 10 > layout.pitch ? 2 : 1);
      expect(row.leading, row.text).toEqual(row.lines === 2 ? [17] : []);
    }
    expect(layout.height).toBe(layout.rows.some((row) => row.lines === 2) ? 179 : 162);
  });

  test('SPY: the sunburst tooltip follows the member arcs only', async ({ page }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    const sunburst = financialsView(page).locator('.fin-sunburst');
    await sunburst.scrollIntoViewIfNeeded();
    // The middle of the largest member arc, and two points off the member ring.
    const points = await sunburst.locator('svg').evaluate((svg) => {
      const box = svg.getBoundingClientRect();
      const at = (radius: number, turn: number) => ({
        x: box.left + 160 + radius * Math.sin(turn * 2 * Math.PI),
        y: box.top + 160 - radius * Math.cos(turn * 2 * Math.PI),
      });
      const members = [...svg.querySelectorAll('circle.fin-donut-seg:not(.is-tint)')].map((circle) => ({
        length: Number.parseFloat(circle.getAttribute('stroke-dasharray') ?? '0'),
        start: -Number.parseFloat(circle.getAttribute('stroke-dashoffset') ?? '0'),
      }));
      const largest = members.reduce((best, member) => (member.length > best.length ? member : best));
      const turn = (largest.start + largest.length / 2) / 100;
      return { member: at(145.5, turn), inner: at(115, turn), center: at(0, 0) };
    });
    const tip = page.locator('.fin-tip');
    const hovered = sunburst.locator('.fin-donut-seg.is-hover');
    await page.mouse.move(points.member.x, points.member.y);
    await expect(tip).toHaveCount(1);
    await expect(hovered).toHaveCount(1);
    // TradingView's sunburst tooltip shows at once (re-measured 2026-10-27): no fade.
    await expect(tip).toHaveCSS('animation-name', 'none');
    // Onto the group ring, then the centre: the member's tooltip and darkening go.
    await page.mouse.move(points.inner.x, points.inner.y);
    await expect(tip).toHaveCount(0);
    await expect(hovered).toHaveCount(0);
    await page.mouse.move(points.member.x, points.member.y);
    await expect(tip).toHaveCount(1);
    await page.mouse.move(points.center.x, points.center.y);
    await expect(tip).toHaveCount(0);
    await expect(hovered).toHaveCount(0);
  });

  test('SPY: Escape in the identifiers popover returns focus to its tag', async ({ page }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    // TradingView's copy button (re-measured 2026-10-27): an 18 × 18 box with radius 4 around its
    // 18px glyph, #707070 at rest and black under the pointer, with no fill.
    const copyIsin = financialsView(page).getByRole('button', { name: 'Copy ISIN' });
    const copyBox = (await copyIsin.boundingBox())!;
    expect([copyBox.width, copyBox.height]).toEqual([18, 18]);
    await expect(copyIsin).toHaveCSS('border-radius', '4px');
    await expect(copyIsin).toHaveCSS('color', 'rgb(112, 112, 112)');
    await copyIsin.hover();
    await expect(copyIsin).toHaveCSS('color', 'rgb(0, 0, 0)');
    await expect(copyIsin).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    // Dark (TradingView, 2026-10-27): white under the pointer, #8c8c8c at rest.
    const terminal = page.locator('.chart-terminal');
    await terminal.evaluate((node) => node.setAttribute('data-theme', 'dark'));
    await expect(copyIsin).toHaveCSS('color', 'rgb(255, 255, 255)');
    await page.mouse.move(0, 0);
    await expect(copyIsin).toHaveCSS('color', 'rgb(140, 140, 140)');
    await terminal.evaluate((node) => node.setAttribute('data-theme', 'light'));
    await copyIsin.hover();
    const tag = financialsView(page).getByRole('button', { name: '+2 more' });
    // Its hit area reaches 3px past the painted box (24 × 24, WCAG 2.5.8) and stops short of the
    // "+2 more" tag, 8px to its right. Both boxes are read after the hover, which scrolled.
    const hitBox = (await copyIsin.boundingBox())!;
    const tagBox = (await tag.boundingBox())!;
    const hits = await page.evaluate(
      ({ copy, tag }) => {
        const nameAt = (x: number, y: number) =>
          document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label') ??
          document.elementFromPoint(x, y)?.closest('button')?.textContent ??
          null;
        const midX = copy.x + copy.width / 2;
        const midY = copy.y + copy.height / 2;
        return {
          inside: [
            nameAt(copy.x - 2.5, midY),
            nameAt(copy.x + copy.width + 2.5, midY),
            nameAt(midX, copy.y - 2.5),
            nameAt(midX, copy.y + copy.height + 2.5),
          ],
          // 4.5, not 3.5: hit testing snaps a fractional point by up to half a pixel.
          outside: [nameAt(copy.x - 4.5, midY), nameAt(copy.x + copy.width + 4.5, midY)],
          tag: nameAt(tag.x + tag.width / 2, tag.y + tag.height / 2),
        };
      },
      { copy: hitBox, tag: tagBox },
    );
    expect(hits.inside).toEqual(['Copy ISIN', 'Copy ISIN', 'Copy ISIN', 'Copy ISIN']);
    expect(hits.outside).not.toContain('Copy ISIN');
    expect(hits.tag).toBe('+2 more');
    const popover = financialsView(page).getByRole('group', { name: 'Other identifiers' });
    await tag.focus();
    await page.keyboard.press('Enter');
    await expect(popover).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(popover.getByRole('button', { name: 'Copy CUSIP' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(tag).toBeFocused();
    await expect(tag).toHaveAttribute('aria-expanded', 'false');
    // An outside click closes it too.
    await tag.click();
    await expect(popover).toBeVisible();
    await financialsView(page).getByRole('heading', { name: 'Fund info' }).click();
    await expect(popover).toHaveCount(0);
  });

  test('BND: the Holdings tab lists the 1,000 stored rows and says the list is cut', async ({ page }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:BND');
    await sectionTabs(page, 'Profile').filter({ hasText: 'Holdings' }).click();
    const table = financialsView(page).getByRole('table', {
      name: 'Fund composition, the 1,000 largest of 17,397 holdings',
    });
    await expect(table.getByRole('row')).toHaveCount(1001);
    await expect(financialsView(page).locator('.fin-holdings-note')).toHaveText(
      'Showing the 1,000 largest of 17,397 holdings.',
    );
  });

  test('VXX: an exchange-traded note shows no exposure, classification or holdings', async ({ page }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:VXX');
    await expect(sectionTitles(page)).toHaveText([
      'Key stats',
      'Fund info',
      'Returns',
      'Assets under management (AUM)',
      'Fund Flows',
    ]);
    await sectionTabs(page, 'Profile').filter({ hasText: 'Holdings' }).click();
    await expect(financialsView(page).getByRole('status')).toContainText(
      'VXX is an exchange-traded note: a debt of its issuer that holds no securities.',
    );
  });

  test('an ETF opened as Financials (its asset details failed) becomes a Profile, header included', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    // No instrument: the Metrics entry cannot tell a fund, so it offers Financials.
    await page.route(
      (url) => url.pathname === '/api/asset-details',
      (route) =>
        fulfilFinancialsJson(route, {
          details: {
            assetType: 'stock',
            base: 'STOCK:SPY',
            currency: 'USD',
            fields: {},
            symbol: 'STOCK:SPY',
            updatedAt: Date.now(),
          },
        }),
    );
    await page.goto('/?symbol=STOCK:SPY');
    await expect(page.locator('.wb-details')).toBeVisible();
    await openMetricsRow(page, 'Financials');
    await expect(header(page)).toContainText('• Profile');
    await expect(sectionTabs(page, 'Profile')).toHaveText(['Overview', 'Holdings']);
    await expect(financialsView(page).getByRole('heading', { name: 'Key stats' })).toBeVisible();
  });

  test('a listing the entry read as a fund whose answer is a company becomes Financials', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await page.route(
      (url) => url.pathname === '/api/asset-details',
      (route) =>
        fulfilFinancialsJson(route, {
          details: {
            assetType: 'stock',
            base: 'STOCK:AAOI',
            currency: 'USD',
            fields: {},
            symbol: 'STOCK:AAOI',
            updatedAt: Date.now(),
            instrument: { type: 'fund', typespecs: ['etf'] },
          },
        }),
    );
    await openProfile(page, 'STOCK:AAOI');
    await expect(header(page)).toContainText('• Financials');
    await expect(sectionTabs(page, 'Financials').first()).toHaveText('Overview');
    await expect(sectionTabs(page, 'Financials').filter({ hasText: 'Statements' })).toHaveCount(1);
  });

  test('a fund answers pending until its scan document is stored, then the Profile renders', async ({
    page,
  }) => {
    const pending = {
      status: 'pending',
      symbol: 'SPY',
      sections: { statements: 'unavailable', tradingview: 'pending' },
      retryAfterMs: 1_000,
    };
    await installFinancialsMocks(page, {
      financials: createFinancialsSequence([
        { body: pending, status: 202 },
        { body: readFinancialsFixture('spy') },
      ]),
    });
    await openProfile(page, 'STOCK:SPY');
    await expect(financialsView(page).locator('.fin-preparing')).toBeVisible();
    await expect(financialsView(page).getByRole('heading', { name: 'Key stats' })).toBeVisible({
      timeout: 15_000,
    });
  });

  test('a fund answer from a scanner older than Phase 6 is still being prepared', async ({ page }) => {
    const spy = readFinancialsFixture('spy') as Record<string, unknown> & {
      sections: Record<string, unknown>;
    };
    const older: Record<string, unknown> = {
      ...spy,
      sections: { ...spy.sections, tradingview: 'unavailable' },
    };
    delete older.fundScan;
    delete older.fund;
    delete older.fundSeries;
    delete (older.sections as Record<string, unknown>).fund;
    delete (older.sections as Record<string, unknown>).fundSeries;
    await installFinancialsMocks(page, { financials: createFinancialsSequence([{ body: older }]) });
    await openProfile(page, 'STOCK:SPY');
    await expect(financialsView(page).locator('.fin-preparing')).toBeVisible();
    await expect(financialsView(page).getByRole('heading', { name: 'Key stats' })).toHaveCount(0);
  });
});

test.describe('signed in, touch', () => {
  test.use({ hasTouch: true });

  test.beforeEach(async ({ page }) => {
    await signInAsTestUser(page);
    await installFinancialsFixtureClock(page);
  });

  test('SPY: a tap on the AUM chart does not pin the last point', async ({ page }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    const aum = financialsView(page).getByRole('group', { name: /^Assets under management \(AUM\), last month/ });
    await aum.scrollIntoViewIfNeeded();
    await expect(aum.locator('.fin-series-line')).toBeVisible();
    const box = (await aum.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width * 0.4, box.y + 100);
    await expect(aum).toBeFocused();
    await expect(aum.locator('.fin-series-tip')).toHaveCount(0);
  });
});
