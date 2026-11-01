import { expect, test, type Locator, type Page } from '@playwright/test';

import type {
  SegmentBlockModel,
  SegmentsTabModel,
} from '../../procharts/features/financials/types.ts';
import type { FinancialsReady } from '../../procharts/types/financials.ts';
import aaoiQuoteRevision1 from '../../procharts/tests/fixtures/financials/aaoi-quote-revision-1-ready.json';
import aaoiReady from '../../procharts/tests/fixtures/financials/aaoi-ready.json';
import { FIN_COLORS, resolveFinancialsColor } from '../features/financials/lib/financials-colors.ts';
import {
  buildBoundedValueScale,
  buildSegmentsTabModel,
  describeStackedPeriodRange,
  formatCompactFigure,
  formatScaleTick,
  LARGE_FRAME,
  layoutStackSegments,
  listPositiveStackTotals,
  resolveStackedChartWindow,
} from '../features/financials/lib/financials-view-models.ts';
import { installMocks, openSymbol } from './financials-route';

// The Segments pill (design/gallery/components/native-financials.html `?view=segments`). Hard
// targets are the gallery's numbers: the chart box, the rule rows, the label rows, every stack's
// rows (from the shared lib), the 5 under a card head, the 32 from the legend text to the table.
// The axis column is measured in the system font, so the plot's right edge, the pitch and the bar
// x are asserted as relations to the measured rules (D1). Names and figures come from the shared
// model of the served fixture.

const CONTENT_WIDTH = 370;
const AAOI = aaoiReady as unknown as FinancialsReady;
const AAOI_QUOTE_REVISION_1 = aaoiQuoteRevision1 as unknown as FinancialsReady;
/** TradingView's phone column gap at a 402 window: each bar is the pitch less 16, centred. */
const COLUMN_GAP = 16;
/** TradingView's label rows: the value rows + 0.5, as on every large chart. */
const LABEL_CENTRES = [8.5, 40.75, 73, 105.25, 137.5];

type ReadyBlock = Extract<SegmentBlockModel, { status: 'ready' }>;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The model the page draws: the document is settled, so nothing polls. */
const readModel = (response: FinancialsReady): SegmentsTabModel =>
  buildSegmentsTabModel({ response, isPolling: false });

const readReadyBlocks = (response: FinancialsReady): readonly [ReadyBlock, ReadyBlock] => {
  const model = readModel(response);
  if (model.kind !== 'ready') throw new Error(`no segments: ${model.kind}`);
  const [source, country] = model.blocks;
  if (source.status !== 'ready' || country.status !== 'ready') throw new Error('two ready blocks');
  return [source, country];
};

/** The columns a page shows. */
const readVisibleColumns = (block: ReadyBlock, pageFromNewest = 0): ReadyBlock['columns'] => {
  const { pageWindow } = resolveStackedChartWindow(block.columns.length, pageFromNewest);
  return block.columns.slice(pageWindow.start, pageWindow.end);
};

/** A chart's accessible name on a page: "By source revenue, stacked by segment, 2019 to 2025". */
const nameChart = (block: ReadyBlock, pageFromNewest = 0): string =>
  `${block.title} revenue, stacked by segment, ${describeStackedPeriodRange(readVisibleColumns(block, pageFromNewest)) ?? ''}`;

/** The y labels: the block's scale over every year held, as the chart formats them. */
const readTickLabels = (block: ReadyBlock): string[] =>
  buildBoundedValueScale(listPositiveStackTotals(block.series, block.columns.length)).ticks.map(
    (tick) => formatScaleTick(tick),
  );

const [SOURCE, COUNTRY] = readReadyBlocks(AAOI);

/** The chart's five rules (1px rects in the grid colour), drawn once the axis is measured. */
const ruleLocator = (chart: Locator): Locator =>
  chart.locator(`svg rect[height="1"][fill="${FIN_COLORS.rule}"]`);

const expectLaidOut = async (chart: Locator): Promise<void> => {
  await expect(chart).toBeVisible();
  await expect(ruleLocator(chart)).toHaveCount(5);
};

const openSegments = async (
  page: Page,
  options: Parameters<typeof installMocks>[1] = {},
): Promise<void> => {
  await installMocks(page, options);
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-segments').click();
  await expect(page.getByTestId('financials-segments')).toBeVisible();
};

