import { expect, test, type Locator, type Page } from '@playwright/test';

import type { DividendsHistoryState } from '../../procharts/features/financials/lib/dividends-view-model.ts';
import type { FinancialsReady } from '../../procharts/types/financials.ts';
import aaplReady from '../../procharts/tests/fixtures/financials/aapl-ready.json';
import aaplYahooDividends from '../../procharts/tests/fixtures/financials/aapl-yahoo-dividends-ready.json';
import tsmReady from '../../procharts/tests/fixtures/financials/tsm-ready.json';
import {
  buildDividendsTabModel,
  describePeriodRange,
  layoutBarSlots,
  readSeriesFigure,
  resolveBarSlotOptions,
  resolvePageWindow,
} from '../features/financials/lib/financials-view-models.ts';
import { installMocks, openSymbol } from './financials-route';

// The Dividends pill (design/gallery/components/native-financials.html `?view=dividends-aapl`, a
// payer, and `?view=dividends`, a non-payer). Hard targets are the gallery's numbers; the axis
// columns are measured in the system font, so the plot's edges, the pitch, the bars and the points
// are asserted as relations from the measured labels (D1).

const AAPL_CHART = 'Dividend history, annual, 2020 to 2025';
const CONTENT_WIDTH = 370;
const AXIS_GAP = 16;
/** AAPL's axes: dividends per share on the right, the FY yield on the left. */
const VALUE_TICKS = ['1.04', '0.78', '0.52', '0.26', '0.00'];
const PERCENT_TICKS = ['0.75%', '0.65%', '0.55%', '0.45%', '0.35%'];

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The payer model of a fixture, through the door, as the body builds it. */
const readPayerHistory = (
  response: unknown,
  displaySymbol: string,
  isDepositaryReceipt: boolean,
): Extract<DividendsHistoryState, { status: 'ready' }> => {
  const model = buildDividendsTabModel({
    response: response as FinancialsReady,
    isPolling: false,
    isDepositaryReceipt,
    displaySymbol,
    nowMs: Date.now(),
  });
  if (model.kind !== 'payer' || model.history.status !== 'ready') throw new Error('not a payer');
  return model.history;
};

const openDividends = async (page: Page, symbol: string): Promise<Locator> => {
  await openSymbol(page, symbol);
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-dividends').click();
  return page.getByTestId('financials-dividends');
};

/** The chart once laid out: its axis columns are measured and the five rules drawn. */
const waitForChart = async (page: Page, name: string): Promise<Locator> => {
  const chart = page.getByRole('img', { name, exact: true });
  await expect(chart).toBeVisible();
  await expect(chart.locator('svg rect[height="1"]')).toHaveCount(5);
  return chart;
};

/** The glyph run's width of each drawn label in the chart, by its text. */
const readGlyphWidths = (chart: Locator): Promise<Record<string, number>> =>
  chart.evaluate((node) => {
    const widths: Record<string, number> = {};
    for (const element of node.querySelectorAll('[dir="auto"]')) {
      const range = document.createRange();
      range.selectNodeContents(element);
      widths[element.textContent ?? ''] = range.getBoundingClientRect().width;
    }
    return widths;
  });

const readBox = async (target: Locator): Promise<Box> => {
  const box = await target.boundingBox();
  if (!box) throw new Error('no box');
  return box;
};

