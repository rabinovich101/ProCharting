import { expect, test, type Locator, type Page } from '@playwright/test';

import type {
  EarningsBlockModel,
  EarningsMetricModel,
  EarningsTabModel,
} from '../../procharts/features/financials/lib/earnings-view-model.ts';
import type { FinancialsPeriodMode } from '../../procharts/features/financials/types.ts';
import type { FinancialsReady } from '../../procharts/types/financials.ts';
import aaoiReady from '../../procharts/tests/fixtures/financials/aaoi-ready.json';
import aaplReady from '../../procharts/tests/fixtures/financials/aapl-ready.json';
import { FIN_COLORS, VIZ_COLORS } from '../features/financials/lib/financials-colors.ts';
import {
  buildEarningsTabModel,
  describePeriodRange,
  resolveFirstSlot,
  resolveForecastZone,
  resolvePageWindow,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '../features/financials/lib/financials-view-models.ts';
import { installMocks, openSymbol } from './financials-route';

// The Earnings pill (design/gallery/components/native-financials.html `?view=earnings`). Hard
// targets are the gallery's numbers; the axis column is measured in the system font, so the plot's
// right edge, the pitch and the FORECAST zone are asserted from the measured rules (D1). The facts
// and the tooltips come from the shared model at the hour the page computes them, so a report
// date that moves into "In 6 days" keeps the spec true.

const HOUR_MS = 3_600_000;
const CONTENT_WIDTH = 370;
const AAOI = aaoiReady as unknown as FinancialsReady;
const AAPL = aaplReady as unknown as FinancialsReady;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The model the page draws, at the hour it computes it. */
const readModel = (response: FinancialsReady): Extract<EarningsTabModel, { kind: 'ready' }> => {
  const model = buildEarningsTabModel({
    response,
    isPolling: false,
    nowMs: Math.floor(Date.now() / HOUR_MS) * HOUR_MS,
  });
  if (model.kind !== 'ready') throw new Error(`no earnings: ${model.kind}`);
  return model;
};

const readMetric = (block: EarningsBlockModel, mode: FinancialsPeriodMode): EarningsMetricModel => {
  const state = block[mode];
  if (state.status !== 'ready') throw new Error(`${block.metric} ${mode} is ${state.status}`);
  return state.model;
};

/** A chart's accessible name on a page: "EPS (adjusted), annual, reported and estimate, 2022 to 2028". */
const nameChart = (title: string, model: EarningsMetricModel, pageFromNewest = 0): string => {
  const window = resolvePageWindow(model.columns.length, pageFromNewest);
  const range = describePeriodRange(model.columns.slice(window.start, window.end));
  return `${title}, ${model.mode}, reported and estimate, ${range ?? ''}`;
};

const AAOI_MODEL = readModel(AAOI);
const [AAOI_EPS, AAOI_REVENUE] = AAOI_MODEL.blocks;
const EPS_ANNUAL = readMetric(AAOI_EPS, 'annual');
const EPS_QUARTERLY = readMetric(AAOI_EPS, 'quarterly');
const REVENUE_ANNUAL = readMetric(AAOI_REVENUE, 'annual');
const EPS_NAME = nameChart('EPS (adjusted)', EPS_ANNUAL);
const REVENUE_NAME = nameChart('Revenue', REVENUE_ANNUAL);

/** A chart is laid out once its axis column is measured: the five rules are drawn. */
const expectLaidOut = async (chart: Locator): Promise<void> => {
  await expect(chart).toBeVisible();
  await expect(chart.locator('svg rect[height="1"]')).toHaveCount(5);
};

const openEarnings = async (
  page: Page,
  symbol = 'AAOI',
  options: Parameters<typeof installMocks>[1] = {},
): Promise<void> => {
  await installMocks(page, options);
  await openSymbol(page, symbol);
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-earnings').click();
  await expect(page.getByTestId('financials-earnings')).toBeVisible();
};

const openAaoiCharts = async (page: Page): Promise<{ eps: Locator; revenue: Locator }> => {
  await openEarnings(page);
  const eps = page.getByRole('img', { name: EPS_NAME, exact: true });
  const revenue = page.getByRole('img', { name: REVENUE_NAME, exact: true });
  await expectLaidOut(eps);
  await expectLaidOut(revenue);
  return { eps, revenue };
};

const readBox = async (target: Locator): Promise<Box> => {
  const box = await target.boundingBox();
  if (!box) throw new Error('no box');
  return box;
};

/** A box relative to the chart's top-left. */
const relativeBox = async (chart: Locator, target: Locator): Promise<Box> => {
  const [origin, box] = await Promise.all([readBox(chart), readBox(target)]);
  return { x: box.x - origin.x, y: box.y - origin.y, width: box.width, height: box.height };
};

/** The chart's rules: their pixel rows and the plot's width. */
const readRules = (chart: Locator): Promise<{ y: number; width: number }[]> =>
  chart.locator('svg rect[height="1"]').evaluateAll((rects) =>
    rects.map((rect) => ({
      y: Number(rect.getAttribute('y')),
      width: Number(rect.getAttribute('width')),
    })),
  );

const readPitch = async (chart: Locator): Promise<number> =>
  ((await readRules(chart))[0]?.width ?? 0) / 7;

/** The `Text` box of a chart label (the 17px line a label centres in), relative to the chart. */
const readLabelBox = async (chart: Locator, text: string): Promise<Box> =>
  relativeBox(chart, chart.getByText(text, { exact: true }));

const toRgb = (hex: string): string => {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
};

const readColor = (target: Locator): Promise<string> =>
  target.evaluate((element) => getComputedStyle(element).color);

test('Earnings draws the key facts, then the EPS and Revenue cards on the gallery rows', async ({
  page,
}) => {
  const { eps, revenue } = await openAaoiCharts(page);

  // The four facts in TradingView's order; a projected date leads with "≈ " and says "approximately".
  const facts = page.getByTestId('earnings-facts');
  for (const label of ['Next report date', 'Report period', 'EPS estimate', 'Revenue estimate']) {
    await expect(facts.getByText(label, { exact: true })).toBeVisible();
  }
  const [nextReport, , , revenueEstimate] = AAOI_MODEL.facts;
  if (!nextReport || !revenueEstimate) throw new Error('four facts');
  expect(nextReport.srPrefix).toBe('approximately ');
  await expect(facts.getByText(`≈ ${nextReport.text}`, { exact: true })).toHaveAttribute(
    'aria-label',
    `approximately ${nextReport.text}`,
  );
  await expect(facts.locator('svg')).toHaveCount(0);

  for (const chart of [eps, revenue]) {
    expect(await readBox(chart)).toMatchObject({ width: CONTENT_WIDTH, height: 162 });
    expect((await readRules(chart)).map((rule) => rule.y)).toEqual([7, 40, 72, 105, 137]);
  }

  // The y labels on TradingView's label rows (the value rows + 0.5), right-aligned to the edge.
  const epsTicks = ['12.00', '8.00', '4.00', '0.00', '−4.00'];
  const revenueTicks = ['6.00 B', '4.50 B', '3.00 B', '1.50 B', '0.00'];
  for (const [chart, ticks] of [
    [eps, epsTicks],
    [revenue, revenueTicks],
  ] as const) {
    for (const [index, text] of ticks.entries()) {
      const box = await readLabelBox(chart, text);
      expect(box.height).toBe(17);
      expect(box.y + box.height / 2).toBe([8.5, 40.75, 73, 105.25, 137.5][index]);
    }
  }

  // The hatch and the FORECAST chip from the first forecast column, the chip 20 tall at 109 and
  // centred on the zone the shared lib computes from the measured pitch.
  for (const [chart, model] of [
    [eps, EPS_ANNUAL],
    [revenue, REVENUE_ANNUAL],
  ] as const) {
    const pageWindow = resolvePageWindow(model.columns.length, 0);
    const zone = resolveForecastZone({
      pageWindow,
      forecastFromIndex: model.forecastFromIndex,
      firstSlot: resolveFirstSlot(pageWindow),
      pitch: await readPitch(chart),
    });
    if (zone === null) throw new Error('a forecast zone');
    const chip = await readLabelBox(chart, 'Forecast');
    expect(chip.y + chip.height / 2).toBeCloseTo(119, 0);
    expect(Math.abs(chip.x + chip.width / 2 - zone.chipLeft)).toBeLessThanOrEqual(1);
    await expect(chart.locator('svg line')).not.toHaveCount(0);
  }

  // Facts → first card 24, segment → chart 16, legend text → table 16, table → next card 40.
  const lastFactValue = await readBox(facts.getByText(revenueEstimate.text, { exact: true }));
  const epsCard = await readBox(page.getByTestId('earnings-eps'));
  expect(epsCard.y - (lastFactValue.y + lastFactValue.height)).toBeCloseTo(24, 0);
  const segment = await readBox(page.getByTestId('earnings-eps-period'));
  expect(segment.y).toBeCloseTo(epsCard.y, 0);
  expect((await readBox(eps)).y - (segment.y + segment.height)).toBeCloseTo(16, 0);
  const epsBlock = page.getByTestId('earnings-eps-chart');
  const legendText = await readBox(epsBlock.getByText('Estimate', { exact: true }));
  const epsTable = await readBox(page.getByTestId('earnings-eps-table'));
  expect(epsTable.y - (legendText.y + legendText.height)).toBeCloseTo(16, 0);
  expect(epsTable).toMatchObject({ x: 0, width: 402 });
  const revenueCard = await readBox(page.getByTestId('earnings-revenue'));
  expect(revenueCard.y - (epsTable.y + epsTable.height)).toBeCloseTo(40, 0);

  // The pagers page the seven periods: Earlier from the newest page, Later disabled on it.
  const earlier = epsBlock.getByRole('button', { name: 'Earlier periods', exact: true });
  const later = epsBlock.getByRole('button', { name: 'Later periods', exact: true });
  await expect(earlier).not.toHaveAttribute('aria-disabled', 'true');
  await expect(later).toHaveAttribute('aria-disabled', 'true');
});

test('the tables hold Reported, Estimate and the toned Surprise row', async ({ page }) => {
  await openAaoiCharts(page);
  for (const [testID, model] of [
    ['earnings-eps-table', EPS_ANNUAL],
    ['earnings-revenue-table', REVENUE_ANNUAL],
  ] as const) {
    const table = page.getByTestId(testID);
    await expect(table.getByText('Metrics', { exact: true })).toBeVisible();
    await expect(table.getByText(`Currency: ${model.currency}`, { exact: true })).toBeVisible();
    for (const label of ['Reported', 'Estimate', 'Surprise']) {
      await expect(table.getByText(label, { exact: true })).toBeVisible();
    }
    const surprise = model.table.rows.find((row) => row.id === 'surprise');
    const toned = surprise?.cells.filter((cell) => cell.tone === 'up' || cell.tone === 'down') ?? [];
    expect(toned.length).toBeGreaterThan(0);
    for (const cell of toned) {
      const color = cell.tone === 'up' ? FIN_COLORS.up : FIN_COLORS.down;
      expect(await readColor(table.getByText(cell.text, { exact: true }).first())).toBe(toRgb(color));
    }
  }
});

test('Quarterly is 179 tall; each card keeps its own mode; a switch opens the newest page', async ({
  page,
}) => {
  await openAaoiCharts(page);
  const epsBlock = page.getByTestId('earnings-eps-chart');
  await epsBlock.getByRole('button', { name: 'Earlier periods', exact: true }).click();
  const earlierName = nameChart('EPS (adjusted)', EPS_ANNUAL, 1);
  await expect(page.getByRole('img', { name: earlierName, exact: true })).toBeVisible();

  await page.getByTestId('earnings-eps-period').getByRole('radio', { name: 'Quarterly' }).click();
  const quarterlyName = nameChart('EPS (adjusted)', EPS_QUARTERLY);
  const quarterly = page.getByRole('img', { name: quarterlyName, exact: true });
  await expectLaidOut(quarterly);
  await expect.poll(async () => (await quarterly.boundingBox())?.height).toBe(179);
  // Q4 '25 to Q2 '27, each label in two lines: the period over its year.
  await expect(quarterly.getByText("'25", { exact: true })).toHaveCount(1);
  await expect(quarterly.getByText("'26", { exact: true })).toHaveCount(4);
  await expect(quarterly.getByText("'27", { exact: true })).toHaveCount(2);
  await expect(page.getByRole('img', { name: REVENUE_NAME, exact: true })).toBeVisible();

  await page.getByTestId('earnings-eps-period').getByRole('radio', { name: 'Annual' }).click();
  await expect(page.getByRole('img', { name: EPS_NAME, exact: true })).toBeVisible();
});

test('a forecast column prints — for Reported; a reported one adds the toned Surprise', async ({
  page,
}) => {
  const { eps } = await openAaoiCharts(page);
  const pitch = await readPitch(eps);
  const layer = eps.getByTestId('chart-press-layer');
  const tooltip = eps.getByTestId('chart-tooltip');

  // The newest column, 2028: a forecast with no report date.
  const forecast = EPS_ANNUAL.tooltips[EPS_ANNUAL.columns.length - 1];
  if (!forecast) throw new Error('a forecast tooltip');
  expect(forecast.reportedText).toBeNull();
  await layer.tap({ position: { x: 6.5 * pitch, y: 80 } });
  await expect(tooltip).toBeVisible();
  await expect(tooltip.getByText('Reported', { exact: true })).toBeVisible();
  await expect(tooltip.getByText('—', { exact: true })).toBeVisible();
  await expect(tooltip.getByText(forecast.estimateText ?? '', { exact: true })).toBeVisible();
  await expect(tooltip.getByText('USD', { exact: true })).toHaveCount(1);
  const surpriseRows = forecast.surprise === null ? 0 : 1;
  await expect(tooltip.getByText('Surprise', { exact: true })).toHaveCount(surpriseRows);
  await expect(tooltip.getByText('Date', { exact: true })).toHaveCount(forecast.dateText === null ? 0 : 1);
  // Its box ends on the chart's top, clamped inside the chart box.
  await expect
    .poll(async () => {
      const box = await relativeBox(eps, tooltip);
      return Math.round(box.y + box.height);
    })
    .toBe(0);
  const tip = await relativeBox(eps, tooltip);
  expect(tip.x + tip.width).toBeLessThanOrEqual(CONTENT_WIDTH + 0.5);

  // 2025, the newest reported year: Date, both figures and the Surprise in the beat colour.
  const reportedIndex = EPS_ANNUAL.forecastFromIndex === null ? 0 : EPS_ANNUAL.forecastFromIndex - 1;
  const reported = EPS_ANNUAL.tooltips[reportedIndex];
  const window = resolvePageWindow(EPS_ANNUAL.columns.length, 0);
  if (!reported?.surprise || reported.dateText === null) throw new Error('a reported tooltip');
  await layer.tap({ position: { x: (reportedIndex - window.start + 0.5) * pitch, y: 80 } });
  await expect(tooltip.getByText(reported.dateText, { exact: true })).toBeVisible();
  await expect(tooltip.getByText(reported.reportedText ?? '', { exact: true })).toBeVisible();
  await expect(tooltip.getByText(reported.surprise.text, { exact: true })).toBeVisible();
  await expect(
    tooltip.getByText(`(${reported.surprise.percentText ?? ''})`, { exact: true }),
  ).toBeVisible();
  await expect(tooltip.getByText('USD', { exact: true })).toHaveCount(3);
  const beat = reported.surprise.tone === 'up' ? VIZ_COLORS['--viz-beat'] : VIZ_COLORS['--viz-miss'];
  expect(await readColor(tooltip.getByText('Surprise', { exact: true }))).toBe(toRgb(beat ?? ''));
});

test('one selection across the two charts: a tap on Revenue moves it from EPS', async ({ page }) => {
  const { eps, revenue } = await openAaoiCharts(page);
  const pitch = await readPitch(eps);
  const epsTooltip = eps.getByTestId('chart-tooltip');
  const revenueTooltip = revenue.getByTestId('chart-tooltip');
  const epsBand = eps.locator(`svg rect[fill="${FIN_COLORS.hoverBand}"]`);

  await eps.getByTestId('chart-press-layer').tap({ position: { x: 6.5 * pitch, y: 80 } });
  await expect(epsTooltip).toBeVisible();
  await expect(epsBand).toHaveCount(1);

  // Bringing Revenue into view keeps the selection (Expo web sends no scroll-begin), so the tap
  // below is what moves it.
  await revenue.scrollIntoViewIfNeeded();
  await expect(epsTooltip).toBeVisible();

  const revenuePitch = await readPitch(revenue);
  await revenue.getByTestId('chart-press-layer').tap({ position: { x: 3.5 * revenuePitch, y: 80 } });
  await expect(revenueTooltip).toBeVisible();
  await expect(epsTooltip).toHaveCount(0);
  await expect(epsBand).toHaveCount(0);
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(1);

  // Back on EPS: the selection moves again.
  await eps.scrollIntoViewIfNeeded();
  await eps.getByTestId('chart-press-layer').tap({ position: { x: 1.5 * pitch, y: 80 } });
  await expect(epsTooltip).toBeVisible();
  await expect(revenueTooltip).toHaveCount(0);
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(1);
});

test('a confirmed report session draws its glyph after the date and says it', async ({ page }) => {
  const model = readModel(AAPL);
  const [nextReport] = model.facts;
  if (!nextReport) throw new Error('a next report date');
  expect(nextReport.session).toBe('after-close');
  expect(nextReport.srPrefix).toBeNull();
  await openEarnings(page, 'AAPL');
  const facts = page.getByTestId('earnings-facts');
  await expect(facts.getByText(nextReport.text, { exact: true })).toHaveAttribute(
    'aria-label',
    `${nextReport.text}, after market close`,
  );
  await expect(facts.getByText(/≈/)).toHaveCount(0);
  await expect(facts.locator('svg')).toHaveCount(1);
  const value = await readBox(facts.getByText(nextReport.text, { exact: true }));
  const glyph = await readBox(facts.locator('svg'));
  expect(glyph).toMatchObject({ width: 18, height: 18 });
  expect(glyph.x - (value.x + value.width)).toBeCloseTo(4, 0);
});

test('without a TradingView document the pill says so in one line', async ({ page }) => {
  await openEarnings(page, 'AAOI', {
    financials: () => ({
      status: 200,
      json: { ...AAOI, sections: { ...AAOI.sections, tradingview: 'unavailable' }, tradingview: null },
    }),
  });
  const body = page.getByTestId('financials-earnings');
  await expect(body).toContainText(TRADINGVIEW_UNAVAILABLE_COPY);
  await expect(body.getByRole('img')).toHaveCount(0);
  await expect(page.getByTestId('earnings-facts')).toHaveCount(0);
});

test('while the TradingView document loads, the pill shows its spinner', async ({ page }) => {
  await openEarnings(page, 'AAOI', {
    financials: () => ({
      status: 200,
      json: { ...AAOI, sections: { ...AAOI.sections, tradingview: 'pending' }, tradingview: null },
    }),
  });
  const body = page.getByTestId('financials-earnings');
  await expect(body.getByText('Loading earnings', { exact: true })).toBeVisible();
  await expect(body.getByRole('progressbar')).toHaveCount(1);
  await expect(page.getByTestId('earnings-facts')).toHaveCount(0);
});

test('a mode still loading shows its spinner in place of the chart and table', async ({
  page,
}) => {
  // The quote document is still being fetched: Annual loads while Quarterly is drawn.
  await openEarnings(page, 'AAOI', {
    financials: () => ({
      status: 200,
      json: { ...AAOI, sections: { ...AAOI.sections, quote: 'pending' }, quote: null },
    }),
  });
  const epsCard = page.getByTestId('earnings-eps');
  await expect(epsCard.getByText('Loading annual EPS (adjusted)', { exact: true })).toBeVisible();
  const revenueCard = page.getByTestId('earnings-revenue');
  await expect(revenueCard.getByText('Loading annual Revenue', { exact: true })).toBeVisible();
  await page.getByTestId('earnings-eps-period').getByRole('radio', { name: 'Quarterly' }).click();
  const quarterlyName = nameChart('EPS (adjusted)', EPS_QUARTERLY);
  await expectLaidOut(page.getByRole('img', { name: quarterlyName, exact: true }));
});

test('a metric with no figures keeps its title over one line; a mode it lacks is disabled', async ({
  page,
}) => {
  // No quote document (no Annual) and no EPS history (no Quarterly EPS).
  const response = {
    ...AAOI,
    sections: { ...AAOI.sections, quote: 'unavailable' },
    quote: null,
    tradingview: { ...AAOI.tradingview, earnings: [] },
  };
  const model = readModel(response as unknown as FinancialsReady);
  const [eps, revenue] = model.blocks;
  await openEarnings(page, 'AAOI', { financials: () => ({ status: 200, json: response }) });
  const epsCard = page.getByTestId('earnings-eps');
  await expect(epsCard.getByText('EPS (adjusted)', { exact: true })).toBeVisible();
  await expect(epsCard.getByText(eps.unavailableMessage, { exact: true })).toBeVisible();
  await expect(page.getByTestId('earnings-eps-period')).toHaveCount(0);
  const segment = page.getByTestId('earnings-revenue-period');
  await expect(segment.getByRole('radio', { name: 'Annual' })).toHaveAttribute('aria-disabled', 'true');
  await expect(segment.getByRole('radio', { name: 'Quarterly' })).toHaveAttribute('aria-checked', 'true');
  const revenueName = nameChart('Revenue', readMetric(revenue, 'quarterly'));
  await expectLaidOut(page.getByRole('img', { name: revenueName, exact: true }));
});