const openAaoiCharts = async (page: Page): Promise<{ source: Locator; country: Locator }> => {
  await openSegments(page);
  const source = page.getByRole('img', { name: nameChart(SOURCE), exact: true });
  const country = page.getByRole('img', { name: nameChart(COUNTRY), exact: true });
  await expectLaidOut(source);
  await expectLaidOut(country);
  return { source, country };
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

const readRules = (chart: Locator): Promise<{ y: number; width: number }[]> =>
  ruleLocator(chart).evaluateAll((rects) =>
    rects.map((rect) => ({
      y: Number(rect.getAttribute('y')),
      width: Number(rect.getAttribute('width')),
    })),
  );

/** The plot's width (the rules' width) over the slots a page holds. */
const readPitch = async (chart: Locator, slotCount = 7): Promise<number> =>
  ((await readRules(chart))[0]?.width ?? 0) / slotCount;

interface DrawnRect {
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string | null;
}

/** Each column's clip outline, then the segments it clips, in document order. */
const readStacks = (chart: Locator): Promise<{ outline: DrawnRect; segments: DrawnRect[] }[]> =>
  chart.locator('svg clipPath').evaluateAll((clips) => {
    const toRect = (rect: Element): DrawnRect => ({
      x: Number(rect.getAttribute('x')),
      y: Number(rect.getAttribute('y')),
      width: Number(rect.getAttribute('width')),
      height: Number(rect.getAttribute('height')),
      fill: rect.getAttribute('fill'),
    });
    return clips.map((clip) => {
      const outline = clip.querySelector('rect');
      const group = clip.closest('svg')?.querySelector(`g[clip-path="url(#${clip.id})"]`);
      if (!outline || !group) throw new Error(`clip ${clip.id} draws nothing`);
      return { outline: toRect(outline), segments: [...group.querySelectorAll('rect')].map(toRect) };
    });
  });

test('Segments draws By source and By country on the gallery rows', async ({ page }) => {
  const { source, country } = await openAaoiCharts(page);

  for (const [chart, block] of [
    [source, SOURCE],
    [country, COUNTRY],
  ] as const) {
    expect(await readBox(chart)).toMatchObject({ width: CONTENT_WIDTH, height: 162 });
    const rules = await readRules(chart);
    expect(rules.map((rule) => rule.y)).toEqual([7, 40, 72, 105, 137]);

    // The y labels on their label rows, their right edge on the chart's; the plot ends 16
    // before the widest one.
    const ticks = readTickLabels(block);
    expect(ticks).toEqual(['480.00\u202FM', '360.00\u202FM', '240.00\u202FM', '120.00\u202FM', '0.00']);
    let axisLeft = CONTENT_WIDTH;
    for (const [index, text] of ticks.entries()) {
      const label = chart.getByText(text, { exact: true });
      const box = await relativeBox(chart, label);
      expect(box.height).toBe(17);
      expect(box.y + box.height / 2).toBe(LABEL_CENTRES[index]);
      const inkWidth = await label.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().width;
      });
      axisLeft = Math.min(axisLeft, CONTENT_WIDTH - inkWidth);
    }
    const plotWidth = rules[0]?.width ?? 0;
    expect(Math.abs(plotWidth - (axisLeft - 16))).toBeLessThanOrEqual(0.5);

    // Seven years on the 153.5 row, each centred on its column.
    const pitch = plotWidth / 7;
    const visible = readVisibleColumns(block);
    expect(visible).toHaveLength(7);
    for (const [slot, column] of visible.entries()) {
      const box = await relativeBox(chart, chart.getByText(column.label, { exact: true }));
      expect(box.y + box.height / 2).toBe(LARGE_FRAME.xLabelRow);
      expect(Math.abs(box.x + box.width / 2 - (slot + 0.5) * pitch)).toBeLessThanOrEqual(0.5);
    }

    // Each year's stack: the outline and the square segments on the shared lib's rows, the bar
    // the pitch less the gap, centred; the segments in their series colours.
    const scale = buildBoundedValueScale(listPositiveStackTotals(block.series, block.columns.length));
    const stacks = await readStacks(chart);
    expect(stacks).toHaveLength(7);
    for (const [slot, stack] of stacks.entries()) {
      const columnIndex = block.columns.length - 7 + slot;
      const expected = layoutStackSegments(
        block.series.map((entry) => entry.values[columnIndex]),
        scale,
        LARGE_FRAME,
      );
      if (expected.outline === null) throw new Error('a drawn stack');
      expect(stack.outline.y).toBe(expected.outline.top);
      expect(stack.outline.y + stack.outline.height).toBeCloseTo(expected.outline.bottom, 2);
      expect(Math.abs(stack.outline.width - (pitch - COLUMN_GAP))).toBeLessThanOrEqual(0.01);
      expect(Math.abs(stack.outline.x - (slot * pitch + COLUMN_GAP / 2))).toBeLessThanOrEqual(0.01);
      expect(
        stack.segments.map((segment) => [segment.y, segment.y + segment.height, segment.fill]),
      ).toEqual(
        expected.segments.map((segment) => [
          segment.top,
          expect.closeTo(segment.bottom, 2),
          resolveFinancialsColor(block.series[segment.seriesIndex]?.colorVar ?? ''),
        ]),
      );
    }
  }

  // AAOI 2025 By source: 71.12 / 18.54 / 14.85 / 14.53 from the base at 137, TradingView's top.
  const newest = (await readStacks(source)).at(-1);
  expect(newest?.segments.map((segment) => segment.y)).toEqual([71.12, 18.54, 14.85, 14.53]);
  expect(newest?.outline).toMatchObject({ y: 14.53, height: 126.47 });

  // The chips: five series, then three.
  for (const [testID, block] of [
    ['segments-source-chart', SOURCE],
    ['segments-country-chart', COUNTRY],
  ] as const) {
    const chart = page.getByTestId(testID);
    for (const entry of block.series) {
      await expect(chart.getByText(entry.label, { exact: true })).toBeVisible();
    }
  }
  expect(SOURCE.series).toHaveLength(5);
  expect(COUNTRY.series).toHaveLength(3);

  // Card head → chart 5; legend text → table 32; the table edge to edge; the cards 32 apart.
  for (const [id, chart, block] of [
    ['source', source, SOURCE],
    ['country', country, COUNTRY],
  ] as const) {
    const card = page.getByTestId(`segments-${id}`);
    const title = await readBox(card.getByText(block.title, { exact: true }));
    expect(title.height).toBe(24);
    expect((await readBox(chart)).y - (title.y + title.height)).toBe(5);
    const chartBlock = page.getByTestId(`segments-${id}-chart`);
    const chipBottoms = await Promise.all(
      block.series.map(async (entry) => {
        const box = await readBox(chartBlock.getByText(entry.label, { exact: true }));
        return box.y + box.height;
      }),
    );
    const table = await readBox(page.getByTestId(`segments-${id}-table`));
    expect(table.y - Math.max(...chipBottoms)).toBeCloseTo(32, 0);
    expect(table).toMatchObject({ x: 0, width: 402 });
  }
  const sourceCard = await readBox(page.getByTestId('segments-source'));
  const countryCard = await readBox(page.getByTestId('segments-country'));
  expect(countryCard.y - (sourceCard.y + sourceCard.height)).toBeCloseTo(32, 0);

  // The tables: Metrics over the currency, every series a row.
  const sourceTable = page.getByTestId('segments-source-table');
  await expect(sourceTable).toHaveAttribute('aria-label', SOURCE.table.ariaLabel);
  await expect(sourceTable.getByText('Metrics', { exact: true })).toBeVisible();
  await expect(sourceTable.getByText(`Currency: ${SOURCE.currency}`, { exact: true })).toBeVisible();
  for (const entry of SOURCE.series) {
    await expect(sourceTable.getByText(entry.label, { exact: true })).toBeVisible();
  }
});

