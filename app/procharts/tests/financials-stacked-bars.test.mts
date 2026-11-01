import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { LARGE_FRAME } from '../features/financials/lib/chart-frame.ts';
import { buildBoundedValueScale, formatScaleTick } from '../features/financials/lib/scale.ts';
import { buildSegmentsTabModel } from '../features/financials/lib/segments-view-model.ts';
import {
  describeStackedPeriodRange,
  layoutStackedBar,
  layoutStackSegments,
  listPositiveStackTotals,
  resolveBarSlotOptions,
  resolveColumnGap,
  resolveStackedChartWindow,
  resolveStackedColumnGap,
  STACKED_COLUMN_GAP,
} from '../features/financials/lib/stacked-bars.ts';
import type { SegmentBlockId } from '../features/financials/types.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

/**
 * The Segments chart's geometry against financials-segments.html and financials-charts.html
 * § stacked, whose numbers the gallery generator drew with the same rules.
 */

const round = (value: number) => Math.round(value * 100) / 100;

const readReadyBlock = (name: string, id: SegmentBlockId) => {
  const model = buildSegmentsTabModel({ response: loadReadyFixture(name), isPolling: false });
  assert.equal(model.kind, 'ready', name);
  if (model.kind !== 'ready') throw new Error(`${name} has no segments`);
  const block = model.blocks.find((entry) => entry.id === id);
  assert.equal(block?.status, 'ready', `${name} ${id}`);
  if (block?.status !== 'ready') throw new Error(`${name} ${id} is not ready`);
  return block;
};

const readAxisLabels = (name: string, id: SegmentBlockId) => {
  const block = readReadyBlock(name, id);
  const scale = buildBoundedValueScale(listPositiveStackTotals(block.series, block.columns.length));
  return scale.ticks.map((tick) => formatScaleTick(tick).replace(/\s/g, ' '));
};

describe('resolveStackedColumnGap', () => {
  test("TradingView's media-query steps by window width: 48, then 32 / 24 / 16", () => {
    assert.equal(STACKED_COLUMN_GAP, 48);
    assert.equal(resolveStackedColumnGap(1916), 48);
    assert.equal(resolveStackedColumnGap(1100), 48);
    assert.equal(resolveStackedColumnGap(980), 48);
    assert.equal(resolveStackedColumnGap(979), 32);
    assert.equal(resolveStackedColumnGap(768), 32);
    assert.equal(resolveStackedColumnGap(767), 24);
    assert.equal(resolveStackedColumnGap(480), 24);
    assert.equal(resolveStackedColumnGap(479), 16);
    assert.equal(resolveStackedColumnGap(375), 16);
  });
});

describe('resolveColumnGap', () => {
  const desktop = (rule: 'stock' | 'fund', areaWidth: number) =>
    resolveColumnGap({ rule, isPhoneWindow: false, windowWidth: areaWidth + 350, areaWidth });

  test("the stock view on a desktop window: TradingView's in-chart steps by the analysis area", () => {
    // Its Breakpoint list: 958 (Laptop and up), 702 (tabletLandscape), 300 (tabletVertical).
    assert.equal(desktop('stock', 1566), 48);
    assert.equal(desktop('stock', 958), 48);
    assert.equal(desktop('stock', 957), 32);
    assert.equal(desktop('stock', 750), 32);
    assert.equal(desktop('stock', 702), 32);
    assert.equal(desktop('stock', 701), 24);
    assert.equal(desktop('stock', 450), 24);
    assert.equal(desktop('stock', 300), 24);
    assert.equal(desktop('stock', 299), 16);
  });

  test('the fund Profile on a desktop window: its container query at the media-query steps', () => {
    assert.equal(desktop('fund', 1566), 48);
    assert.equal(desktop('fund', 980), 48);
    assert.equal(desktop('fund', 979), 32);
    assert.equal(desktop('fund', 768), 32);
    assert.equal(desktop('fund', 767), 24);
    assert.equal(desktop('fund', 480), 24);
    assert.equal(desktop('fund', 479), 16);
    assert.equal(desktop('fund', 450), 16);
  });

  test('a phone window steps by the window for both views, whatever the area', () => {
    for (const rule of ['stock', 'fund'] as const) {
      const phone = (windowWidth: number) =>
        resolveColumnGap({ rule, isPhoneWindow: true, windowWidth, areaWidth: windowWidth });
      assert.equal(phone(767), 24, rule);
      assert.equal(phone(702), 24, rule);
      assert.equal(phone(480), 24, rule);
      assert.equal(phone(479), 16, rule);
      assert.equal(phone(390), 16, rule);
      assert.equal(phone(300), 16, rule);
    }
  });

  test("grouped bars take half the gap as padding and half TradingView's least bar gap as floor", () => {
    assert.deepEqual(resolveBarSlotOptions(48), { columnPadding: 24, insetFloor: 2 });
    assert.deepEqual(resolveBarSlotOptions(32), { columnPadding: 16, insetFloor: 2 });
    assert.deepEqual(resolveBarSlotOptions(24), { columnPadding: 12, insetFloor: 1 });
    assert.deepEqual(resolveBarSlotOptions(16), { columnPadding: 8, insetFloor: 0 });
  });
});

