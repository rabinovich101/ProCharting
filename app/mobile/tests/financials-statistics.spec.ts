import { expect, test, type Locator, type Page } from '@playwright/test';

import type { FinancialsPeriodMode } from '../../procharts/features/financials/types.ts';
import type { FinancialsReady } from '../../procharts/types/financials.ts';
import aaoiReady from '../../procharts/tests/fixtures/financials/aaoi-ready.json';
import aaplReady from '../../procharts/tests/fixtures/financials/aapl-ready.json';
import {
  buildStatisticsTabModel,
  describePeriodRange,
  resolvePageWindow,
} from '../features/financials/lib/financials-view-models.ts';
import { installMocks, openSymbol } from './financials-route';

// The Statistics pill (design/gallery/components/native-financials.html `?view=statistics`,
// `statistics-quarterly`, both AAOI). Hard targets are the gallery's numbers; the axis column is
// measured in the system font, so the plot's right edge is asserted as a relation from the
// measured column (D1).

/**
 * The fixtures' "now", the day after their latest settled closes (AAOI Oct 8, AAPL Oct 9, 2026),
 * as the website's specs pin it (`FINANCIALS_FIXTURE_NOW`): Current is priced only within 7 days.
 */
const FIXTURE_NOW = '2026-10-10T12:00:00Z';
const CONTENT_WIDTH = 370;
const AXIS_GAP = 16;

const AAOI = aaoiReady as unknown as FinancialsReady;
const AAPL = aaplReady as unknown as FinancialsReady;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The chart's accessible name for a page, from the same models the body reads. */
const chartName = (
  response: FinancialsReady,
  period: FinancialsPeriodMode,
  pageFromNewest = 0,
): string => {
  const model = buildStatisticsTabModel({
    response,
    period,
    isPolling: false,
    isDepositaryReceipt: false,
    nowMs: Date.parse(FIXTURE_NOW),
  });
  if (model.kind !== 'ready') throw new Error(`no statistics for ${response.symbol}`);
  const { chartColumns } = model.table;
  const window = resolvePageWindow(chartColumns.length, pageFromNewest);
  const range = describePeriodRange(chartColumns.slice(window.start, window.end));
  return `Price to earnings and price to cash flow, ${period}, ${range ?? ''}`;
};

const openStatistics = async (page: Page, symbol: string, name: string): Promise<Locator> => {
  await installMocks(page);
  await page.clock.setFixedTime(new Date(FIXTURE_NOW));
  await openSymbol(page, symbol);
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-statistics').click();
  return waitForChart(page, name);
};

/** The chart once its axis column is measured: the rules are drawn. */
const waitForChart = async (page: Page, name: string): Promise<Locator> => {
  const chart = page.getByRole('img', { name, exact: true });
  await expect(chart).toBeVisible();
  await expect(chart.locator('svg rect[height="1"]')).toHaveCount(5);
  return chart;
};

/** A box relative to `origin`'s top-left. */
const relativeBox = async (origin: Locator, target: Locator): Promise<Box> => {
  const [base, box] = await Promise.all([origin.boundingBox(), target.boundingBox()]);
  if (!base || !box) throw new Error('no box');
  return { x: box.x - base.x, y: box.y - base.y, width: box.width, height: box.height };
};

/** Every text drawn in the chart: its `Text` box and its glyph run, relative to the chart. */
interface ChartLabel {
  text: string;
  box: Box;
  glyphs: Box;
}

const readLabels = (chart: Locator): Promise<ChartLabel[]> =>
  chart.evaluate((node) => {
    const origin = node.getBoundingClientRect();
    const toBox = (rect: DOMRect): Box => ({
      x: rect.left - origin.left,
      y: rect.top - origin.top,
      width: rect.width,
      height: rect.height,
    });
    return [...node.querySelectorAll('[dir="auto"]')].map((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return {
        text: element.textContent ?? '',
        box: toBox(element.getBoundingClientRect()),
        glyphs: toBox(range.getBoundingClientRect()),
      };
    });
  });

const findLabel = (labels: readonly ChartLabel[], text: string): ChartLabel => {
  const label = labels.find((candidate) => candidate.text === text);
  if (!label) throw new Error(`no label ${text}`);
  return label;
};