test('the pagers page seven years at a time and never move the axis', async ({ page }) => {
  const { source } = await openAaoiCharts(page);
  const sourceBlock = page.getByTestId('segments-source-chart');
  const earlier = sourceBlock.getByRole('button', { name: 'Earlier periods', exact: true });
  const later = sourceBlock.getByRole('button', { name: 'Later periods', exact: true });
  await expect(earlier).not.toHaveAttribute('aria-disabled', 'true');
  await expect(later).toHaveAttribute('aria-disabled', 'true');
  const pager = await relativeBox(source, earlier);
  expect(pager).toMatchObject({ x: -8, width: 44, height: 44 });

  const tickBefore = await relativeBox(source, source.getByText('480.00\u202FM', { exact: true }));
  await earlier.click();
  const earlierChart = page.getByRole('img', { name: nameChart(SOURCE, 1), exact: true });
  await expectLaidOut(earlierChart);
  await expect(later).not.toHaveAttribute('aria-disabled', 'true');
  const tickAfter = await relativeBox(
    earlierChart,
    earlierChart.getByText('480.00\u202FM', { exact: true }),
  );
  expect(tickAfter).toEqual(tickBefore);
  for (const column of readVisibleColumns(SOURCE, 1)) {
    await expect(earlierChart.getByText(column.label, { exact: true })).toBeVisible();
  }
  // By country keeps its own page.
  await expect(page.getByRole('img', { name: nameChart(COUNTRY), exact: true })).toBeVisible();

  await later.click();
  await expect(page.getByRole('img', { name: nameChart(SOURCE), exact: true })).toBeVisible();
  await expect(later).toHaveAttribute('aria-disabled', 'true');
});

