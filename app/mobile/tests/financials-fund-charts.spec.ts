import { expect, test, type Locator, type Page } from '@playwright/test';

import type { TradingViewFundExposure } from '../../../packages/scanner-core/src/financials/document.ts';
import bndReady from '../../procharts/tests/fixtures/financials/bnd-ready.json';
import spyReady from '../../procharts/tests/fixtures/financials/spy-ready.json';
import { FIN_COLORS, mixColors, VIZ_COLORS } from '../features/financials/lib/financials-colors.ts';
import {
  buildFundExposure,
  describeFundExposure,
  FUND_SUNBURST,
  layoutBarSlots,
  resolveBarSlotOptions,
  resolveColumnGap,
} from '../features/financials/lib/financials-view-models.ts';
import { installMocks, openSymbol } from './financials-route';

// The fund Profile's charts (design/gallery/components/native-financials.html `?view=profile`,
// `?view=profile-vxx`): the exposure sunburst over its lists and the amount per distribution chart
// over the payout history. Hard targets are the gallery's numbers; the dividends chart's axis column
// is measured in the system font, so its plot, pitch and bars are asserted as relations (D1).

const CONTENT_WIDTH = 370;
const AXIS_GAP = 16;
const DIVIDENDS_NAME = 'Dividend amount per distribution, Mar 21, 2025 to Sep 18, 2026';
const BAND = 'rgb(248, 248, 248)';

/** The drawing is the 320-unit box at 200 (× 0.625): screen points × 1.6 are box units. */
const BOX_UNITS_PER_POINT = 1.6;
const RING_CENTRE = 100;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const readExposure = (fixture: unknown): ReturnType<typeof buildFundExposure> =>
  buildFundExposure((fixture as { fund: { exposure: TradingViewFundExposure } }).fund.exposure);

const SPY_EXPOSURE = readExposure(spyReady);
const BND_EXPOSURE = readExposure(bndReady);

async function openProfile(page: Page, symbol: string): Promise<void> {
  await installMocks(page);
  await openSymbol(page, symbol);
  await page.getByTestId('symbol-tab-profile').click();
  await expect(page.getByTestId('fund-profile')).toBeVisible();
}

/** A box relative to `origin`'s top-left. */
const relativeBox = async (origin: Locator, target: Locator): Promise<Box> => {
  const [from, box] = await Promise.all([origin.boundingBox(), target.boundingBox()]);
  if (!from || !box) throw new Error('no box');
  return { x: box.x - from.x, y: box.y - from.y, width: box.width, height: box.height };
};

/** The point on the member ring's midline at the middle of a member's arc, from the drawing's top-left. */
const readMemberPoint = (memberName: string): { x: number; y: number } => {
  const arc = SPY_EXPOSURE?.arcs.find((entry) => entry.id === `stocks:Stock:${memberName}`);
  if (!arc) throw new Error(`no arc for ${memberName}`);
  const angle = ((arc.start + arc.length / 2) / 100) * 2 * Math.PI;
  const radius = FUND_SUNBURST.outer.radius / BOX_UNITS_PER_POINT;
  return {
    x: RING_CENTRE + Math.sin(angle) * radius,
    y: RING_CENTRE - Math.cos(angle) * radius,
  };
};

/** Every text drawn over the dividends chart: its `Text` box and glyph run, relative to the chart. */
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

const readRules = (chart: Locator): Promise<{ y: number; width: number }[]> =>
  chart.locator('svg rect[height="1"]').evaluateAll((rects) =>
    rects.map((rect) => ({
      y: Number(rect.getAttribute('y')),
      width: Number(rect.getAttribute('width')),
    })),
  );

const openDividendsChart = async (page: Page): Promise<Locator> => {
  const chart = page.getByRole('img', { name: DIVIDENDS_NAME, exact: true });
  await chart.scrollIntoViewIfNeeded();
  // Laid out once the axis column is measured: the rules are drawn.
  await expect(chart.locator('svg rect[height="1"]')).toHaveCount(5);
  return chart;
};