const readRules = (chart: Locator): Promise<{ y: number; width: number }[]> =>
  chart.locator('svg rect[height="1"]').evaluateAll((rects) =>
    rects.map((rect) => ({
      y: Number(rect.getAttribute('y')),
      width: Number(rect.getAttribute('width')),
    })),
  );

/** A table row's frozen label cell: the label `Text`, its label row, then the cell. */
const leadCell = (table: Locator, label: string): Locator =>
  table.getByText(label, { exact: true }).locator('xpath=../..');

test('the gallery names: AAOI pages 2019 to 2025 and Q4 2024 to Q2 2026; AAPL one page from 2020', () => {
  expect(chartName(AAOI, 'annual')).toBe(
    'Price to earnings and price to cash flow, annual, 2019 to 2025',
  );
  expect(chartName(AAOI, 'quarterly')).toBe(
    'Price to earnings and price to cash flow, quarterly, Q4 2024 to Q2 2026',
  );
  expect(chartName(AAPL, 'annual')).toBe(
    'Price to earnings and price to cash flow, annual, 2020 to 2025',
  );
});

test('Statistics draws its head 40 over the P/E and P/CF chart on the gallery rows', async ({
  page,
}) => {
  const chart = await openStatistics(page, 'AAOI', chartName(AAOI, 'annual'));
  const box = await chart.boundingBox();
  expect(box?.width).toBe(CONTENT_WIDTH);
  expect(box?.height).toBe(162);

  // The head: "Statistics" with the 185 × 34 segment on its line; the chart 40 under it.
  const body = page.getByTestId('financials-statistics');
  await expect(body.getByRole('heading', { name: 'Statistics', exact: true })).toBeVisible();
  const segment = page.getByTestId('statistics-period');
  const segmentBox = await relativeBox(chart, segment);
  expect(segmentBox).toMatchObject({ x: CONTENT_WIDTH - 185, width: 185, height: 34 });
  expect(-(segmentBox.y + segmentBox.height)).toBe(40);

  // The five 1px rules on the gallery's rows; no bar, since 2019 to 2025 are all "—".
  const rules = await readRules(chart);
  expect(rules.map((rule) => rule.y)).toEqual([7, 40, 72, 105, 137]);
  await expect(chart.locator('svg path')).toHaveCount(0);

  // The y labels from the older pages' values on TradingView's label rows, right-aligned.
  const labels = await readLabels(chart);
  const ticks = ['40.00', '30.00', '20.00', '10.00', '0.00'];
  ticks.forEach((text, index) => {
    const { box: labelBox, glyphs } = findLabel(labels, text);
    expect(labelBox.height).toBe(17);
    expect(labelBox.y + labelBox.height / 2).toBe([8.5, 40.75, 73, 105.25, 137.5][index]);
    expect(glyphs.x + glyphs.width).toBeCloseTo(CONTENT_WIDTH, 0);
  });

  // Soft: the plot ends 16 before the widest label; seven period labels centred on their slots.
  const axisWidth = Math.max(...ticks.map((text) => findLabel(labels, text).glyphs.width));
  const plotRight = rules[0]?.width ?? 0;
  expect(Math.abs(plotRight - (CONTENT_WIDTH - AXIS_GAP - axisWidth))).toBeLessThanOrEqual(0.5);
  const pitch = plotRight / 7;
  ['2019', '2020', '2021', '2022', '2023', '2024', '2025'].forEach((text, index) => {
    const { box: labelBox, glyphs } = findLabel(labels, text);
    expect(labelBox.y + labelBox.height / 2).toBe(153.5);
    expect(glyphs.x + glyphs.width / 2).toBeCloseTo((index + 0.5) * pitch, 0);
  });

  // The legend between the pagers; Earlier pages back, Later is at the newest page.
  const block = page.getByTestId('statistics-chart');
  await expect(block.getByText('Price to earnings ratio', { exact: true })).toBeVisible();
  await expect(block.getByText('Price to cash flow ratio', { exact: true })).toBeVisible();
  const earlier = block.getByRole('button', { name: 'Earlier periods', exact: true });
  const later = block.getByRole('button', { name: 'Later periods', exact: true });
  expect(await relativeBox(chart, earlier)).toMatchObject({ x: -8, width: 44, height: 44 });
  expect(await relativeBox(chart, later)).toMatchObject({ x: 334, width: 44, height: 44 });
  await expect(earlier).not.toHaveAttribute('aria-disabled', 'true');
  await expect(later).toHaveAttribute('aria-disabled', 'true');

  // The table 16 under the block, which ends 8 under the legend, run to the screen's edges.
  const table = page.getByTestId('statistics-table');
  const chip = await relativeBox(chart, block.getByText('Price to cash flow ratio', { exact: true }));
  const tableBox = await relativeBox(chart, table);
  expect(tableBox.y - (chip.y + chip.height)).toBeCloseTo(24, 0);
  expect(tableBox).toMatchObject({ x: -16, width: 402 });
});