test('a tap shows the rows of the series with a value; a second tap dismisses it', async ({
  page,
}) => {
  const { source, country } = await openAaoiCharts(page);
  const pitch = await readPitch(source);
  const layer = source.getByTestId('chart-press-layer');
  const tooltip = source.getByTestId('chart-tooltip');
  const band = source.locator(`svg rect[fill="${FIN_COLORS.hoverBand}"]`);

  // 2025: Other has no value that year, so it has no row.
  const columnIndex = SOURCE.columns.length - 1;
  const rows = SOURCE.series.flatMap((entry) => {
    const value = entry.values[columnIndex];
    return typeof value === 'number' ? [{ label: entry.label, value }] : [];
  });
  expect(rows.map((row) => row.label)).toEqual([
    'Cable Television',
    'Data Center',
    'Telecom',
    'Fiber-to-the-Home and Other',
  ]);
  await layer.tap({ position: { x: 6.5 * pitch, y: 80 } });
  await expect(tooltip).toBeVisible();
  await expect(band).toHaveCount(1);
  for (const row of rows) {
    await expect(tooltip.getByText(row.label, { exact: true })).toBeVisible();
    await expect(
      tooltip.getByText(formatCompactFigure(row.value, { fixedSmallFigures: true }), { exact: true }),
    ).toBeVisible();
  }
  await expect(tooltip.getByText('Other', { exact: true })).toHaveCount(0);
  await expect(tooltip.getByText(SOURCE.currency, { exact: true })).toHaveCount(rows.length);

  // The band spans the column over every value row; the tooltip ends on the chart's top, its
  // right edge inside the chart box.
  const bandBox = await relativeBox(source, band);
  expect(bandBox.y).toBe(8);
  expect(bandBox.height).toBe(130);
  expect(Math.abs(bandBox.x - 6 * pitch)).toBeLessThanOrEqual(0.5);
  await expect
    .poll(async () => {
      const box = await relativeBox(source, tooltip);
      return Math.round(box.y + box.height);
    })
    .toBe(0);
  const tip = await relativeBox(source, tooltip);
  expect(tip.x + tip.width).toBeLessThanOrEqual(CONTENT_WIDTH + 0.5);

  await layer.tap({ position: { x: 6.5 * pitch, y: 80 } });
  await expect(tooltip).toHaveCount(0);
  await expect(band).toHaveCount(0);

  // One selection: a tap on By country takes it from By source.
  await layer.tap({ position: { x: 0.5 * pitch, y: 80 } });
  await expect(tooltip).toBeVisible();
  await country.scrollIntoViewIfNeeded();
  const countryPitch = await readPitch(country);
  await country.getByTestId('chart-press-layer').tap({ position: { x: 3.5 * countryPitch, y: 80 } });
  await expect(country.getByTestId('chart-tooltip')).toBeVisible();
  await expect(tooltip).toHaveCount(0);
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(1);
});

