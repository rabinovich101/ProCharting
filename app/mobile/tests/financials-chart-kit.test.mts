import assert from 'node:assert/strict';
import test from 'node:test';

import { buildArcPath } from '../features/financials/lib/chart-arcs.ts';
import { listDiagonalStripes } from '../features/financials/lib/chart-hatch.ts';
import {
  findChartSlot,
  placeTooltip,
  resolveBandSpan,
  resolveTooltipNotchY,
  TOOLTIP_NOTCH,
} from '../features/financials/lib/chart-slots.ts';
import {
  CARD_FRAME,
  FUND_DIVIDENDS_FRAME,
  LARGE_FRAME,
  SPLIT_FRAME,
} from '../features/financials/lib/financials-view-models.ts';

// The native chart kit's pure geometry: the tap's column, the selection band and tooltip of
// design/gallery/components/native-financials.html `?states=1` ("Chart selection (a tap)"), the
// hatches and the donut arcs.

const STATEMENTS_QUARTERLY = { pitch: 295.5 / 7, firstSlot: 0, slotCount: 7, plotWidth: 295.5 };

test('a tap finds the web hover slot: columns of the plot, nothing past it or in an empty slot', () => {
  assert.equal(findChartSlot(0, STATEMENTS_QUARTERLY), 0);
  assert.equal(findChartSlot(42.2, STATEMENTS_QUARTERLY), 0);
  assert.equal(findChartSlot(42.22, STATEMENTS_QUARTERLY), 1);
  assert.equal(findChartSlot(274.39, STATEMENTS_QUARTERLY), 6);
  assert.equal(findChartSlot(295.5, STATEMENTS_QUARTERLY), null);
  assert.equal(findChartSlot(-0.01, STATEMENTS_QUARTERLY), null);
  // A short oldest page sits at the right end: its leading slots take no tap.
  assert.equal(findChartSlot(50, { ...STATEMENTS_QUARTERLY, firstSlot: 2 }), null);
  assert.equal(findChartSlot(90, { ...STATEMENTS_QUARTERLY, firstSlot: 2 }), 2);
  assert.equal(findChartSlot(10, { ...STATEMENTS_QUARTERLY, pitch: 0 }), null);
});

test("the tooltip is centred on its column, clamped inside the chart, its notch 6 inside its edge", () => {
  // The gallery's selected 2025 column of a 370 chart (data-tooltip-centre 274.39): its 230-wide
  // tooltip stops at the edge (left 140) and its notch centre is 134.39 in (`--notch-x`).
  const sheet = placeTooltip(274.39, 230, 370);
  assert.equal(sheet.left, 140);
  assert.ok(Math.abs(sheet.notchLeft + TOOLTIP_NOTCH.width / 2 - 134.39) < 1e-9);
  assert.deepEqual(placeTooltip(274.39, 180, 370), { left: 184.39, notchLeft: 84 });
  // Past the right edge: the box stops at the edge and the notch follows the column.
  const right = placeTooltip(350, 180, 370);
  assert.equal(right.left, 190);
  assert.equal(right.notchLeft + TOOLTIP_NOTCH.width / 2, 160);
  // At the edges the notch keeps 6 between its edge and the box's.
  assert.deepEqual(placeTooltip(368, 180, 370), { left: 190, notchLeft: 162 });
  assert.deepEqual(placeTooltip(2, 180, 370), { left: 0, notchLeft: 6 });
  assert.deepEqual(placeTooltip(21.11, 180, 370), { left: 0, notchLeft: 15.11 });
});

test('the band covers every value row under the top rule; the notch points 4 above it', () => {
  assert.deepEqual(resolveBandSpan(LARGE_FRAME), { top: 8, height: 130 });
  assert.deepEqual(resolveBandSpan(CARD_FRAME), { top: 8, height: 130 });
  assert.deepEqual(resolveBandSpan(FUND_DIVIDENDS_FRAME), { top: 8, height: 130 });
  assert.deepEqual(resolveBandSpan(SPLIT_FRAME), { top: 0.5, height: 130 });
  // The large frame's box ends on the chart's top edge, its 4px notch reaching 4 (the gallery).
  assert.equal(resolveTooltipNotchY(LARGE_FRAME), 4);
  assert.equal(resolveTooltipNotchY(LARGE_FRAME) - TOOLTIP_NOTCH.height, 0);
});