/** The pitch of the chart's seven columns: the plot (the rules' width) over seven. */
const readPitch = async (chart: Locator): Promise<number> =>
  ((await readRules(chart))[0]?.width ?? 0) / 7;

test('SPY draws the sunburst over its lists: 200 × 215, centred, the list 32 under the ring', async ({
  page,
}) => {
  await openProfile(page, 'SPY');
  if (!SPY_EXPOSURE) throw new Error('SPY has an exposure');
  const sunburst = page.getByRole('img', { name: describeFundExposure(SPY_EXPOSURE), exact: true });
  await sunburst.scrollIntoViewIfNeeded();
  await expect(sunburst).toHaveAccessibleName(
    'Exposure type: stocks 99.72%, bonds, cash & other 0.28%',
  );
  const box = await sunburst.boundingBox();
  expect(box).toMatchObject({ x: 101, width: 200, height: 215 });

  // The first list 32 under the ring's 200th pixel line: the drawing's empty foot is taken back.
  const exposure = page.getByTestId('fund-exposure');
  const list = await relativeBox(sunburst, exposure.getByRole('list', { name: 'Stocks', exact: true }));
  expect(list.y).toBe(200 + 32);

  // The 20 + 2 member arcs, the two group arcs in their tints, the group's name along its arc.
  const stocks = VIZ_COLORS['--viz-series-3'] ?? '';
  const other = VIZ_COLORS['--viz-series-4'] ?? '';
  await expect(sunburst.locator(`svg path[stroke="${stocks}"]`)).toHaveCount(20);
  await expect(sunburst.locator(`svg path[stroke="${other}"]`)).toHaveCount(2);
  await expect(
    sunburst.locator(`svg path[stroke="${mixColors(stocks, FIN_COLORS.bg, 0.32)}"]`),
  ).toHaveCount(1);
  await expect(
    sunburst.locator(`svg path[stroke="${mixColors(other, FIN_COLORS.bg, 0.32)}"]`),
  ).toHaveCount(1);
  await expect(sunburst.locator('svg textPath')).toHaveText(['Stocks']);
  await expect(sunburst.locator('svg text')).toHaveText([
    'Stocks',
    'Exposure type',
    'Electronic',
    'Technology',
    'Technology',
    'Services',
    'Finance',
  ]);

  // The member names reach past the drawing's right edge and are drawn whole: the canvas takes
  // the content width, the ring centred in it.
  const canvas = await relativeBox(sunburst, sunburst.locator('svg').first());
  expect(canvas).toMatchObject({ x: -85, y: 0, width: CONTENT_WIDTH, height: 215 });
  const technology = await relativeBox(sunburst, sunburst.locator('svg text').nth(4));
  expect(technology.x + technology.width).toBeGreaterThan(200);
  expect(technology.x + technology.width).toBeLessThan(CONTENT_WIDTH - 85);
});