test('a short history divides the plot with no pagers; a breakdown with no data keeps its title over one line', async ({
  page,
}) => {
  // By source cut to its three newest years; By country not sent.
  const segments = (AAOI.quote as unknown as { segments: Record<string, unknown> }).segments;
  const bySource = segments.bySource as { periods: string[]; series: { values: unknown[] }[] };
  const shortSource = {
    ...bySource,
    periods: bySource.periods.slice(-3),
    series: bySource.series.map((entry) => ({ ...entry, values: entry.values.slice(-3) })),
  };
  const response = {
    ...AAOI,
    quote: {
      ...AAOI.quote,
      segments: { bySource: shortSource, byCountry: { status: 'absent', periods: [], series: [] } },
    },
  } as unknown as FinancialsReady;
  const model = readModel(response);
  if (model.kind !== 'ready') throw new Error(`no segments: ${model.kind}`);
  const [source, country] = model.blocks;
  if (source.status !== 'ready' || country.status !== 'unavailable') throw new Error('one block');
  expect(source.columns.map((column) => column.label)).toEqual(['2023', '2024', '2025']);

  await openSegments(page, { financials: () => ({ status: 200, json: response }) });
  const chart = page.getByRole('img', { name: nameChart(source), exact: true });
  expect(nameChart(source)).toBe('By source revenue, stacked by segment, 2023 to 2025');
  await expectLaidOut(chart);
  const sourceBlock = page.getByTestId('segments-source-chart');
  await expect(sourceBlock.getByRole('button')).toHaveCount(0);

  // Three slots across the plot, each bar the pitch less the gap.
  const pitch = await readPitch(chart, 3);
  const stacks = await readStacks(chart);
  expect(stacks).toHaveLength(3);
  for (const [slot, stack] of stacks.entries()) {
    expect(Math.abs(stack.outline.width - (pitch - COLUMN_GAP))).toBeLessThanOrEqual(0.01);
    expect(Math.abs(stack.outline.x - (slot * pitch + COLUMN_GAP / 2))).toBeLessThanOrEqual(0.01);
  }
  for (const [slot, column] of source.columns.entries()) {
    const box = await relativeBox(chart, chart.getByText(column.label, { exact: true }));
    expect(Math.abs(box.x + box.width / 2 - (slot + 0.5) * pitch)).toBeLessThanOrEqual(0.5);
  }

  const countryCard = page.getByTestId('segments-country');
  await expect(countryCard.getByText('By country', { exact: true })).toBeVisible();
  await expect(countryCard.getByText(country.message, { exact: true })).toBeVisible();
  expect(country.message).toBe("Revenue by country isn't in this company's TradingView figures.");
  await expect(countryCard.getByRole('img')).toHaveCount(0);
});

test('a stored quote document from before the segments says they are not stored yet', async ({
  page,
}) => {
  const model = readModel(AAOI_QUOTE_REVISION_1);
  if (model.kind !== 'unavailable') throw new Error(`segments: ${model.kind}`);
  expect(model.message).toBe("Segment revenue isn't available for this company yet.");
  await openSegments(page, { financials: () => ({ status: 200, json: AAOI_QUOTE_REVISION_1 }) });
  const body = page.getByTestId('financials-segments');
  await expect(body.getByTestId('segments-unavailable')).toHaveText(model.message);
  await expect(body.getByRole('img')).toHaveCount(0);
});

test('while the quote document loads, the pill shows its spinner', async ({ page }) => {
  await openSegments(page, {
    financials: () => ({
      status: 200,
      json: { ...AAOI, sections: { ...AAOI.sections, quote: 'pending' }, quote: null },
    }),
  });
  const body = page.getByTestId('financials-segments');
  await expect(body.getByText('Loading segments', { exact: true })).toBeVisible();
  await expect(body.getByRole('progressbar')).toHaveCount(1);
  await expect(body.getByRole('img')).toHaveCount(0);
});

test('without the quote document the pill says so in one line', async ({ page }) => {
  const response = {
    ...AAOI,
    sections: { ...AAOI.sections, quote: 'unavailable' },
    quote: null,
  } as unknown as FinancialsReady;
  const model = readModel(response);
  if (model.kind !== 'unavailable') throw new Error(`segments: ${model.kind}`);
  await openSegments(page, { financials: () => ({ status: 200, json: response }) });
  const body = page.getByTestId('financials-segments');
  await expect(body.getByTestId('segments-unavailable')).toHaveText(model.message);
  await expect(body.getByRole('img')).toHaveCount(0);
});