/** Where a point falls in the forecast gradient's 7px period, from the zone's bottom-right corner. */
const readGradientPhase = (x: number, y: number, width: number, height: number): number => {
  const position = (width + height - x - y) / Math.SQRT2;
  return ((position % 7) + 7) % 7;
};

test("the forecast hatch strokes the 1px stripe 6 … 7 of each 7 of the CSS gradient", () => {
  // AAOI's EPS annual zone at a 320.9 plot: 137.53 wide over the 129px plot.
  const zone = { x: 0, y: 0, width: 137.53, height: 129 };
  const stripes = listDiagonalStripes(zone, {
    period: 7,
    phase: 0.5,
    origin: { x: zone.width, y: zone.height },
  });
  assert.ok(stripes.length >= 26 && stripes.length <= 28, `${stripes.length} stripes`);
  for (const stripe of stripes) {
    const midX = (stripe.x1 + stripe.x2) / 2;
    const midY = (stripe.y1 + stripe.y2) / 2;
    assert.ok(Math.abs(readGradientPhase(midX, midY, zone.width, zone.height) - 6.5) < 1e-9);
    assert.ok(Math.abs(stripe.x1 + stripe.y1 - (stripe.x2 + stripe.y2)) < 1e-9);
    assert.ok(stripe.x1 >= zone.x - 1 && stripe.x2 <= zone.x + zone.width + 1);
    assert.ok(stripe.y2 >= zone.y - 1 && stripe.y1 <= zone.y + zone.height + 1);
  }
  // Consecutive stripes are 7 apart across the lines.
  const sums = stripes.map((stripe) => stripe.x1 + stripe.y1);
  for (let index = 1; index < sums.length; index += 1) {
    assert.ok(Math.abs((sums[index] ?? 0) - (sums[index - 1] ?? 0) - 7 * Math.SQRT2) < 1e-9);
  }
});

test('the waterfall hatch is the rotated pattern line at 0.5 of every 12, in user space', () => {
  const bar = { x: 250.97, y: 60, width: 40, height: 45.5 };
  const stripes = listDiagonalStripes(bar, { period: 12, phase: 0.5, origin: { x: 0, y: 0 } });
  assert.ok(stripes.length > 0);
  for (const stripe of stripes) {
    const across = (stripe.x1 + stripe.y1) / Math.SQRT2;
    assert.ok(Math.abs((((across - 0.5) % 12) + 12) % 12) < 1e-9);
  }
  assert.deepEqual(listDiagonalStripes({ x: 0, y: 0, width: 0, height: 10 }, {
    period: 12,
    phase: 0.5,
    origin: { x: 0, y: 0 },
  }), []);
});

test('an arc runs clockwise from 12 o\'clock; past half a turn it takes the large arc', () => {
  assert.equal(buildArcPath(80, 80, 60, 0, 25), 'M80 20A60 60 0 0 1 140 80');
  assert.equal(buildArcPath(80, 80, 60, 0, 75), 'M80 20A60 60 0 1 1 20 80');
  assert.equal(buildArcPath(80, 80, 60, 25, 50), 'M140 80A60 60 0 0 1 20 80');
  assert.equal(buildArcPath(80, 80, 60, 50, 50.5), 'M80 140A60 60 0 1 1 81.88 20.03');
  // A whole circle is two half arcs back to its start.
  assert.equal(buildArcPath(80, 80, 60, 0, 100), 'M80 20A60 60 0 0 1 80 140A60 60 0 0 1 80 20');
  assert.equal(buildArcPath(80, 80, 60, 10, 0), '');
  assert.equal(buildArcPath(80, 80, 60, 10, -5), '');
});