test('a tap on a member arc darkens it and names it, its group and its weight; a second tap drops it', async ({
  page,
}) => {
  await openProfile(page, 'SPY');
  if (!SPY_EXPOSURE) throw new Error('SPY has an exposure');
  const sunburst = page.getByRole('img', { name: describeFundExposure(SPY_EXPOSURE), exact: true });
  await sunburst.scrollIntoViewIfNeeded();
  const layer = sunburst.getByTestId('chart-press-layer');
  const tooltip = page.getByTestId('fund-sunburst').getByTestId('chart-tooltip');
  const stocks = VIZ_COLORS['--viz-series-3'] ?? '';
  const darkened = sunburst.locator(`svg path[stroke="${mixColors(stocks, FIN_COLORS.ink, 0.8)}"]`);

  const point = readMemberPoint('Electronic Technology');
  await layer.tap({ position: point });
  await expect(tooltip).toBeVisible();
  await expect(tooltip.getByText('Electronic Technology', { exact: true })).toBeVisible();
  await expect(tooltip.getByText('29.08%', { exact: true })).toBeVisible();
  await expect(darkened).toHaveCount(1);

  // The notch on the tap, the box 4 above it.
  await expect
    .poll(async () => {
      const notch = await relativeBox(sunburst, tooltip.locator('svg').last());
      return Math.round(notch.y + notch.height - point.y);
    })
    .toBe(0);
  const notch = await relativeBox(sunburst, tooltip.locator('svg').last());
  expect(notch).toMatchObject({ width: 12, height: 4 });
  expect(notch.x + 6).toBeCloseTo(point.x, 0);
  const tip = await relativeBox(sunburst, tooltip);
  expect(tip.y + tip.height).toBeCloseTo(point.y - 4, 0);

  // Another member moves the selection; the same member again drops it.
  const finance = readMemberPoint('Finance');
  await layer.tap({ position: finance });
  await expect(tooltip.getByText('Finance', { exact: true })).toBeVisible();
  await expect(tooltip.getByText('12.77%', { exact: true })).toBeVisible();
  await expect(darkened).toHaveCount(1);
  await layer.tap({ position: finance });
  await expect(tooltip).toHaveCount(0);
  await expect(darkened).toHaveCount(0);

  // The centre and the group ring select nothing.
  await layer.tap({ position: { x: RING_CENTRE, y: RING_CENTRE } });
  await expect(tooltip).toHaveCount(0);
  await layer.tap({ position: { x: RING_CENTRE, y: RING_CENTRE - 115 / BOX_UNITS_PER_POINT } });
  await expect(tooltip).toHaveCount(0);
});

test('the dividends chart draws the newest seven distributions on the gallery rows', async ({
  page,
}) => {
  await openProfile(page, 'SPY');
  const chart = await openDividendsChart(page);
  const box = await chart.boundingBox();
  expect(box?.width).toBe(CONTENT_WIDTH);
  expect(box?.height).toBe(179);

  // The five 1px rules on a large chart's rows, 7.5, 40, 72.5, 105, 137.5: TradingView's SPY
  // dividends chart paints 7 / 40 / 72 / 105 / 137 (in-chart at 801, 2026-11-07).
  const rules = await readRules(chart);
  expect(rules.map((rule) => rule.y)).toEqual([7, 40, 72, 105, 137]);

  // The y labels on TradingView's label rows (the value rows + 0.5), right-aligned to the edge.
  const labels = await readLabels(chart);
  const findLabel = (text: string): ChartLabel => {
    const label = labels.find((candidate) => candidate.text === text);
    if (!label) throw new Error(`no label ${text}`);
    return label;
  };
  const ticks = ['2.00', '1.50', '1.00', '0.50', '0.00'];
  ticks.forEach((text, index) => {
    const { box: labelBox, glyphs } = findLabel(text);
    expect(labelBox.height).toBe(17);
    expect(labelBox.y + labelBox.height / 2).toBe([8.5, 40.75, 73, 105.25, 137.5][index]);
    expect(glyphs.x + glyphs.width).toBeCloseTo(CONTENT_WIDTH, 0);
  });

  // Soft: the plot ends 16 before the widest label; seven columns; one bar in the fund's gap.
  const axisWidth = Math.max(...ticks.map((text) => findLabel(text).glyphs.width));
  const plotRight = rules[0]?.width ?? 0;
  expect(Math.abs(plotRight - (CONTENT_WIDTH - AXIS_GAP - axisWidth))).toBeLessThanOrEqual(0.5);
  const pitch = plotRight / 7;
  const columnGap = resolveColumnGap({
    rule: 'fund',
    isPhoneWindow: true,
    windowWidth: 402,
    areaWidth: 402,
  });
  const [slot] = layoutBarSlots(pitch, 1, resolveBarSlotOptions(columnGap));
  if (!slot) throw new Error('no slot');
  const bars = await chart.locator('svg path').evaluateAll((paths) =>
    paths.map((path) => path.getAttribute('d') ?? ''),
  );
  expect(bars).toHaveLength(7);
  // Hard: the bar tops and the zero row on TradingView's 129px pane (8 … 137), the scale reading
  // no width: SPY's first bar tops out at 27.64, TradingView's 27.641 (in-chart at 801,
  // 2026-11-07).
  expect(bars.map((d) => Number(d.match(/Q[\d.]+ ([\d.]+)/)?.[1]))).toEqual([
    27.64, 23.41, 18.89, 8.43, 21.09, 14.22, 15.17,
  ]);
  bars.forEach((d, index) => {
    expect(Number(d.match(/^M([\d.]+) 137V/)?.[1])).toBeCloseTo(index * pitch + slot.x, 1);
  });

  // Each month over its year, centred on its column, the lines 17 apart from 153.5.
  const lines = labels
    .filter((label) => label.box.y >= 140)
    .sort((left, right) => left.glyphs.x - right.glyphs.x || left.box.y - right.box.y);
  const columns = ['Mar', 'Jun', 'Sep', 'Dec', 'Mar', 'Jun', 'Sep'];
  const years = ["'25", "'25", "'25", "'25", "'26", "'26", "'26"];
  columns.forEach((month, index) => {
    const centreX = (index + 0.5) * pitch;
    const inColumn = lines.filter(
      (label) => Math.abs(label.glyphs.x + label.glyphs.width / 2 - centreX) < pitch / 2,
    );
    expect(inColumn.map((label) => label.text)).toEqual([month, years[index]]);
    expect(inColumn.map((label) => label.box.y + label.box.height / 2)).toEqual([153.5, 170.5]);
    inColumn.forEach((label) =>
      expect(label.glyphs.x + label.glyphs.width / 2).toBeCloseTo(centreX, 0),
    );
  });

  // The legend 8 under the chart; the payout history's title 23 under the legend.
  const dividends = page.getByTestId('fund-dividends');
  const legend = await relativeBox(chart, dividends.getByText('Dividend amount', { exact: true }));
  expect(legend.y - 179).toBe(8);
  const title = await relativeBox(
    chart,
    page.getByTestId('fund-payout-history').getByRole('heading', { name: 'Dividend payout history' }),
  );
  expect(title.y - (legend.y + legend.height)).toBe(23);
});

