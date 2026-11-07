import { expect, test, type Locator, type Page } from '@playwright/test';

import type { FinancialsReady } from '../../procharts/types/financials.ts';
import aaoiReady from '../../procharts/tests/fixtures/financials/aaoi-ready.json';
import {
  buildStatementTableModel,
  describePeriodRange,
  layoutBarSlots,
  listStatementChartColumns,
  resolveBarSlotOptions,
  resolvePageWindow,
} from '../features/financials/lib/financials-view-models.ts';
import { installMocks, openSymbol } from './financials-route';

// The Statements pill's paged chart (design/gallery/components/native-financials.html
// `?view=statements`, `statements-quarterly`; `?states=1` "Chart selection (a tap)"). Hard targets
// are the gallery's numbers; the axis column is measured in the system font, so the plot's right
// edge, the pitch and the bars are asserted as relations from the measured column (D1).

const ANNUAL = 'Income statement, annual, 2019 to 2025';
const QUARTERLY = 'Income statement, quarterly, Q4 2024 to Q2 2026';
const CONTENT_WIDTH = 370;
const AXIS_GAP = 16;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const openStatements = async (page: Page): Promise<Locator> => {
  await installMocks(page);
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-statements').click();
  const chart = page.getByRole('img', { name: ANNUAL, exact: true });
  await expect(chart).toBeVisible();
  // Laid out once the axis column is measured: the rules are drawn.
  await expect(chart.locator('svg rect[height="1"]')).toHaveCount(5);
  return chart;
};

/** A box relative to the chart's top-left. */
const relativeBox = async (chart: Locator, target: Locator): Promise<Box> => {
  const [origin, box] = await Promise.all([chart.boundingBox(), target.boundingBox()]);
  if (!origin || !box) throw new Error('no box');
  return { x: box.x - origin.x, y: box.y - origin.y, width: box.width, height: box.height };
};

/**
 * Every text drawn in the chart: its `Text` box (the 17px line box a label centres in, a font's
 * metrics aside) and its glyph run, relative to the chart.
 */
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

/** The pitch of the chart's seven slots: the plot (the rules' width) over seven. */
const readPitch = async (chart: Locator): Promise<number> =>
  ((await readRules(chart))[0]?.width ?? 0) / 7;

const AAOI = aaoiReady as unknown as FinancialsReady;

test('Statements draws its paged chart above the pills on the gallery rows', async ({ page }) => {
  const chart = await openStatements(page);
  const box = await chart.boundingBox();
  expect(box?.width).toBe(CONTENT_WIDTH);
  expect(box?.height).toBe(162);

  // The five 1px rules on the pixel rows of the gallery's crisp lines at 7.5, 40, 72.5, 105, 137.5.
  const rules = await readRules(chart);
  expect(rules.map((rule) => rule.y)).toEqual([7, 40, 72, 105, 137]);

  // The y labels on TradingView's label rows (the value rows + 0.5), right-aligned to the edge.
  const labels = await readLabels(chart);
  const ticks = ['600.00\u202FM', '400.00\u202FM', '200.00\u202FM', '0.00', '−200.00\u202FM'];
  ticks.forEach((text, index) => {
    const { box, glyphs } = findLabel(labels, text);
    expect(box.height).toBe(17);
    expect(box.y + box.height / 2).toBe([8.5, 40.75, 73, 105.25, 137.5][index]);
    expect(glyphs.x + glyphs.width).toBeCloseTo(CONTENT_WIDTH, 0);
  });

  // Soft: the plot ends 16 before the widest label; seven columns; the bars in the 16 gap.
  const axisWidth = Math.max(...ticks.map((text) => findLabel(labels, text).glyphs.width));
  const plotRight = rules[0]?.width ?? 0;
  expect(Math.abs(plotRight - (CONTENT_WIDTH - AXIS_GAP - axisWidth))).toBeLessThanOrEqual(0.5);
  const pitch = plotRight / 7;
  const [firstSlot] = layoutBarSlots(pitch, 5, resolveBarSlotOptions(16));
  const firstBar = (await chart.locator('svg path').first().getAttribute('d')) ?? '';
  expect(Number(firstBar.match(/^M([\d.]+) /)?.[1])).toBeCloseTo(firstSlot?.x ?? -1, 1);

  // Seven period labels on one line, centred on their columns and on the 153.5 row.
  ['2019', '2020', '2021', '2022', '2023', '2024', '2025'].forEach((text, index) => {
    const { box, glyphs } = findLabel(labels, text);
    expect(box.y + box.height / 2).toBe(153.5);
    expect(glyphs.x + glyphs.width / 2).toBeCloseTo((index + 0.5) * pitch, 0);
  });

  // The legend 8 under the labels between the pagers; the statement pills 28 under its text.
  const block = page.getByTestId('statement-chart');
  for (const label of ['Total revenue', 'Gross profit', 'Operating income', 'Pretax income', 'Net income']) {
    await expect(block.getByText(label, { exact: true })).toBeVisible();
  }
  const earlier = page.getByRole('button', { name: 'Earlier periods', exact: true });
  const later = page.getByRole('button', { name: 'Later periods', exact: true });
  expect(await relativeBox(chart, earlier)).toMatchObject({ x: -8, width: 44, height: 44 });
  expect(await relativeBox(chart, later)).toMatchObject({ x: 334, width: 44, height: 44 });
  await expect(earlier).not.toHaveAttribute('aria-disabled', 'true');
  await expect(later).toHaveAttribute('aria-disabled', 'true');
  const lastChip = await relativeBox(chart, block.getByText('Net income', { exact: true }));
  const pill = await relativeBox(chart, page.getByTestId('statement-pill-income'));
  expect(pill.y - (lastChip.y + lastChip.height)).toBeCloseTo(28, 0);
});

