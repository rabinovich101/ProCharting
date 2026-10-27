import { expect, test, type Locator, type Page } from '@playwright/test';

import type { TradingViewFundDailySeries } from '../../../packages/scanner-core/src/financials/document.ts';
import spyReady from '../../procharts/tests/fixtures/financials/spy-ready.json';
import {
  buildFundValueScale,
  buildFundValueTicks,
  describeFundSeriesChart,
  findFundPointIndex,
  formatFundSeriesDate,
  formatFundSeriesValue,
  FUND_SERIES_PLOT_HEIGHT,
  roundCoordinate,
  selectFundRangeWindow,
  toFundSeriesPoints,
} from '../features/financials/lib/financials-view-models.ts';
import { installMocks, openSymbol } from './financials-route';

// The fund Profile's Assets under management (AUM) and Fund Flows sections (DESIGN.md "Native app
// financials and fund Profile"; gallery native-financials.html ?view=profile and ?view=profile-vxx).
// Hard targets are the gallery's numbers: the 370 × 268 box, the label rows, the badge's row, the
// time row, the range row. The axis column is measured in the system font, so the plot's width is
// asserted as a relation to the measured labels (D1).

const UP = 'rgb(8, 153, 129)';
const DOWN = 'rgb(242, 54, 69)';
const FILL = 'rgb(242, 242, 242)';
const CONTENT_WIDTH = 370;
const AXIS_PADDING = 10;
const UNAVAILABLE = 'TradingView data isn’t available for this fund right now.';

const AUM_TITLE = 'Assets under management (AUM)';
/** The gallery's accessible names, word for word. */
const SPY_AUM_NAME = 'Assets under management (AUM), last month, 778.09\u202FB to 823.40\u202FB';
const VXX_AUM_NAME = 'Assets under management (AUM), last month, 498.78\u202FM to 553.75\u202FM';
const FLOWS_NAME = 'Daily fund flows, last month, inflows up and outflows down';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The committed SPY answer's daily series (JSON imports type `status` as a plain string). */
const readSeries = (series: unknown): TradingViewFundDailySeries => series as TradingViewFundDailySeries;
const SPY_AUM = toFundSeriesPoints(readSeries(spyReady.fundSeries.aum));
const SPY_FLOWS = toFundSeriesPoints(readSeries(spyReady.fundSeries.flows));

async function openProfile(
  page: Page,
  symbol: string,
  financials?: (chartKey: string) => { status: number; json: unknown },
): Promise<void> {
  await installMocks(page, financials ? { financials } : {});
  await openSymbol(page, symbol);
  await page.getByTestId('symbol-tab-profile').click();
  await expect(page.getByTestId('fund-profile')).toBeVisible();
}

/** The section's chart once laid out: its axis labels are measured and drawn. */
async function openChart(section: Locator, name: string, firstTick: string): Promise<Locator> {
  await section.scrollIntoViewIfNeeded();
  const chart = section.getByRole('img', { name, exact: true });
  await expect(chart).toBeVisible();
  await expect(chart.getByText(firstTick, { exact: true })).toBeVisible();
  return chart;
}

const relativeBox = async (origin: Locator, target: Locator): Promise<Box> => {
  const [from, box] = await Promise.all([origin.boundingBox(), target.boundingBox()]);
  if (!from || !box) throw new Error('no box');
  return { x: box.x - from.x, y: box.y - from.y, width: box.width, height: box.height };
};

/** Each label drawn over the chart: its 17px line box and its glyph run, relative to the chart. */
const readLabels = (chart: Locator): Promise<{ text: string; box: Box; glyphs: Box }[]> =>
  chart.evaluate((node) => {
    const origin = node.getBoundingClientRect();
    const toBox = (rect: DOMRect): Box => ({
      x: rect.left - origin.left,
      y: rect.top - origin.top,
      width: rect.width,
      height: rect.height,
    });
    return [...node.querySelectorAll('[dir="auto"]')]
      .filter((element) => element.closest('[data-testid="fund-series-badge"]') === null)
      .map((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return {
          text: element.textContent ?? '',
          box: toBox(element.getBoundingClientRect()),
          glyphs: toBox(range.getBoundingClientRect()),
        };
      });
  });