test('a tap on a distribution shows its ex-date and amount over the band; a second tap drops it', async ({
  page,
}) => {
  await openProfile(page, 'SPY');
  const chart = await openDividendsChart(page);
  const pitch = await readPitch(chart);
  const layer = chart.getByTestId('chart-press-layer');
  const tooltip = chart.getByTestId('chart-tooltip');

  await layer.tap({ position: { x: 6.5 * pitch, y: 80 } });
  await expect(tooltip).toBeVisible();
  await expect(tooltip.getByText('Ex-date Sep 18, 2026', { exact: true })).toBeVisible();
  await expect(tooltip.getByText('Dividend amount', { exact: true })).toBeVisible();
  await expect(tooltip.getByText('1.889', { exact: true })).toBeVisible();

  // The band from the chart's top to the bottom rule, as the web draws it.
  const band = chart.locator('svg rect[fill="#f8f8f8"]');
  await expect(band).toHaveAttribute('y', '0');
  await expect(band).toHaveAttribute('height', '138');
  expect(Number(await band.getAttribute('x'))).toBeCloseTo(6 * pitch, 1);
  await expect(band).toHaveCSS('fill', BAND);

  // The notch 4 above the band under the top rule (4), clamped inside the chart, on its column.
  await expect
    .poll(async () => {
      const tip = await relativeBox(chart, tooltip);
      return Math.round(tip.y + tip.height);
    })
    .toBe(0);
  const tip = await relativeBox(chart, tooltip);
  expect(tip.x + tip.width).toBeLessThanOrEqual(CONTENT_WIDTH + 0.5);
  const notch = await relativeBox(chart, tooltip.locator('svg').last());
  expect(notch).toMatchObject({ width: 12, height: 4 });
  expect(notch.x + 6).toBeCloseTo(6.5 * pitch, 0);

  // The same column again drops it; the y label column takes no tap.
  await layer.tap({ position: { x: 6.5 * pitch, y: 40 } });
  await expect(tooltip).toHaveCount(0);
  await expect(band).toHaveCount(0);
  await chart.click({ position: { x: CONTENT_WIDTH - 4, y: 40 } });
  await expect(tooltip).toHaveCount(0);
});