describe('layoutStackedBar', () => {
  test('clamp(3, pitch − gap, 116), centred, with no inset', () => {
    // A 1566px area: 7 × 192.4 beside the 51.2 axis column.
    assert.deepEqual(layoutStackedBar(192.4, 48), { x: 38.2, width: 116 });
    // An 81.54 pitch (a 750px area) on the 48 gap.
    const narrow = layoutStackedBar(81.54, 48);
    assert.equal(round(narrow.x), 24);
    assert.equal(round(narrow.width), 33.54);
    // ACHR's one year across the whole plot.
    assert.deepEqual(layoutStackedBar(1421.1, 48), { x: 652.55, width: 116 });
    // The 3px floor, centred even when it overhangs the pitch.
    assert.deepEqual(layoutStackedBar(38.2, 48), { x: 17.6, width: 3 });
    // The 750px area's own gap, 32 (TradingView 59.64 at +16 in a 91.64 pitch).
    const stepped = layoutStackedBar(81.54, 32);
    assert.equal(round(stepped.width), 49.54);
    assert.equal(round(stepped.x), 16);
  });
});

describe('resolveStackedChartWindow', () => {
  test('16 years page as 2019–2025, 2012–2018, 2010–2016', () => {
    assert.deepEqual(resolveStackedChartWindow(16, 0), {
      pageWindow: { page: 0, start: 9, end: 16, hasEarlier: true, hasLater: false },
      slotCount: 7,
      isPaged: true,
    });
    assert.deepEqual(resolveStackedChartWindow(16, 1).pageWindow, {
      page: 1,
      start: 2,
      end: 9,
      hasEarlier: true,
      hasLater: true,
    });
    assert.deepEqual(resolveStackedChartWindow(16, 2).pageWindow, {
      page: 2,
      start: 0,
      end: 7,
      hasEarlier: false,
      hasLater: true,
    });
    // Clamped to the pages there are.
    assert.equal(resolveStackedChartWindow(16, 9).pageWindow.page, 2);
  });

  test('seven years keep the pagers, both at an end', () => {
    assert.deepEqual(resolveStackedChartWindow(7, 0), {
      pageWindow: { page: 0, start: 0, end: 7, hasEarlier: false, hasLater: false },
      slotCount: 7,
      isPaged: true,
    });
  });

  test('fewer than seven: no pagers, the years divide the plot', () => {
    assert.deepEqual(resolveStackedChartWindow(1, 0), {
      pageWindow: { page: 0, start: 0, end: 1, hasEarlier: false, hasLater: false },
      slotCount: 1,
      isPaged: false,
    });
    assert.equal(resolveStackedChartWindow(4, 3).slotCount, 4);
    assert.equal(resolveStackedChartWindow(4, 3).pageWindow.page, 0);
    assert.equal(resolveStackedChartWindow(0, 0).slotCount, 1);
  });
});

describe('describeStackedPeriodRange', () => {
  test('a range, or the year alone', () => {
    const years = ['2019', '2020', '2021', '2022', '2023', '2024', '2025'].map((year) => ({
      id: `FY${year}`,
      label: year,
    }));
    assert.equal(describeStackedPeriodRange(years), '2019 to 2025');
    assert.equal(describeStackedPeriodRange(years.slice(-1)), '2025');
    assert.equal(describeStackedPeriodRange([]), null);
  });
});

describe('listPositiveStackTotals', () => {
  test('sums the values above zero; null, zero and negative add nothing', () => {
    assert.deepEqual(
      listPositiveStackTotals(
        [{ values: [10, null, 0, 4] }, { values: [-3, 5, null, 6] }, { values: [2, -1, 0, null] }],
        4,
      ),
      [12, 5, 0, 10],
    );
  });

  test('the stacked axis over every year held, from the fixtures', () => {
    const fourBands = (top: string, unit: string) => {
      const step = Number(top) / 4;
      return [4, 3, 2, 1].map((band) => `${(step * band).toFixed(2)} ${unit}`).concat('0.00');
    };
    // AAOI 2025: 455.72 M on both breakdowns.
    assert.deepEqual(readAxisLabels('aaoi', 'source'), fourBands('480', 'M'));
    assert.deepEqual(readAxisLabels('aaoi', 'country'), fourBands('480', 'M'));
    assert.deepEqual(readAxisLabels('aapl', 'source'), fourBands('440', 'B'));
    // JPM 2025's 185.58 B of positive segments; Reconciling Items' −3.13 B adds nothing.
    assert.deepEqual(readAxisLabels('jpm', 'source'), fourBands('200', 'B'));
    assert.deepEqual(readAxisLabels('nvda', 'source'), fourBands('240', 'B'));
    assert.deepEqual(readAxisLabels('tsm', 'country'), fourBands('140', 'B'));
    // KO's largest column is 2012's 48.02 B, a year TradingView locks for logged-out readers.
    assert.deepEqual(readAxisLabels('ko', 'country'), fourBands('52', 'B'));
  });

  test('a stored negative is ignored even before the view model nulls it', () => {
    const jpm = loadReadyFixture('jpm').quote;
    assert.ok(jpm?.segments);
    const stored = jpm.segments.bySource;
    const totals = listPositiveStackTotals(stored.series, stored.periods.length);
    assert.equal(round(totals.at(-1)! / 1e9), 185.58);
    assert.equal(buildBoundedValueScale(totals).step, 50e9);
  });
});