test('Quarterly wraps each period label at its space: two lines 17 apart, 179 tall', async ({
  page,
}) => {
  await openStatements(page);
  await page.getByTestId('statement-period').getByRole('radio', { name: 'Quarterly' }).click();
  const chart = page.getByRole('img', { name: QUARTERLY, exact: true });
  await expect(chart).toBeVisible();
  await expect.poll(async () => (await chart.boundingBox())?.height).toBe(179);
  expect((await readRules(chart)).map((rule) => rule.y)).toEqual([7, 40, 72, 105, 137]);
  // Each column's label in two lines, "Q4" over "'24", centred on the column, 17 apart.
  const pitch = await readPitch(chart);
  const lines = (await readLabels(chart))
    .filter((label) => label.box.y >= 145)
    .map((label) => ({ ...label, column: Math.floor((label.glyphs.x + label.glyphs.width / 2) / pitch) }))
    .sort((a, b) => a.column - b.column || a.box.y - b.box.y);
  expect(lines.map((line) => line.text)).toEqual([
    'Q4', "'24", 'Q1', "'25", 'Q2', "'25", 'Q3', "'25", 'Q4', "'25", 'Q1', "'26", 'Q2', "'26",
  ]);
  lines.forEach((line, index) => {
    expect(line.column).toBe(Math.floor(index / 2));
    expect(line.box.y + line.box.height / 2).toBe(index % 2 === 0 ? 153.5 : 170.5);
    expect(line.glyphs.x + line.glyphs.width / 2).toBeCloseTo((line.column + 0.5) * pitch, 0);
  });
});

test('the pagers page seven periods; Later is disabled on the newest page', async ({ page }) => {
  await openStatements(page);
  const columns = listStatementChartColumns(
    buildStatementTableModel({
      response: AAOI,
      statement: 'income',
      period: 'annual',
      isDepositaryReceipt: false,
      template: 'industrial',
    }),
  );
  const window = resolvePageWindow(columns.length, 1);
  const range = describePeriodRange(columns.slice(window.start, window.end));
  const earlierName = `Income statement, annual, ${range ?? ''}`;
  const earlier = page.getByRole('button', { name: 'Earlier periods', exact: true });
  const later = page.getByRole('button', { name: 'Later periods', exact: true });

  await earlier.click();
  await expect(page.getByRole('img', { name: earlierName, exact: true })).toBeVisible();
  await expect(later).not.toHaveAttribute('aria-disabled', 'true');
  await later.click();
  await expect(page.getByRole('img', { name: ANNUAL, exact: true })).toBeVisible();
  await expect(later).toHaveAttribute('aria-disabled', 'true');
  // A period switch opens the newest page again.
  await earlier.click();
  await page.getByTestId('statement-period').getByRole('radio', { name: 'Quarterly' }).click();
  await expect(page.getByRole('img', { name: QUARTERLY, exact: true })).toBeVisible();
});