test('SPY AUM: the 268 box, the badge on the last value, and no label under the badge', async ({ page }) => {
  await openProfile(page, 'SPY');
  const section = page.getByTestId('fund-aum');
  const chart = await openChart(section, SPY_AUM_NAME, '810\u202FB');
  const box = await chart.boundingBox();
  expect(box?.width).toBe(CONTENT_WIDTH);
  expect(box?.height).toBe(268);

  // The badge: 16 tall on the last value's row (26.74), in the up colour.
  const badge = chart.getByTestId('fund-series-badge');
  await expect(badge).toHaveText('818.71\u202FB');
  await expect(badge).toHaveCSS('background-color', UP);
  const badgeBox = await relativeBox(chart, badge);
  expect(badgeBox.y).toBeCloseTo(18.74, 1);
  expect(badgeBox.height).toBe(16);

  // "820 B" sits 6.68 from the badge's centre, so it is not drawn; the other four are, each
  // centred on its tick's row and starting 10 into the axis column (the badge's left edge).
  await expect(chart.getByText('820\u202FB', { exact: true })).toHaveCount(0);
  const { points } = selectFundRangeWindow(SPY_AUM, '1M');
  const scale = buildFundValueScale(
    points.map((point) => point.value),
    FUND_SERIES_PLOT_HEIGHT,
  );
  if (scale === null) throw new Error('no scale');
  const ticks = buildFundValueTicks(scale).filter((tick) => tick.label !== '820\u202FB');
  const labels = await readLabels(chart);
  for (const tick of ticks) {
    const label = labels.find((candidate) => candidate.text === tick.label);
    expect(label, tick.label).toBeDefined();
    expect(label?.box.y ?? 0).toBeCloseTo(roundCoordinate(tick.y) - 8.5, 1);
    expect(label?.glyphs.x ?? 0).toBeCloseTo(badgeBox.x + AXIS_PADDING, 1);
    // Soft: the axis column holds the label and 10 a side.
    expect((label?.glyphs.width ?? 0) + 2 * AXIS_PADDING).toBeLessThanOrEqual(CONTENT_WIDTH - badgeBox.x + 0.5);
  }

  // Soft: the plot ends at the badge; 23 sessions, the line's last point on the last slot's centre.
  const line = (await chart.locator('svg path').last().getAttribute('d')) ?? '';
  const lastX = Number(line.match(/L([\d.]+) [\d.]+$/)?.[1]);
  expect(lastX).toBeCloseTo(roundCoordinate(badgeBox.x * (22.5 / 23)), 1);
  await expect(chart.locator('svg path').last()).toHaveAttribute('stroke', '#089981');

  // The time labels on the 254 row: "16", "Oct" in 600, "12".
  const timeLabels = labels.filter((label) => label.box.y > 240);
  expect(timeLabels.map((label) => label.text)).toEqual(['16', 'Oct', '12']);
  timeLabels.forEach((label) => expect(label.box.y + label.box.height / 2).toBe(254));
  await expect(chart.getByText('Oct', { exact: true })).toHaveCSS('font-weight', '600');
});

test('SPY AUM ranges: 1M pressed, 5Y disabled, 3M renames the chart; the row 18 under it', async ({
  page,
}) => {
  await openProfile(page, 'SPY');
  const section = page.getByTestId('fund-aum');
  const chart = await openChart(section, SPY_AUM_NAME, '810\u202FB');
  const button = (label: string): Locator => section.getByRole('button', { name: label, exact: true });

  await expect(button('1M')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('3M')).toHaveAttribute('aria-pressed', 'false');
  await expect(button('5Y')).toHaveAttribute('aria-disabled', 'true');
  for (const label of ['1M', '3M', '1Y', 'ALL']) {
    await expect(button(label)).not.toHaveAttribute('aria-disabled', 'true');
  }

  // 44px buttons 12 apart, 18 under the chart; the chosen one's fill on the middle 40.
  const boxes = await Promise.all(['1M', '3M', '1Y', '5Y', 'ALL'].map((label) => relativeBox(chart, button(label))));
  boxes.forEach((entry, index) => {
    expect(entry.y).toBe(268 + 18);
    expect(entry.height).toBe(44);
    const previous = boxes[index - 1];
    if (previous) expect(entry.x - (previous.x + previous.width)).toBeCloseTo(12, 1);
  });
  expect(boxes[0]?.x).toBe(0);
  const fill = button('1M').locator(':scope > div');
  await expect(fill).toHaveCSS('background-color', FILL);
  expect((await relativeBox(button('1M'), fill)).height).toBe(40);
  expect((await relativeBox(button('1M'), fill)).y).toBe(2);

  await button('3M').click();
  const { points } = selectFundRangeWindow(SPY_AUM, '3M');
  const name = describeFundSeriesChart({ kind: 'aum', title: AUM_TITLE, range: '3M', points });
  expect(name).toContain('last 3 months');
  await expect(section.getByRole('img', { name, exact: true })).toBeVisible();
  await expect(button('3M')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('1M')).toHaveAttribute('aria-pressed', 'false');
});