test('AAPL: the four facts, the annual history chart, its Metrics table and every payout', async ({
  page,
}) => {
  await installMocks(page);
  const body = await openDividends(page, 'AAPL');

  // The top stats on the 62 pitch, the amount with its unit.
  const facts = body.getByTestId('dividends-facts');
  for (const [label, value] of [
    ['Last ex-dividend date', 'Aug 10, 2026'],
    ['Last payment date', 'Aug 13, 2026'],
    ['Dividend amount', '0.27'],
    ['Dividend yield TTM', '0.31%'],
  ] as const) {
    await expect(facts.getByText(label, { exact: true })).toBeVisible();
    await expect(facts.getByText(value, { exact: true })).toBeVisible();
  }
  await expect(facts.getByText('USD', { exact: true })).toBeVisible();
  const firstLabel = await readBox(facts.getByText('Last ex-dividend date', { exact: true }));
  const lastLabel = await readBox(facts.getByText('Dividend yield TTM', { exact: true }));
  expect(lastLabel.y - firstLabel.y).toBe(3 * 62);

  // The chart: 370 × 162, 24 under the last fact's 16 of room, the rules on the gallery's rows.
  const chart = await waitForChart(page, AAPL_CHART);
  const chartBox = await readBox(chart);
  expect(chartBox.width).toBe(CONTENT_WIDTH);
  expect(chartBox.height).toBe(162);
  const factsBox = await readBox(facts);
  expect(chartBox.y - (factsBox.y + factsBox.height)).toBe(24);
  const rules = await chart.locator('svg rect[height="1"]').evaluateAll((rects) =>
    rects.map((rect) => Number(rect.getAttribute('y'))),
  );
  expect(rules).toEqual([7, 40, 72, 105, 137]);
  for (const year of ['2020', '2021', '2022', '2023', '2024', '2025']) {
    await expect(chart.getByText(year, { exact: true })).toBeVisible();
  }

  // Soft: the plot starts 16 after the widest yield label and ends 16 before the widest dividend
  // label; six years sit in the last six of seven slots, the bars in the 16 gap, the points on
  // the column centres.
  const glyphWidths = await readGlyphWidths(chart);
  const widest = (labels: readonly string[]): number =>
    Math.max(...labels.map((label) => glyphWidths[label] ?? Number.NaN));
  const rule = chart.locator('svg rect[height="1"]').first();
  const plotLeft = Number(await rule.getAttribute('x'));
  const plotWidth = Number(await rule.getAttribute('width'));
  expect(Math.abs(plotLeft - (widest(PERCENT_TICKS) + AXIS_GAP))).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(plotLeft + plotWidth - (CONTENT_WIDTH - AXIS_GAP - widest(VALUE_TICKS))),
  ).toBeLessThanOrEqual(0.5);
  const pitch = plotWidth / 7;
  const [slot] = layoutBarSlots(pitch, 1, resolveBarSlotOptions(16));
  const bars = await chart.locator('svg path[fill]:not([fill="none"])').evaluateAll((paths) =>
    paths.map((path) => Number(path.getAttribute('d')?.match(/^M([\d.]+) /)?.[1])),
  );
  expect(bars).toHaveLength(6);
  bars.forEach((x, offset) => {
    expect(x).toBeCloseTo(plotLeft + (1 + offset) * pitch + (slot?.x ?? Number.NaN), 1);
  });
  const points = await chart.locator('svg circle').evaluateAll((circles) =>
    circles.map((circle) => Number(circle.getAttribute('cx'))),
  );
  expect(points).toHaveLength(6);
  points.forEach((x, offset) => {
    expect(x).toBeCloseTo(plotLeft + (1 + offset + 0.5) * pitch, 1);
  });

  // Six years fit one page: no pagers, the legend alone; the table 24 under the legend text.
  const block = body.getByTestId('dividend-history-chart');
  await expect(block.getByRole('button', { name: 'Earlier periods' })).toHaveCount(0);
  await expect(block.getByRole('button', { name: 'Later periods' })).toHaveCount(0);
  const yieldChip = block.getByText('Dividend yield (FY) %', { exact: true });
  await expect(block.getByText('Dividends per share (FY)', { exact: true })).toBeVisible();
  await expect(yieldChip).toBeVisible();
  const chip = await readBox(yieldChip);
  expect(chip.y - (chartBox.y + chartBox.height)).toBeCloseTo(8, 0);
  const table = body.getByTestId('dividend-metrics-table');
  const tableBox = await readBox(table);
  expect(tableBox.y - (chip.y + chip.height)).toBeCloseTo(24, 0);
  expect(tableBox.x).toBe(0);
  expect(tableBox.width).toBe(402);
  await expect(table).toHaveAttribute('aria-label', 'Dividend metrics');
  for (const text of ['Metrics', 'Currency: USD', 'Dividends per share (FY)', 'Payout ratio (FY) %']) {
    await expect(table.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(table.getByText('1.02', { exact: true })).toBeVisible();

  // The payout history 48 under the table: its title, then every distribution, newest first.
  const payouts = body.getByTestId('dividends-payout-history');
  const title = payouts.getByRole('heading', { name: 'Dividend payout history' });
  await expect(title).toBeVisible();
  expect((await readBox(title)).y - (tableBox.y + tableBox.height)).toBe(48);
  await expect(payouts.getByText('Quarterly', { exact: true })).toHaveCount(28);
  await expect(payouts.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  await expect(payouts.getByText('Nov 7, 2019', { exact: true })).toBeAttached();
});

test('AAPL: a tap on a year shows its dividend and yield; a second tap drops it', async ({
  page,
}) => {
  await installMocks(page);
  await openDividends(page, 'AAPL');
  const chart = await waitForChart(page, AAPL_CHART);
  const history = readPayerHistory(aaplReady, 'AAPL', false);
  const plotWidth = Number(await chart.locator('svg rect[height="1"]').first().getAttribute('width'));
  const pitch = plotWidth / 7;
  const layer = chart.getByTestId('chart-press-layer');
  const tooltip = chart.getByTestId('chart-tooltip');

  // Six years on seven slots: 2025 is the last slot, the sixth year's offset 5.
  await layer.tap({ position: { x: 6.5 * pitch, y: 80 } });
  await expect(tooltip).toBeVisible();
  for (const entry of history.series) {
    const { text } = readSeriesFigure(entry, 5, history.table.currency);
    await expect(tooltip.getByText(entry.tooltipLabel, { exact: true })).toBeVisible();
    await expect(tooltip.getByText(text, { exact: true })).toBeVisible();
  }
  await expect
    .poll(async () => {
      const [tip, box] = await Promise.all([readBox(tooltip), readBox(chart)]);
      return Math.round(tip.y + tip.height - box.y);
    })
    .toBe(0);

  // The first slot is empty (2020 sits in the second): a tap there drops the selection.
  await layer.tap({ position: { x: 0.5 * pitch, y: 80 } });
  await expect(tooltip).toHaveCount(0);
  await layer.tap({ position: { x: 1.5 * pitch, y: 80 } });
  await expect(tooltip).toBeVisible();
  await layer.tap({ position: { x: 1.5 * pitch, y: 80 } });
  await expect(tooltip).toHaveCount(0);
});

test('AAPL from Yahoo: the source note over 35 ex-dates and amounts', async ({ page }) => {
  await installMocks(page, { financials: () => ({ status: 200, json: aaplYahooDividends }) });
  const body = await openDividends(page, 'AAPL');
  await waitForChart(page, AAPL_CHART);
  const payouts = body.getByTestId('dividends-payout-history');
  await expect(
    payouts.getByText(
      "Ex-dividend dates and amounts from Yahoo Finance. Record and payment dates and the frequency aren't available from this source.",
      { exact: true },
    ),
  ).toBeVisible();
  // One date a row (the ex-date); the record date, payment date and frequency are "—".
  await expect(payouts.getByText(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/)).toHaveCount(35);
  await expect(payouts.getByText('—', { exact: true })).toHaveCount(35 * 3);
});

test('TSM: twenty years page seven at a time; no ADR note row', async ({ page }) => {
  await installMocks(page);
  const body = await openDividends(page, 'TSM');
  const history = readPayerHistory(tsmReady, 'TSM', true);
  const { columns } = history;
  const rangeOf = (pageFromNewest: number): string => {
    const window = resolvePageWindow(columns.length, pageFromNewest);
    return `Dividend history, annual, ${describePeriodRange(columns.slice(window.start, window.end)) ?? ''}`;
  };
  await waitForChart(page, rangeOf(0));

  const block = body.getByTestId('dividend-history-chart');
  const earlier = block.getByRole('button', { name: 'Earlier periods', exact: true });
  const later = block.getByRole('button', { name: 'Later periods', exact: true });
  await expect(earlier).not.toHaveAttribute('aria-disabled', 'true');
  await expect(later).toHaveAttribute('aria-disabled', 'true');
  await earlier.click();
  await waitForChart(page, rangeOf(1));
  await expect(later).not.toHaveAttribute('aria-disabled', 'true');
  await later.click();
  await waitForChart(page, rangeOf(0));

  // TradingView prints only "Currency: USD" over an ADR's Metrics (the shared model's unitNote is
  // null since G2e).
  const table = body.getByTestId('dividend-metrics-table');
  await expect(table.getByText('USD · per ADR', { exact: true })).toHaveCount(0);
  await expect(table.getByText('2006', { exact: true })).toBeAttached();
});

test('JPM: the history is one line between the facts and the payouts', async ({ page }) => {
  await installMocks(page);
  const body = await openDividends(page, 'JPM');
  const line = body.getByTestId('dividend-history-unavailable');
  await expect(line).toHaveText("Dividends per share aren't tagged in this company's SEC statements.");
  const factsBox = await readBox(body.getByTestId('dividends-facts'));
  expect((await readBox(line)).y - (factsBox.y + factsBox.height)).toBe(24);
  await expect(body.getByRole('img', { name: /^Dividend history/ })).toHaveCount(0);
  await expect(body.getByTestId('dividend-metrics-table')).toHaveCount(0);
  await expect(
    body.getByTestId('dividends-payout-history').getByText('Quarterly', { exact: true }),
  ).toHaveCount(28);
});

test('AAOI, a non-payer: the settled "No dividends" fact', async ({ page }) => {
  await installMocks(page);
  const body = await openDividends(page, 'AAOI');
  const fact = body.getByTestId('dividends-empty');
  await expect(fact.getByRole('heading', { name: 'No dividends' })).toBeVisible();
  await expect(
    fact.getByText('AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(body.getByTestId('dividends-facts')).toHaveCount(0);
  await expect(body.getByRole('img', { name: /^Dividend history/ })).toHaveCount(0);
});

/** AAPL's answer with one source still pending (the hook keeps polling it). */
const servePending = (
  section: 'tradingview' | 'prices',
): { financials: () => { status: number; json: unknown } } => ({
  financials: () => ({
    status: 200,
    json: { ...aaplReady, sections: { ...aaplReady.sections, [section]: 'pending' } },
  }),
});

test('TradingView pending: the whole tab is a spinner, payer or not unknown yet', async ({
  page,
}) => {
  await installMocks(page, servePending('tradingview'));
  const body = await openDividends(page, 'AAPL');
  await expect(body.getByTestId('dividends-loading')).toContainText('Loading dividends');
  await expect(body.getByTestId('dividends-facts')).toHaveCount(0);
});

test('prices pending: the facts and payouts are drawn, the history keeps a spinner', async ({
  page,
}) => {
  await installMocks(page, servePending('prices'));
  const body = await openDividends(page, 'AAPL');
  await expect(body.getByTestId('dividend-history-loading')).toContainText(
    'Loading dividend history',
  );
  await expect(body.getByTestId('dividends-facts')).toBeVisible();
  await expect(body.getByRole('img', { name: /^Dividend history/ })).toHaveCount(0);
  await expect(
    body.getByTestId('dividends-payout-history').getByText('Quarterly', { exact: true }),
  ).toHaveCount(28);
});

test('Overview: the "Dividend yield (indicated)" chevron opens Dividends', async ({ page }) => {
  await installMocks(page);
  await openSymbol(page, 'AAPL');
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByRole('link', { name: 'Dividend yield (indicated)' }).click();
  await expect(page.getByTestId('financials-pill-dividends')).toHaveAttribute('aria-selected', 'true');
  await waitForChart(page, AAPL_CHART);
});