test('a tap selects a column: the band and the tooltip above the chart; a second tap drops it', async ({
  page,
}) => {
  const chart = await openStatements(page);
  const pitch = await readPitch(chart);
  const layer = chart.getByTestId('chart-press-layer');
  const tooltip = chart.getByTestId('chart-tooltip');

  await layer.tap({ position: { x: 6.5 * pitch, y: 80 } });
  await expect(tooltip).toBeVisible();
  for (const text of ['Total revenue', 'Net income', '455.71 M', '−38.23 M']) {
    await expect(tooltip.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(tooltip.getByText('USD', { exact: true })).toHaveCount(5);

  // The band over the five value rows; the box ends on the chart's top, clamped inside it, its
  // 12 × 4 notch on the column and 6 or more inside the box.
  const band = chart.locator('svg rect[fill="#f8f8f8"]');
  await expect(band).toHaveAttribute('y', '8');
  await expect(band).toHaveAttribute('height', '130');
  expect(Number(await band.getAttribute('x'))).toBeCloseTo(6 * pitch, 1);
  await expect
    .poll(async () => {
      const tip = await relativeBox(chart, tooltip);
      return Math.round(tip.y + tip.height);
    })
    .toBe(0);
  const tip = await relativeBox(chart, tooltip);
  expect(tip.height).toBe(102);
  expect(tip.x + tip.width).toBeLessThanOrEqual(CONTENT_WIDTH + 0.5);
  const notch = await relativeBox(chart, tooltip.locator('svg').last());
  expect(notch).toMatchObject({ width: 12, height: 4 });
  expect(notch.y).toBeCloseTo(0, 0);
  expect(notch.x + 6).toBeCloseTo(6.5 * pitch, 0);
  expect(notch.x - tip.x).toBeGreaterThanOrEqual(5.5);

  // Another column moves the one selection; the same column again drops it.
  await layer.tap({ position: { x: 1.5 * pitch, y: 120 } });
  await expect(tooltip).toHaveCount(1);
  await expect.poll(async () => Number(await band.getAttribute('x'))).toBeCloseTo(pitch, 1);
  await layer.click({ position: { x: 1.5 * pitch, y: 40 } });
  await expect(tooltip).toHaveCount(0);
  await expect(band).toHaveCount(0);

  // A click selects as a tap does; the y label column takes no tap.
  await layer.click({ position: { x: 6.5 * pitch, y: 40 } });
  await expect(tooltip).toBeVisible();
  await chart.click({ position: { x: CONTENT_WIDTH - 4, y: 40 } });
  await expect(tooltip).toBeVisible();
});

test('paging, a statement switch and a pill change drop the selection', async ({ page }) => {
  const chart = await openStatements(page);
  const pitch = await readPitch(chart);
  const select = (target: Locator): Promise<void> =>
    target.getByTestId('chart-press-layer').tap({ position: { x: 6.5 * pitch, y: 80 } });
  const tooltip = page.getByTestId('chart-tooltip');

  await select(chart);
  await expect(tooltip).toBeVisible();
  await page.getByRole('button', { name: 'Earlier periods', exact: true }).click();
  await expect(tooltip).toHaveCount(0);
  await page.getByRole('button', { name: 'Later periods', exact: true }).click();

  await select(chart);
  await expect(tooltip).toBeVisible();
  await page.getByTestId('statement-pill-balance').click();
  const balance = page.getByRole('img', { name: 'Balance sheet, annual, 2019 to 2025', exact: true });
  await expect(balance).toBeVisible();
  await expect(tooltip).toHaveCount(0);

  await expect(balance.locator('svg rect[height="1"]')).toHaveCount(5);
  await select(balance);
  await expect(tooltip).toBeVisible();
  await page.getByTestId('financials-pill-statistics').click();
  await page.getByTestId('financials-pill-statements').click();
  await expect(page.getByRole('img', { name: ANNUAL, exact: true })).toBeVisible();
  await expect(tooltip).toHaveCount(0);
});

test('a chart near the scroller top keeps its tooltip inside the page, without its notch', async ({
  page,
}) => {
  const chart = await openStatements(page);
  const pitch = await readPitch(chart);
  const scroller = page.getByTestId('symbol-page-scroll');
  // Scroll the page until the chart's top is 40 under the scroller's top: the 102 box would rise
  // 62 above the page's edge.
  const [scrollerBox, chartBox] = await Promise.all([scroller.boundingBox(), chart.boundingBox()]);
  if (!scrollerBox || !chartBox) throw new Error('no box');
  await scroller.evaluate((element, distance) => element.scrollBy(0, distance), chartBox.y - scrollerBox.y - 40);
  await expect
    .poll(async () => Math.round(((await chart.boundingBox())?.y ?? 0) - scrollerBox.y))
    .toBe(40);

  await chart.getByTestId('chart-press-layer').tap({ position: { x: 6.5 * pitch, y: 80 } });
  const tooltip = chart.getByTestId('chart-tooltip');
  await expect(tooltip).toBeVisible();
  await expect
    .poll(async () => Math.round(((await tooltip.boundingBox())?.y ?? -1) - scrollerBox.y))
    .toBe(0);
  await expect(tooltip.locator('svg')).toHaveCount(0);
});