test('the table opens on Current under its price date, with its groups and TV badges', async ({
  page,
}) => {
  await openStatistics(page, 'AAOI', chartName(AAOI, 'annual'));
  const table = page.getByTestId('statistics-table');
  await expect(table.getByText('Metrics', { exact: true })).toBeVisible();
  await expect(table.getByText('Currency: USD', { exact: true })).toBeVisible();
  await expect(table.getByText('Current', { exact: true })).toBeInViewport();
  const priceDate = table.getByText('Oct 8, 2026', { exact: true });
  await expect(priceDate).toBeInViewport();
  await expect(priceDate).toHaveAttribute('aria-label', 'Price as of Oct 8, 2026');
  await expect(table.getByText('Dec 2025', { exact: true })).toBeVisible();

  // The 48 head; group titles 40 tall for the first, 88 (48 above the title) after it; rows 40.
  expect(
    (await table.getByText('Metrics', { exact: true }).locator('xpath=..').boundingBox())?.height,
  ).toBe(48);
  const groups = [
    'Key stats',
    'Valuation ratios',
    'Profitability ratios',
    'Liquidity ratios',
    'Solvency ratios',
    'Per share metrics',
  ];
  for (const [index, group] of groups.entries()) {
    expect((await leadCell(table, group).boundingBox())?.height).toBe(index === 0 ? 40 : 88);
  }
  expect((await leadCell(table, 'Price to earnings ratio').boundingBox())?.height).toBe(40);
  expect((await leadCell(table, 'Quick ratio').boundingBox())?.height).toBe(40);
  const firstGroup = await relativeBox(table, leadCell(table, 'Key stats'));
  expect(firstGroup.y).toBe(48);

  // A row from TradingView carries the badge, named for its kind.
  await expect(table.getByLabel('Current value from TradingView', { exact: true })).toHaveCount(3);
  await expect(table.getByLabel('Forward ratio from TradingView', { exact: true })).toHaveCount(6);
  await expect(
    leadCell(table, 'Free float').getByLabel('Current value from TradingView', { exact: true }),
  ).toHaveText('TV');
});

test('Quarterly wraps the period labels into a 179 chart and opens its newest page', async ({
  page,
}) => {
  await openStatistics(page, 'AAOI', chartName(AAOI, 'annual'));
  const block = page.getByTestId('statistics-chart');
  await block.getByRole('button', { name: 'Earlier periods', exact: true }).click();
  await waitForChart(page, chartName(AAOI, 'annual', 1));

  await page.getByTestId('statistics-period').getByRole('radio', { name: 'Quarterly' }).click();
  const chart = await waitForChart(page, chartName(AAOI, 'quarterly'));
  await expect.poll(async () => (await chart.boundingBox())?.height).toBe(179);
  expect((await readRules(chart)).map((rule) => rule.y)).toEqual([7, 40, 72, 105, 137]);
  const labels = await readLabels(chart);
  expect(findLabel(labels, 'Q2').box.y + 17 / 2).toBe(153.5);
  expect(labels.filter((label) => label.text === "'26").map((label) => label.box.y + 17 / 2)).toEqual([
    170.5, 170.5,
  ]);
  await expect(
    page.getByTestId('statistics-chart').getByRole('button', { name: 'Later periods', exact: true }),
  ).toHaveAttribute('aria-disabled', 'true');

  // The table takes the quarters, its last rows a frame after the first, and opens on Current.
  const table = page.getByTestId('statistics-table');
  await expect(table.getByText("Q2 '26", { exact: true })).toBeVisible();
  await expect(table.getByText('CapEx per share', { exact: true })).toBeAttached();
  await expect(table.getByText('Current', { exact: true })).toBeInViewport();
  await expect(table.getByText('Free float', { exact: true })).toHaveCount(0);
});