describe('layoutStackSegments', () => {
  test('AAOI By source 2025: four segments from the zero row at 137, the outline 4px under it', () => {
    const block = readReadyBlock('aaoi', 'source');
    const scale = buildBoundedValueScale(
      listPositiveStackTotals(block.series, block.columns.length),
    );
    const newest = block.columns.length - 1;
    const stack = layoutStackSegments(
      block.series.map((entry) => entry.values[newest]),
      scale,
      LARGE_FRAME,
    );
    // Other has no 2025 value, so it draws nothing. The top is TradingView's 14.53 (its stack
    // wrap's 94.9406% of the 129px pane).
    assert.deepEqual(stack.segments, [
      { seriesIndex: 0, top: 71.12, bottom: 137 },
      { seriesIndex: 1, top: 18.54, bottom: 71.12 },
      { seriesIndex: 2, top: 14.85, bottom: 18.54 },
      { seriesIndex: 3, top: 14.53, bottom: 14.85 },
    ]);
    assert.deepEqual(stack.outline, { top: 14.53, bottom: 141 });
    // The clip rect the gallery draws.
    assert.equal(round(stack.outline!.bottom - stack.outline!.top), 126.47);
    // On device pixels, as TradingView's segment boxes paint: rows 71 / 19 / 15 at a ratio of 1,
    // the 0.32px top segment gone; 71 / 18.5 / 15 / 14.5 at 2.
    const snapped = (pixelRatio: number) =>
      layoutStackSegments(
        block.series.map((entry) => entry.values[newest]),
        scale,
        LARGE_FRAME,
        pixelRatio,
      );
    assert.deepEqual(snapped(1), {
      segments: [
        { seriesIndex: 0, top: 71, bottom: 137 },
        { seriesIndex: 1, top: 19, bottom: 71 },
        { seriesIndex: 2, top: 15, bottom: 19 },
      ],
      outline: { top: 15, bottom: 141 },
    });
    assert.deepEqual(
      snapped(2).segments.map(({ top, bottom }) => [top, bottom]),
      [
        [71, 137],
        [18.5, 71],
        [15, 18.5],
        [14.5, 15],
      ],
    );
  });

  test('AAOI By source 2019: five segments, the thinnest 0.05 tall', () => {
    const block = readReadyBlock('aaoi', 'source');
    const scale = buildBoundedValueScale(
      listPositiveStackTotals(block.series, block.columns.length),
    );
    const year2019 = block.columns.findIndex((column) => column.label === '2019');
    const stack = layoutStackSegments(
      block.series.map((entry) => entry.values[year2019]),
      scale,
    );
    assert.deepEqual(
      stack.segments.map(({ top, bottom }) => [top, round(bottom - top)]),
      [
        [126.97, 10.03],
        [88.39, 38.58],
        [86.12, 2.27],
        [86.07, 0.05],
        [85.7, 0.37],
      ],
    );
  });

  test('null, zero and negative values draw nothing; the series index is kept', () => {
    const scale = buildBoundedValueScale([40]);
    const stack = layoutStackSegments([null, 0, -5, 10, undefined, 30], scale);
    assert.deepEqual(
      stack.segments.map((segment) => segment.seriesIndex),
      [3, 5],
    );
    // 10 of 40 is one band: 137 − 32.25, from the zero value row.
    assert.deepEqual(stack.segments[0], { seriesIndex: 3, top: 104.75, bottom: 137 });
    assert.deepEqual(stack.segments[1], { seriesIndex: 5, top: 8, bottom: 104.75 });
  });

  test('a segment that rounds to no height draws nothing, and an empty column has no outline', () => {
    const scale = buildBoundedValueScale([480e6]);
    assert.deepEqual(layoutStackSegments([1000], scale), { segments: [], outline: null });
    assert.deepEqual(layoutStackSegments([null, null], scale), { segments: [], outline: null });
  });
});
