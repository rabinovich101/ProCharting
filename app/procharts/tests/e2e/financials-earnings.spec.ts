import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  createFinancialsSequence,
  fulfilFinancialsJson,
  installFinancialsFixtureClock,
  installFinancialsMocks,
  openMetricsRow,
  readFinancialsFixture,
  readPendingFinancialsFixture,
  readPrePhase4FinancialsFixture,
  type FinancialsSequenceStep,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The Financials view's Earnings tab (design/DESIGN.md § Financials view;
 * design/gallery/components/financials-earnings-dividends.html): the key facts, the EPS (adjusted)
 * and Revenue blocks with their own Annual | Quarterly segment, the forecast hatch, the tooltip
 * and the source states. `/api/financials` answers from the committed fixtures; the page clock is
 * pinned to the fixtures' "now" (2026-10-10), so AAOI's next report (Nov 5) is a date, not a
 * distance.
 */

const MINUS = '−';

const financialsView = (page: Page) => page.locator('section.fin-view');
const metricBlock = (page: Page, title: 'EPS (adjusted)' | 'Revenue') =>
  financialsView(page)
    .locator('.fin-metric-block')
    .filter({ has: page.getByRole('heading', { name: title, level: 2, exact: true }) });
const segmentButton = (block: Locator, label: 'Annual' | 'Quarterly') =>
  block.getByRole('button', { name: label, exact: true });
const chartOf = (block: Locator) => block.getByRole('img');
/** The value axis' five labels, top rule first (the x labels are centred, not end-anchored). */
const valueAxisLabels = (block: Locator) => chartOf(block).locator('text[text-anchor="end"]');

/** TradingView's AAOI axes over every column the chart holds, measured 2026-10-11. */
const AAOI_ANNUAL_EPS_AXIS = ['12.00', '8.00', '4.00', '0.00', `${MINUS}4.00`];
const AAOI_QUARTERLY_EPS_AXIS = ['1.05', '0.70', '0.35', '0.00', `${MINUS}0.35`];

const openEarnings = async (page: Page, chartKey: string) => {
  await installFinancialsFixtureClock(page);
  await page.goto(`/?symbol=${chartKey}`);
  await expect(page.locator('.wb-details')).toBeVisible();
  await openMetricsRow(page, 'Financials');
  await expect(financialsView(page)).toBeVisible();
  // The view opens on Overview.
  await financialsView(page)
    .getByRole('navigation', { name: 'Financials sections' })
    .getByRole('tab', { name: 'Earnings' })
    .click();
};

/**
 * Answers `/api/financials` with each step in turn, then keeps answering the last one, as
 * `createFinancialsSequence` does. Every step after the first waits for `release(step)`, so the
 * frame on screen gives way only when the test says.
 */
const installHeldFinancialsSequence = async (
  page: Page,
  steps: readonly FinancialsSequenceStep[],
) => {
  const releases: Array<() => void> = [];
  const gates = steps.map((_, step) =>
    step === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          releases[step] = resolve;
        }),
  );
  let calls = 0;
  await installFinancialsMocks(page, {
    financials: async (route) => {
      const step = Math.min(calls, steps.length - 1);
      calls += 1;
      await gates[step];
      return fulfilFinancialsJson(
        route,
        steps[step].body,
        { 'cache-control': 'private, no-store' },
        steps[step].status ?? 200,
      );
    },
  });
  return { readCalls: () => calls, release: (step: number) => releases[step]() };
};

/** The horizontal centre of an element, in page px. */
const readCenterX = async (locator: Locator) => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box ? box.x + box.width / 2 : 0;
};