test('one selection across the two charts: a tap on the dividends chart drops the arc', async ({
  page,
}) => {
  await openProfile(page, 'SPY');
  if (!SPY_EXPOSURE) throw new Error('SPY has an exposure');
  const sunburst = page.getByRole('img', { name: describeFundExposure(SPY_EXPOSURE), exact: true });
  await sunburst.scrollIntoViewIfNeeded();
  await sunburst.getByTestId('chart-press-layer').tap({ position: readMemberPoint('Finance') });
  const arcTooltip = page.getByTestId('fund-sunburst').getByTestId('chart-tooltip');
  await expect(arcTooltip).toBeVisible();

  const chart = await openDividendsChart(page);
  await expect(arcTooltip).toHaveCount(1);
  const pitch = await readPitch(chart);
  await chart.getByTestId('chart-press-layer').tap({ position: { x: 0.5 * pitch, y: 80 } });
  await expect(chart.getByTestId('chart-tooltip')).toBeVisible();
  await expect(arcTooltip).toHaveCount(0);
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(1);
});

test('the dividend tooltip prints the amount in the fund’s currency', async ({ page }) => {
  await openProfile(page, 'SPY');
  const chart = await openDividendsChart(page);
  const pitch = await readPitch(chart);
  await chart.getByTestId('chart-press-layer').tap({ position: { x: 0.5 * pitch, y: 80 } });
  const tooltip = chart.getByTestId('chart-tooltip');
  await expect(tooltip.getByText('Ex-date Mar 21, 2025', { exact: true })).toBeVisible();
  await expect(tooltip.getByText('USD', { exact: true })).toBeVisible();
});

test('BND draws one group with its name along the arc', async ({ page }) => {
  await openProfile(page, 'BND');
  if (!BND_EXPOSURE) throw new Error('BND has an exposure');
  expect(BND_EXPOSURE.groups.map((group) => group.label)).toEqual(['Bonds, Cash & Other']);
  const sunburst = page.getByRole('img', { name: describeFundExposure(BND_EXPOSURE), exact: true });
  await sunburst.scrollIntoViewIfNeeded();
  expect(await sunburst.boundingBox()).toMatchObject({ width: 200, height: 215 });

  // One group arc round all but its gap: one path, past half a turn.
  const other = VIZ_COLORS['--viz-series-4'] ?? '';
  const groupArc = sunburst.locator(`svg path[stroke="${mixColors(other, FIN_COLORS.bg, 0.32)}"]`);
  await expect(groupArc).toHaveCount(1);
  await expect(groupArc).toHaveAttribute('d', /^M160 45A115 115 0 1 1 [\d.]+ 45$/);
  await expect(sunburst.locator('svg textPath')).toHaveText(['Bonds, Cash & Other']);
  await expect(
    page.getByTestId('fund-exposure').getByRole('list', { name: 'Bonds, Cash & Other', exact: true }),
  ).toBeVisible();
});

test('VXX, an exchange-traded note, draws neither chart', async ({ page }) => {
  await openProfile(page, 'VXX');
  await expect(page.getByTestId('fund-key-stats')).toContainText('502.95 M');
  await expect(page.getByTestId('fund-sunburst')).toHaveCount(0);
  await expect(page.getByTestId('fund-dividends-chart')).toHaveCount(0);
  await expect(page.getByRole('img', { name: /^Exposure type/ })).toHaveCount(0);
  await expect(page.getByRole('img', { name: /^Dividend amount/ })).toHaveCount(0);
});