test('AAPL: one page with the legend alone; a tap shows both ratios with no unit', async ({
  page,
}) => {
  const chart = await openStatistics(page, 'AAPL', chartName(AAPL, 'annual'));
  const block = page.getByTestId('statistics-chart');
  await expect(block.getByRole('button', { name: 'Earlier periods', exact: true })).toHaveCount(0);
  await expect(block.getByText('Price to earnings ratio', { exact: true })).toBeVisible();
  // Six periods from the second slot: twelve bars.
  await expect(chart.locator('svg path')).toHaveCount(12);

  const pitch = ((await readRules(chart))[0]?.width ?? 0) / 7;
  const tooltip = chart.getByTestId('chart-tooltip');
  await chart.getByTestId('chart-press-layer').tap({ position: { x: 6.5 * pitch, y: 80 } });
  await expect(tooltip).toBeVisible();
  for (const text of ['Price to earnings ratio', 'Price to cash flow ratio', '34.22', '34.38']) {
    await expect(tooltip.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(tooltip.getByText('USD', { exact: true })).toHaveCount(0);
  await chart.getByTestId('chart-press-layer').tap({ position: { x: 6.5 * pitch, y: 80 } });
  await expect(tooltip).toHaveCount(0);

  await expect(page.getByTestId('statistics-table').getByText('Oct 9, 2026', { exact: true })).toHaveAttribute(
    'aria-label',
    'Price as of Oct 9, 2026',
  );
});

test("Overview's Price to earnings Ratio (TTM) opens Statistics", async ({ page }) => {
  await installMocks(page);
  await page.clock.setFixedTime(new Date(FIXTURE_NOW));
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByRole('link', { name: 'Price to earnings Ratio (TTM)' }).click();
  await expect(page.getByTestId('financials-pill-statistics')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await waitForChart(page, chartName(AAOI, 'annual'));
});

test("a depositary receipt's TradingView table has no unit note", async ({ page }) => {
  await installMocks(page);
  await page.clock.setFixedTime(new Date(FIXTURE_NOW));
  await openSymbol(page, 'TSM');
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-statistics').click();
  const table = page.getByTestId('statistics-table');
  // TradingView prints only "Currency: USD" over an ADR's Statistics (the shared model's unitNote
  // is null since G2e): the first group's title sits right under the 48 head.
  await expect(leadCell(table, 'Key stats')).toBeVisible();
  await expect(table.getByText('USD · per ADR', { exact: true })).toHaveCount(0);
  expect((await relativeBox(table, leadCell(table, 'Key stats'))).y).toBe(48);
});

test('a source still loading shows the spinner over "Loading statistics"', async ({ page }) => {
  const pending = { ...AAOI, sections: { ...AAOI.sections, prices: 'pending' } };
  await installMocks(page, { financials: () => ({ status: 200, json: pending }) });
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-statistics').click();
  const body = page.getByTestId('financials-statistics');
  await expect(body.getByText('Loading statistics', { exact: true })).toBeVisible();
  await expect(body.getByRole('progressbar')).toBeVisible();
  await expect(page.getByTestId('statistics-table')).toHaveCount(0);
});

test('with neither SEC statements nor TradingView history, the title over its line', async ({
  page,
}) => {
  const none = {
    ...AAOI,
    statements: null,
    statementSource: null,
    sections: { ...AAOI.sections, statements: 'unavailable', tradingview: 'unavailable' },
  };
  await installMocks(page, { financials: () => ({ status: 200, json: none }) });
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-statistics').click();
  const body = page.getByTestId('financials-statistics');
  await expect(body.getByRole('heading', { name: 'Statistics', exact: true })).toBeVisible();
  await expect(
    body.getByText('No financial statements are available for this company.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('statistics-period')).toHaveCount(0);
});