test('SPY Fund Flows: every range is live and the bars stand on zero in two paths', async ({ page }) => {
  await openProfile(page, 'SPY');
  const section = page.getByTestId('fund-flows');
  const chart = await openChart(section, FLOWS_NAME, '12\u202FB');
  expect((await chart.boundingBox())?.height).toBe(268);
  for (const label of ['1M', '3M', '6M', 'YTD', '1Y']) {
    await expect(section.getByRole('button', { name: label, exact: true })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  }
  await expect(section.getByRole('button', { name: '1M', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(chart.getByTestId('fund-series-badge')).toHaveCount(0);

  // Every label is drawn (Flows has no badge), the widest plus 10 a side is the axis column.
  const labels = await readLabels(chart);
  const tickTexts = ['12\u202FB', '8\u202FB', '4\u202FB', '0', '−4\u202FB', '−8\u202FB'];
  const tickLabels = tickTexts.map((text) => labels.find((label) => label.text === text));
  tickLabels.forEach((label, index) => {
    expect(label, tickTexts[index]).toBeDefined();
    expect((label?.box.y ?? 0) + 8.5).toBeCloseTo([29.43, 66.33, 103.23, 140.13, 177.03, 213.93][index] ?? 0, 1);
  });
  const labelLeft = tickLabels[0]?.glyphs.x ?? 0;
  const widest = Math.max(...tickLabels.map((label) => label?.glyphs.width ?? 0));
  const plotWidth = labelLeft - AXIS_PADDING;
  expect(Math.abs(plotWidth - (CONTENT_WIDTH - widest - 2 * AXIS_PADDING))).toBeLessThanOrEqual(0.5);

  // 23 bars as two paths: the inflows in the up colour, the outflows in the down colour, each bar
  // from the zero row (140.13).
  const paths = chart.locator('svg path');
  await expect(paths).toHaveCount(2);
  await expect(paths.first()).toHaveAttribute('fill', '#089981');
  await expect(paths.last()).toHaveAttribute('fill', '#f23645');
  const commands = (await paths.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('d') ?? ''))).join('');
  expect(commands.match(/M/g)).toHaveLength(23);
  const { points } = selectFundRangeWindow(SPY_FLOWS, '1M');
  expect(points).toHaveLength(23);
  const firstDown = (await paths.last().getAttribute('d')) ?? '';
  expect(firstDown.startsWith('M0 140.13h')).toBe(true);
});

test('a tap shows the crosshair and the tip; the same session again drops it; Flows takes it', async ({
  page,
}) => {
  await openProfile(page, 'SPY');
  const aumSection = page.getByTestId('fund-aum');
  const aum = await openChart(aumSection, SPY_AUM_NAME, '810\u202FB');
  const plotWidth = (await relativeBox(aum, aum.getByTestId('fund-series-badge'))).x;
  const { points } = selectFundRangeWindow(SPY_AUM, '1M');
  const slot = plotWidth / points.length;
  const tip = page.getByTestId('fund-series-tip');
  const layer = aum.getByTestId('chart-press-layer');

  const tapX = 150;
  const tapY = 100;
  await layer.tap({ position: { x: tapX, y: tapY } });
  const index = findFundPointIndex(tapX, slot, points.length);
  const point = points[index];
  if (!point) throw new Error('no point');
  await expect(tip).toBeVisible();
  await expect(tip.getByText(formatFundSeriesValue(point.value), { exact: true })).toBeVisible();
  await expect(tip.getByText(formatFundSeriesDate(point.day), { exact: true })).toBeVisible();
  // TradingView's phone pages print the date in a flat #b8b8b8.
  await expect(tip.getByText(formatFundSeriesDate(point.day), { exact: true })).toHaveCSS(
    'color',
    'rgb(184, 184, 184)',
  );
  // 12 right of the tap, centred on it.
  const tipBox = await relativeBox(aum, tip);
  expect(tipBox.x).toBeCloseTo(tapX + 12, 0);
  expect(tipBox.y + tipBox.height / 2).toBeCloseTo(tapY, 0);
  await expect(tip).toHaveCSS('background-color', 'rgb(43, 43, 43)');
  // The 1px crosshair at the session's slot centre and the ringed dot on its value.
  const crosshair = aum.locator('svg rect[width="1"]');
  await expect(crosshair).toHaveCount(1);
  expect(Number(await crosshair.getAttribute('x'))).toBeCloseTo(slot * (index + 0.5) - 0.5, 0);
  await expect(aum.locator('svg circle')).toHaveAttribute('r', '4.5');

  // A tap on the tip passes through it to the session under it.
  const tipCentreX = tipBox.x + tipBox.width / 2;
  const throughPoint = points[findFundPointIndex(tipCentreX, slot, points.length)];
  if (!throughPoint) throw new Error('no point under the tip');
  const tipScreenBox = await tip.boundingBox();
  if (!tipScreenBox) throw new Error('no tip box');
  await page.touchscreen.tap(tipScreenBox.x + tipScreenBox.width / 2, tipScreenBox.y + tipScreenBox.height / 2);
  await expect(tip.getByText(formatFundSeriesDate(throughPoint.day), { exact: true })).toBeVisible();
  expect(formatFundSeriesDate(throughPoint.day)).not.toBe(formatFundSeriesDate(point.day));

  // Near the right edge the tip flips to the tap's left.
  await layer.tap({ position: { x: plotWidth - 4, y: tapY } });
  await expect(tip).toBeVisible();
  const flipped = await relativeBox(aum, tip);
  expect(flipped.x + flipped.width).toBeCloseTo(plotWidth - 4 - 12, 0);

  await layer.tap({ position: { x: plotWidth - 4, y: tapY } });
  await expect(tip).toHaveCount(0);
  await expect(crosshair).toHaveCount(0);

  await layer.tap({ position: { x: tapX, y: tapY } });
  await expect(tip).toHaveCount(1);
  const flowsSection = page.getByTestId('fund-flows');
  const flows = await openChart(flowsSection, FLOWS_NAME, '12\u202FB');
  await flows.getByTestId('chart-press-layer').tap({ position: { x: tapX, y: tapY } });
  await expect(tip).toHaveCount(1);
  await expect(flows.getByTestId('fund-series-tip')).toBeVisible();
  await expect(aum.getByTestId('fund-series-tip')).toHaveCount(0);
  await expect(flows.locator('svg circle')).toHaveCount(0);
});

test('VXX: AUM falls in the down colour, its badge covers "500 M", and both sections show', async ({
  page,
}) => {
  await openProfile(page, 'VXX');
  const section = page.getByTestId('fund-aum');
  const chart = await openChart(section, VXX_AUM_NAME, '510\u202FM');
  const badge = chart.getByTestId('fund-series-badge');
  await expect(badge).toHaveText('502.95\u202FM');
  await expect(badge).toHaveCSS('background-color', DOWN);
  expect((await relativeBox(chart, badge)).y).toBeCloseTo(211.79, 1);
  await expect(chart.getByText('500\u202FM', { exact: true })).toHaveCount(0);
  await expect(chart.locator('svg path').last()).toHaveAttribute('stroke', '#f23645');
  await expect(section.getByRole('button', { name: '5Y', exact: true })).toHaveAttribute('aria-disabled', 'true');

  const flows = await openChart(page.getByTestId('fund-flows'), FLOWS_NAME, '60\u202FM');
  await expect(flows.locator('svg path[fill="#f23645"]')).toHaveCount(1);
  await expect(flows.locator('svg path[fill="#089981"]')).toHaveCount(1);
  await expect(page.getByTestId('fund-dividends')).toHaveCount(0);
});

test('BND: a series it does not have is the website’s line in both sections, with no ranges', async ({
  page,
}) => {
  await openProfile(page, 'BND');
  for (const id of ['fund-aum', 'fund-flows']) {
    const section = page.getByTestId(id);
    await section.scrollIntoViewIfNeeded();
    await expect(section).toContainText(UNAVAILABLE);
    await expect(section.getByRole('img')).toHaveCount(0);
    await expect(section.getByRole('button')).toHaveCount(0);
  }
  await expect(page.getByTestId('fund-aum')).toContainText(AUM_TITLE);
  await expect(page.getByTestId('fund-flows')).toContainText('Fund Flows');
});

test('a series still loading keeps each title over the spinner, with every range live', async ({ page }) => {
  const pending = { ...spyReady, sections: { ...spyReady.sections, fundSeries: 'pending' } };
  await openProfile(page, 'SPY', () => ({ status: 200, json: pending }));
  const section = page.getByTestId('fund-aum');
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole('progressbar', { name: `Loading ${AUM_TITLE}` })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Loading Fund Flows' })).toBeAttached();
  await expect(section.getByRole('img')).toHaveCount(0);
  for (const label of ['1M', '3M', '1Y', '5Y', 'ALL']) {
    await expect(section.getByRole('button', { name: label, exact: true })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  }
  await section.getByRole('button', { name: '5Y', exact: true }).click();
  await expect(section.getByRole('button', { name: '5Y', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('a range switch drops the selection; going back draws none', async ({ page }) => {
  await openProfile(page, 'SPY');
  const section = page.getByTestId('fund-aum');
  const chart = await openChart(section, SPY_AUM_NAME, '810 B');
  const button = (label: string): Locator => section.getByRole('button', { name: label, exact: true });
  const tip = page.getByTestId('fund-series-tip');

  await chart.getByTestId('chart-press-layer').tap({ position: { x: 150, y: 100 } });
  await expect(tip).toBeVisible();
  await button('3M').click();
  await expect(tip).toHaveCount(0);
  await button('1M').click();
  await expect(button('1M')).toHaveAttribute('aria-pressed', 'true');
  await expect(tip).toHaveCount(0);
  await expect(section.locator('svg rect[width="1"]')).toHaveCount(0);
});