test.describe('signed in', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTestUser(page);
  });

  test('AAOI opens on Annual: facts, the newest page under the forecast hatch, the table at its newest', async ({
    page,
  }) => {
    // TradingView's capture window: a 1566px analysis area beside the widget bar.
    await page.setViewportSize({ width: 1916, height: 1038 });
    await installFinancialsMocks(page);
    await openEarnings(page, 'STOCK:AAOI');

    const facts = financialsView(page).locator('.fin-tab-facts');
    await expect(facts.locator('.fin-fact-label')).toHaveText([
      'Next report date',
      'Report period',
      'EPS estimate',
      'Revenue estimate',
    ]);
    const values = facts.locator('.fin-fact-value');
    // Not confirmed (publication type 10): "≈ " for the eye, "approximately" for a screen reader.
    await expect(values.nth(0).locator('[aria-hidden="true"]')).toHaveText('≈');
    await expect(values.nth(0).locator('.sr-only')).toHaveText('approximately');
    await expect(values.nth(0)).toContainText('Nov 5, 2026');
    await expect(values.nth(0)).not.toHaveClass(/is-soon/);
    await expect(values.nth(1)).toHaveText('Q3 2026');
    await expect(values.nth(2)).toHaveText('0.14USD');
    await expect(values.nth(3)).toHaveText(/^268\.11\sMUSD$/);

    for (const title of ['EPS (adjusted)', 'Revenue'] as const) {
      const block = metricBlock(page, title);
      await expect(segmentButton(block, 'Annual')).toHaveAttribute('aria-pressed', 'true');
      await expect(segmentButton(block, 'Quarterly')).toBeEnabled();
      await expect(chartOf(block)).toHaveAccessibleName(
        `${title}, annual, reported and estimate, 2022 to 2028`,
      );
      await expect(block.getByRole('button', { name: 'Later periods' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      await expect(block.locator('.fin-legend .fin-chip')).toHaveText(['Reported', 'Estimate']);
    }

    // The hatch runs from the first forecast year (2026) to the plot's right edge, the chip on it.
    const eps = metricBlock(page, 'EPS (adjusted)');
    // The value axes cover every column, not the page: 2017's 4.62 and 2028's 10.67 count.
    await expect(valueAxisLabels(eps)).toHaveText(AAOI_ANNUAL_EPS_AXIS);
    await expect(valueAxisLabels(metricBlock(page, 'Revenue'))).toHaveText([
      /^6\.00\sB$/,
      /^4\.50\sB$/,
      /^3\.00\sB$/,
      /^1\.50\sB$/,
      '0.00',
    ]);
    const hatch = eps.locator('.fin-forecast');
    await expect(hatch).toBeVisible();
    await expect(eps.locator('.fin-forecast-chip')).toHaveText(/^forecast$/i);
    const hatchBox = await hatch.boundingBox();
    const label2025 = await readCenterX(chartOf(eps).locator('text', { hasText: /^2025$/ }));
    const label2026 = await readCenterX(chartOf(eps).locator('text', { hasText: /^2026$/ }));
    expect(hatchBox).not.toBeNull();
    expect(Math.abs((hatchBox?.x ?? 0) - (label2025 + label2026) / 2)).toBeLessThanOrEqual(1);
    expect(
      Math.abs((await readCenterX(eps.locator('.fin-forecast-chip'))) - (await readCenterX(hatch))),
    ).toBeLessThanOrEqual(1);

    // The table: every reported year and AAOI's three forecast years, opened at the newest columns.
    const table = eps.getByRole('table', { name: 'EPS (adjusted)' });
    await expect(table.getByRole('columnheader')).toHaveText([
      /Metrics\s*Currency: USD/,
      '2017',
      '2018',
      '2019',
      '2020',
      '2021',
      '2022',
      '2023',
      '2024',
      '2025',
      '2026',
      '2027',
      '2028',
    ]);
    const surprise = table.getByRole('row').filter({ hasText: /^Surprise/ });
    await expect(surprise.locator('.fin-yoy.up')).toHaveCount(9);
    await expect(surprise.locator('.fin-yoy').nth(8)).toHaveText('+20.15%');
    const body = eps.locator('.fin-table-body');
    await expect
      .poll(() =>
        body.evaluate((element) => element.scrollWidth - element.clientWidth - element.scrollLeft),
      )
      .toBeLessThanOrEqual(1);
  });

  // TradingView marks the Earnings rows lastRowBorder: the last row keeps its rule unless
  // `@container content-container (min-width: 958px)` (AAOI's Surprise at 801: rgb(242, 242, 242);
  // at 1916 none; re-measured 2026-11-08). Windows 1307 and 1308 leave areas of 957 and 958.
  test('the last row keeps its rule under a 958 analysis area, none from it', async ({ page }) => {
    await page.setViewportSize({ width: 1307, height: 1038 });
    await installFinancialsMocks(page);
    await openEarnings(page, 'STOCK:AAOI');
    const surpriseCells = (title: 'EPS (adjusted)' | 'Revenue') =>
      metricBlock(page, title).locator('.fin-table-body tbody tr.fin-row').last().locator('th, td');
    for (const [windowWidth, rule] of [
      [1307, 'rgb(242, 242, 242)'],
      [1308, 'rgba(0, 0, 0, 0)'],
      [801, 'rgb(242, 242, 242)'],
    ] as const) {
      await page.setViewportSize({ width: windowWidth, height: 1038 });
      for (const title of ['EPS (adjusted)', 'Revenue'] as const) {
        await expect(surpriseCells(title).first()).toHaveText('Surprise');
        await expect(surpriseCells(title).first()).toHaveCSS('border-bottom-color', rule);
        await expect(surpriseCells(title).last()).toHaveCSS('border-bottom-color', rule);
      }
    }
  });

  test('the tooltip: Date, Reported, Estimate and Surprise; a forecast year has its Date and Estimate', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openEarnings(page, 'STOCK:AAOI');

    const eps = metricBlock(page, 'EPS (adjusted)');
    await chartOf(eps)
      .locator('text', { hasText: /^2025$/ })
      .hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip.locator('.label')).toHaveText([
      'Date',
      'Reported',
      'Estimate',
      'Surprise',
    ]);
    await expect(tooltip.locator('.value')).toHaveText([
      'Feb 26, 2026',
      `${MINUS}0.26USD`,
      `${MINUS}0.33USD`,
      /^0\.07USD\s\(20\.15%\)$/,
    ]);
    await expect(tooltip.locator('.label.up')).toHaveText('Surprise');
    await expect(tooltip.locator('.label').first().locator('.fin-dot')).toHaveCount(0);

    await chartOf(eps)
      .locator('text', { hasText: /^2026$/ })
      .hover();
    await expect(tooltip.locator('.label')).toHaveText(['Date', 'Reported', 'Estimate']);
    await expect(tooltip.locator('.value')).toHaveText(['Feb 25, 2027', '—', '0.74USD']);
  });

  test('each block keeps its own mode: EPS on Quarterly returns to its newest page, Revenue stays', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openEarnings(page, 'STOCK:AAOI');

    const eps = metricBlock(page, 'EPS (adjusted)');
    const revenue = metricBlock(page, 'Revenue');
    await eps.getByRole('button', { name: 'Earlier periods' }).click();
    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), annual, reported and estimate, 2017 to 2023',
    );
    // Paging never moves the axis.
    await expect(valueAxisLabels(eps)).toHaveText(AAOI_ANNUAL_EPS_AXIS);

    await segmentButton(eps, 'Quarterly').click();
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), quarterly, reported and estimate, Q4 2025 to Q2 2027',
    );
    await expect(valueAxisLabels(eps)).toHaveText(AAOI_QUARTERLY_EPS_AXIS);
    // Every reported quarter (Q1 '21 to Q2 '26) and the next 4, opened at the newest.
    const heads = eps.getByRole('table', { name: 'EPS (adjusted)' }).getByRole('columnheader');
    await expect(heads).toHaveCount(1 + 22 + 4);
    await expect(heads.nth(1)).toHaveText("Q1 '21");
    await expect(heads.last()).toHaveText("Q2 '27");
    const body = eps.locator('.fin-table-body');
    await expect
      .poll(() =>
        body.evaluate((element) => element.scrollWidth - element.clientWidth - element.scrollLeft),
      )
      .toBeLessThanOrEqual(1);
    await expect(eps.locator('.fin-forecast')).toBeVisible();
    // The oldest page: the same axis, Q1 '21 to Q3 '22.
    for (let click = 0; click < 3; click += 1) {
      await eps.getByRole('button', { name: 'Earlier periods' }).click();
    }
    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), quarterly, reported and estimate, Q1 2021 to Q3 2022',
    );
    await expect(valueAxisLabels(eps)).toHaveText(AAOI_QUARTERLY_EPS_AXIS);

    await expect(segmentButton(revenue, 'Annual')).toHaveAttribute('aria-pressed', 'true');
    await expect(chartOf(revenue)).toHaveAccessibleName(
      'Revenue, annual, reported and estimate, 2022 to 2028',
    );
  });

  test('an older scanner without the quote document: Annual disabled, both blocks on Quarterly, no poll', async ({
    page,
  }) => {
    const log = await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, readPrePhase4FinancialsFixture('aaoi')),
    });
    await openEarnings(page, 'STOCK:AAOI');

    for (const title of ['EPS (adjusted)', 'Revenue'] as const) {
      const block = metricBlock(page, title);
      await expect(segmentButton(block, 'Annual')).toBeDisabled();
      await expect(segmentButton(block, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
      await expect(chartOf(block)).toHaveAccessibleName(
        `${title}, quarterly, reported and estimate, Q4 2025 to Q2 2027`,
      );
    }
    // No quote document: the date prints with no mark.
    const nextReport = financialsView(page).locator('.fin-tab-facts .fin-fact-value').first();
    await expect(nextReport).toHaveText('Nov 5, 2026');
    // The first poll would come 2 s after the answer; there is none.
    await page.waitForTimeout(3_000);
    expect(log.financialsRequests).toHaveLength(1);
  });

  test('the quote document pending: Annual keeps the loading shape, Quarterly renders, then it fills', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: createFinancialsSequence([
        { body: readPendingFinancialsFixture('aaoi', 'quote') },
        { body: readFinancialsFixture('aaoi') },
      ]),
    });
    await openEarnings(page, 'STOCK:AAOI');

    const eps = metricBlock(page, 'EPS (adjusted)');
    // The facts are the scanner document's: real while the quote document is pending.
    await expect(financialsView(page).locator('.fin-tab-facts .fin-fact-value').nth(1)).toHaveText(
      'Q3 2026',
    );
    await expect(eps).toHaveAttribute('aria-busy', 'true');
    await expect(eps.getByRole('status')).toHaveText('Loading annual EPS (adjusted)');
    await expect(eps.locator('svg.fin-chart.is-loading')).toBeVisible();
    await expect(segmentButton(eps, 'Annual')).toHaveAttribute('aria-pressed', 'true');
    await expect(segmentButton(eps, 'Quarterly')).toBeEnabled();

    // The poll backs off 2 s; the second answer carries the quote document.
    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), annual, reported and estimate, 2022 to 2028',
      { timeout: 15_000 },
    );
    await expect(eps).not.toHaveAttribute('aria-busy', 'true');
    await expect(eps.getByRole('status')).toHaveCount(0);
    await expect(financialsView(page).getByRole('button', { name: 'Retry' })).toHaveCount(0);
  });

  test('the quote document failing while Annual has focus: Annual disabled, focus on Quarterly', async ({
    page,
  }) => {
    const body = readFinancialsFixture('aaoi') as Record<string, unknown> & {
      sections: Record<string, unknown>;
    };
    await installFinancialsMocks(page, {
      financials: createFinancialsSequence([
        { body: readPendingFinancialsFixture('aaoi', 'quote') },
        { body: { ...body, sections: { ...body.sections, quote: 'failed' }, quote: null } },
      ]),
    });
    await openEarnings(page, 'STOCK:AAOI');

    const eps = metricBlock(page, 'EPS (adjusted)');
    await expect(eps).toHaveAttribute('aria-busy', 'true');
    await segmentButton(eps, 'Annual').focus();
    await expect(segmentButton(eps, 'Annual')).toBeFocused();

    // The poll backs off 2 s; the second answer reports the quote document failed. A focused
    // button that is disabled drops focus to the page; the block hands it to Quarterly.
    await expect(segmentButton(eps, 'Annual')).toBeDisabled({ timeout: 15_000 });
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    await expect(segmentButton(eps, 'Quarterly')).toBeFocused();
  });

  test('TradingView pending: the loading frame with its real labels and titles', async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(route, readPendingFinancialsFixture('aaoi', 'tradingview')),
    });
    await openEarnings(page, 'STOCK:AAOI');

    const loading = financialsView(page).locator('.fin-earnings-skeleton');
    await expect(loading.getByRole('status')).toHaveText('Loading earnings');
    await expect(loading.locator('.fin-fact-label')).toHaveText([
      'Next report date',
      'Report period',
      'EPS estimate',
      'Revenue estimate',
    ]);
    await expect(loading.locator('svg.fin-chart.is-loading')).toHaveCount(2);
    await expect(loading.locator('.fin-tab-head .fin-h3')).toHaveText([
      'EPS (adjusted)',
      'Revenue',
    ]);
  });

  test("TradingView pending: a switch made in the loading frame is the block's mode once it loads", async ({
    page,
  }) => {
    await installFinancialsMocks(page, {
      financials: createFinancialsSequence([
        { body: readPendingFinancialsFixture('aaoi', 'tradingview') },
        { body: readFinancialsFixture('aaoi') },
      ]),
    });
    await openEarnings(page, 'STOCK:AAOI');

    // The frame's titles and segments are real, so the block locator finds them while it loads.
    const eps = metricBlock(page, 'EPS (adjusted)');
    const revenue = metricBlock(page, 'Revenue');
    await expect(eps.locator('svg.fin-chart.is-loading')).toBeVisible();
    await segmentButton(eps, 'Quarterly').click();
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    await expect(segmentButton(revenue, 'Annual')).toHaveAttribute('aria-pressed', 'true');

    // The poll backs off 2 s; the second answer carries TradingView.
    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), quarterly, reported and estimate, Q4 2025 to Q2 2027',
      { timeout: 15_000 },
    );
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    await expect(chartOf(revenue)).toHaveAccessibleName(
      'Revenue, annual, reported and estimate, 2022 to 2028',
    );
  });

  test("preparing: a switch made in the view's loading frame is the block's mode; another tab resets it", async ({
    page,
  }) => {
    let releaseReady = () => {};
    const readyGate = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    let calls = 0;
    await installFinancialsMocks(page, {
      financials: async (route) => {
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
        // Held until the switch is made, so the frame cannot give way first.
        await readyGate;
        return fulfilFinancialsJson(route, readFinancialsFixture('aaoi'));
      },
    });
    await openEarnings(page, 'STOCK:AAOI');

    // The view's frame (the Earnings tab is not mounted yet) under the preparing line.
    await expect(financialsView(page).getByText('Preparing financial data for AAOI')).toBeVisible();
    const eps = metricBlock(page, 'EPS (adjusted)');
    const revenue = metricBlock(page, 'Revenue');
    await expect(eps.locator('svg.fin-chart.is-loading')).toBeVisible();
    await segmentButton(eps, 'Quarterly').click();
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    releaseReady();

    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), quarterly, reported and estimate, Q4 2025 to Q2 2027',
      { timeout: 15_000 },
    );
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    await expect(chartOf(revenue)).toHaveAccessibleName(
      'Revenue, annual, reported and estimate, 2022 to 2028',
    );

    // Another tab and back: Earnings opens on Annual again.
    const sections = financialsView(page).getByRole('navigation', { name: 'Financials sections' });
    await sections.getByRole('tab', { name: 'Overview' }).click();
    await sections.getByRole('tab', { name: 'Earnings' }).click();
    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), annual, reported and estimate, 2022 to 2028',
    );
  });

  test('TradingView arriving while the loading frame holds focus: the block takes it on the same button', async ({
    page,
  }) => {
    const answers = await installHeldFinancialsSequence(page, [
      { body: readPendingFinancialsFixture('aaoi', 'tradingview') },
      { body: readFinancialsFixture('aaoi') },
    ]);
    await openEarnings(page, 'STOCK:AAOI');

    // The poll after the first answer is held: the frame is the tab's, not the view's.
    await expect.poll(answers.readCalls, { timeout: 15_000 }).toBe(2);
    const eps = metricBlock(page, 'EPS (adjusted)');
    await expect(eps.locator('svg.fin-chart.is-loading')).toBeVisible();
    await segmentButton(eps, 'Quarterly').press('Enter');
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    await expect(segmentButton(eps, 'Quarterly')).toBeFocused();
    answers.release(1);

    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), quarterly, reported and estimate, Q4 2025 to Q2 2027',
    );
    await expect(financialsView(page).locator('.fin-earnings-skeleton')).toHaveCount(0);
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    await expect(segmentButton(eps, 'Quarterly')).toBeFocused();
  });

  test('TradingView arriving with focus outside the loading frame: focus stays there', async ({
    page,
  }) => {
    const answers = await installHeldFinancialsSequence(page, [
      { body: readPendingFinancialsFixture('aaoi', 'tradingview') },
      { body: readFinancialsFixture('aaoi') },
    ]);
    await openEarnings(page, 'STOCK:AAOI');

    await expect.poll(answers.readCalls, { timeout: 15_000 }).toBe(2);
    const eps = metricBlock(page, 'EPS (adjusted)');
    await segmentButton(eps, 'Quarterly').press('Enter');
    const earningsTab = financialsView(page)
      .getByRole('navigation', { name: 'Financials sections' })
      .getByRole('tab', { name: 'Earnings' });
    await earningsTab.focus();
    await expect(earningsTab).toBeFocused();
    answers.release(1);

    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), quarterly, reported and estimate, Q4 2025 to Q2 2027',
    );
    await expect(financialsView(page).locator('.fin-earnings-skeleton')).toHaveCount(0);
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    await expect(earningsTab).toBeFocused();
  });

  test("preparing: focus in the view's loading frame carries to the tab's frame, then to the block", async ({
    page,
  }) => {
    const answers = await installHeldFinancialsSequence(page, [
      {
        status: 202,
        body: {
          status: 'pending',
          symbol: 'AAOI',
          sections: { statements: 'pending', tradingview: 'pending' },
          retryAfterMs: 1_000,
        },
      },
      { body: readPendingFinancialsFixture('aaoi', 'tradingview') },
      { body: readFinancialsFixture('aaoi') },
    ]);
    await openEarnings(page, 'STOCK:AAOI');

    await expect.poll(answers.readCalls, { timeout: 15_000 }).toBe(2);
    const preparing = financialsView(page).getByText('Preparing financial data for AAOI');
    await expect(preparing).toBeVisible();
    const eps = metricBlock(page, 'EPS (adjusted)');
    await segmentButton(eps, 'Quarterly').press('Enter');
    await expect(segmentButton(eps, 'Quarterly')).toHaveAttribute('aria-pressed', 'true');
    await expect(segmentButton(eps, 'Quarterly')).toBeFocused();

    // A stored answer with TradingView pending: the tab's own frame replaces the view's.
    answers.release(1);
    await expect(preparing).toBeHidden();
    await expect(segmentButton(eps, 'Quarterly')).toBeFocused();

    await expect.poll(answers.readCalls, { timeout: 15_000 }).toBe(3);
    answers.release(2);
    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), quarterly, reported and estimate, Q4 2025 to Q2 2027',
    );
    await expect(financialsView(page).locator('.fin-earnings-skeleton')).toHaveCount(0);
    await expect(segmentButton(eps, 'Quarterly')).toBeFocused();
  });

  test('a confirmed session: the glyph sits 4px after the date, on its line', async ({ page }) => {
    await installFinancialsMocks(page);
    // KO's quote document confirms the scanner's date before the open (publication type 11).
    await openEarnings(page, 'STOCK:KO');

    const nextReport = financialsView(page).locator('.fin-tab-facts .fin-fact-value').first();
    await expect(nextReport).toHaveText('Oct 27, 2026, before market open');
    const glyph = nextReport.locator('svg.fin-session');
    await expect(glyph).toHaveCSS('display', 'inline');
    const geometry = await nextReport.evaluate((value) => {
      const box = value.getBoundingClientRect();
      const glyphBox = value.querySelector('svg.fin-session')!.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(value.firstChild!);
      return {
        height: box.height,
        glyphTop: glyphBox.top - box.top,
        glyphGap: glyphBox.left - text.getBoundingClientRect().right,
      };
    });
    // One value line, as the facts beside it: 28px under a 958 area (TradingView's breakpoint
    // class; the default 1280 window leaves 930); the glyph 4px after the text, inside that line.
    expect(geometry.height).toBe(28);
    expect(geometry.glyphTop).toBeGreaterThanOrEqual(0);
    expect(geometry.glyphTop + 18).toBeLessThanOrEqual(28);
    expect(geometry.glyphGap).toBeCloseTo(4, 0);
  });

  test('without the TradingView document the tab is one line', async ({ page }) => {
    const body = readFinancialsFixture('aaoi') as Record<string, unknown> & {
      sections: Record<string, unknown>;
    };
    await installFinancialsMocks(page, {
      financials: (route) =>
        fulfilFinancialsJson(route, {
          ...body,
          sections: { ...body.sections, tradingview: 'unavailable' },
          tradingview: null,
        }),
    });
    await openEarnings(page, 'STOCK:AAOI');

    await expect(financialsView(page).locator('.fin-scroll > .fin-tab-line')).toHaveText(
      "TradingView data isn't available for this company right now.",
    );
    await expect(financialsView(page).locator('.fin-metric-block')).toHaveCount(0);
  });

  test("the value axis: the widest label as rendered sits 16px off the plot, each label on TradingView's row", async ({
    page,
  }) => {
    // No analyst coverage: 4.80 … −1.60, whose narrow 1s are where a proportional-figure measure
    // runs short of the tabular labels (financials-earnings-dividends.html, no analyst coverage).
    const body = readFinancialsFixture('aaoi') as {
      tradingview: Record<string, Array<{ reported: boolean; estimate: number | null }>>;
      quote: Record<string, Array<{ reported: boolean; estimate: number | null }>>;
    };
    const withoutEstimates = (points: Array<{ reported: boolean; estimate: number | null }>) =>
      points.filter((point) => point.reported).map((point) => ({ ...point, estimate: null }));
    body.tradingview.earnings = withoutEstimates(body.tradingview.earnings);
    body.tradingview.revenues = withoutEstimates(body.tradingview.revenues);
    body.quote.annualEarnings = withoutEstimates(body.quote.annualEarnings);
    body.quote.annualRevenues = withoutEstimates(body.quote.annualRevenues);
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, body),
    });
    await openEarnings(page, 'STOCK:AAOI');

    const eps = metricBlock(page, 'EPS (adjusted)');
    await expect(valueAxisLabels(eps)).toHaveText(['4.80', '3.20', '1.60', '0.00', `${MINUS}1.60`]);
    const geometry = await chartOf(eps).evaluate((svg) => {
      const rules = [...svg.querySelectorAll('rect.fin-grid')].map((rule) =>
        rule.getBoundingClientRect(),
      );
      const labels = [...svg.querySelectorAll('text[text-anchor="end"]')].map((label) =>
        label.getBoundingClientRect(),
      );
      return {
        gap: Math.min(...labels.map((label) => label.left)) - rules[0].right,
        offsets: labels.map(
          (label, index) =>
            label.top + label.height / 2 - (rules[index].top + rules[index].height / 2),
        ),
      };
    });
    expect(geometry.gap).toBeCloseTo(16, 0);
    // TradingView's label rows (its value rows + 0.5, as Statements'), not the rules: 1, 0.25,
    // 0.5, -0.25 and 0 under the painted rule rows 7 / 40 / 72 / 105 / 137 (centres 7.5 / 40.5 /
    // 72.5 / 105.5 / 137.5).
    const underRule = [1, 0.25, 0.5, -0.25, 0];
    geometry.offsets.forEach((offset, index) =>
      expect(Math.abs(offset - underRule[index])).toBeLessThanOrEqual(0.5),
    );
  });

  test("TradingView's strip at 1916: ten years scrolled 585, the bars on its pixels, the rules on whole rows", async ({
    page,
  }) => {
    // TradingView's logged-out AAOI (2026-11-01): ten Earnings years, 2019 to 2028, each a seventh
    // of the 1364.203125 plot floored to a layout unit (194.875), on one strip scrolled
    // 1949 - 1364 = 585, so 2022 starts 0.375 left of the plot.
    await page.setViewportSize({ width: 1916, height: 1038 });
    const body = readFinancialsFixture('aaoi') as {
      quote: Record<'annualEarnings' | 'annualRevenues', Array<{ period: string }>>;
    };
    body.quote.annualEarnings = body.quote.annualEarnings.filter(({ period }) => period >= '2019');
    body.quote.annualRevenues = body.quote.annualRevenues.filter(({ period }) => period >= '2019');
    await installFinancialsMocks(page, {
      financials: (route) => fulfilFinancialsJson(route, body),
    });
    await openEarnings(page, 'STOCK:AAOI');

    const eps = metricBlock(page, 'EPS (adjusted)');
    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), annual, reported and estimate, 2022 to 2028',
    );
    const readChart = () =>
      chartOf(eps).evaluate((svg) => ({
        // Each rule is TradingView's 1px rule box on its painted row (a pixel ratio of 1).
        rules: Array.from(svg.querySelectorAll('rect.fin-grid'), (rule) => [
          Number(rule.getAttribute('y')),
          Number(rule.getAttribute('height')),
        ]),
        labels: Array.from(svg.querySelectorAll('text[text-anchor="middle"]'), (label) =>
          Number(label.getAttribute('x')),
        ),
        bars: Array.from(svg.querySelectorAll<SVGRectElement>('rect.fin-mark'), (mark) => {
          const box = mark.getBBox();
          return [box.x, box.x + box.width];
        }),
      }));
    const newest = await readChart();
    expect(newest.rules).toEqual([
      [7, 1],
      [40, 1],
      [72, 1],
      [105, 1],
      [137, 1],
    ]);
    // Every label centred on its strip column: -0.375 + (i + 0.5) * 194.875.
    expect(newest.labels).toEqual([97.06, 291.94, 486.81, 681.69, 876.56, 1071.44, 1266.31]);
    // TradingView's painted 2022 and 2023 bars, from the plot's left edge.
    expect(newest.bars.slice(0, 4)).toEqual([
      [27, 94],
      [100, 167],
      [222, 289],
      [295, 362],
    ]);
    // The hatch starts on 2026's column: 4 * 194.875 - 0.375.
    const hatch = await eps.locator('.fin-forecast').boundingBox();
    const plot = await chartOf(eps).boundingBox();
    expect(hatch).not.toBeNull();
    expect(Math.abs((hatch?.x ?? 0) - (plot?.x ?? 0) - 779.125)).toBeLessThanOrEqual(0.02);

    // The oldest page scrolls 0: 2019 starts on the plot's left edge.
    await eps.getByRole('button', { name: 'Earlier periods' }).click();
    await expect(chartOf(eps)).toHaveAccessibleName(
      'EPS (adjusted), annual, reported and estimate, 2019 to 2025',
    );
    expect((await readChart()).labels[0]).toBe(97.44);
  });
});
