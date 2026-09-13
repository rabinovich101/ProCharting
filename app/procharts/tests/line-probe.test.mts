import assert from 'node:assert/strict';
import test from 'node:test';

import {
  collectIndicatorGuideLines,
  collectIndicatorLineSegments,
  collectIndicatorSegmentLines,
  getSegmentYAtX,
  probeLineSegments,
} from '../features/chart/lib/line-probe.ts';
import type { IndicatorLineSeries } from '../../../packages/scanner-core/src/indicators.ts';

const segment = (x1: number, y1: number, x2: number, y2: number, color = '#2962ff') => ({
  start: { x: x1, y: y1 },
  end: { x: x2, y: y2 },
  color,
});

test('getSegmentYAtX interpolates along the segment', () => {
  assert.equal(getSegmentYAtX(segment(0, 0, 100, 100), 25), 25);
  assert.equal(getSegmentYAtX(segment(100, 100, 0, 0), 25), 25);
  assert.equal(getSegmentYAtX(segment(0, 40, 100, 40), 73), 40);
});

test('getSegmentYAtX refuses a vertical segment', () => {
  assert.equal(getSegmentYAtX(segment(50, 0, 50, 200), 50), null);
  assert.equal(getSegmentYAtX(segment(50, 0, 50.2, 200), 50), null);
});

test('getSegmentYAtX refuses a column the segment does not reach', () => {
  assert.equal(getSegmentYAtX(segment(0, 0, 100, 100), 140), null);
  assert.equal(getSegmentYAtX(segment(0, 0, 100, 100), -20), null);
});

test('getSegmentYAtX clamps to the endpoint inside the span padding', () => {
  // A column just past the line's end reads the endpoint rather than blanking out.
  assert.equal(getSegmentYAtX(segment(0, 0, 100, 100), 106, 8), 100);
  assert.equal(getSegmentYAtX(segment(0, 0, 100, 100), 106, 4), null);
});

test('probeLineSegments reads the nearest line at the bar column', () => {
  const probe = probeLineSegments(
    [segment(0, 100, 200, 100, '#aaa'), segment(0, 20, 200, 220, '#bbb')],
    { x: 52, y: 74 },
    60
  );

  assert.notEqual(probe, null);
  assert.equal(probe!.color, '#bbb');
  // The dot sits in the column, not under the pointer: x is the column, y the line there.
  assert.equal(probe!.x, 60);
  assert.equal(probe!.y, 80);
});

test('probeLineSegments ignores lines the pointer is not on', () => {
  assert.equal(probeLineSegments([segment(0, 100, 200, 100)], { x: 60, y: 40 }, 60), null);
});

test('probeLineSegments falls through a vertical line to a horizontal one under the pointer', () => {
  const probe = probeLineSegments(
    [segment(60, 0, 60, 200, '#vertical'), segment(0, 82, 200, 82, '#horizontal')],
    { x: 60, y: 80 },
    60
  );

  assert.notEqual(probe, null);
  assert.equal(probe!.color, '#horizontal');
  assert.equal(probe!.y, 82);
});

const line = (overrides: Partial<IndicatorLineSeries> = {}): IndicatorLineSeries => ({
  label: 'test',
  color: '#ff00ff',
  values: [10, 20, 30, 40],
  ...overrides,
});

const xForIndex = (index: number) => index * 10;
const valueToY = (value: number) => 200 - value;

test('collectIndicatorLineSegments returns both neighbours of the hovered bar', () => {
  const segments = collectIndicatorLineSegments([line()], 2, xForIndex, valueToY);

  assert.equal(segments.length, 2);
  segments.forEach((collected) => {
    assert.deepEqual(collected.start, { x: 20, y: 170 });
    assert.equal(collected.color, '#ff00ff');
  });
  assert.deepEqual(
    segments.map((collected) => collected.end),
    [
      { x: 10, y: 180 },
      { x: 30, y: 160 },
    ]
  );
});

test('collectIndicatorLineSegments skips hidden series and per-bar mark styles', () => {
  assert.deepEqual(collectIndicatorLineSegments([line({ hidden: true })], 2, xForIndex, valueToY), []);
  assert.deepEqual(collectIndicatorLineSegments([line({ style: 'histogram' })], 2, xForIndex, valueToY), []);
  assert.deepEqual(collectIndicatorLineSegments([line({ style: 'columns' })], 2, xForIndex, valueToY), []);
  assert.deepEqual(collectIndicatorLineSegments([line({ style: 'dots' })], 2, xForIndex, valueToY), []);
  assert.equal(collectIndicatorLineSegments([line({ style: 'step' })], 2, xForIndex, valueToY).length, 2);
  assert.equal(collectIndicatorLineSegments([line({ style: 'area' })], 2, xForIndex, valueToY).length, 2);
});

test('collectIndicatorLineSegments needs a value at the hovered bar', () => {
  assert.deepEqual(
    collectIndicatorLineSegments([line({ values: [10, 20, null, 40] })], 2, xForIndex, valueToY),
    []
  );
});

test('collectIndicatorLineSegments honours a break before the hovered bar', () => {
  const breakBefore: boolean[] = [];
  breakBefore[2] = true;
  const segments = collectIndicatorLineSegments([line({ breakBefore })], 2, xForIndex, valueToY);

  assert.equal(segments.length, 1);
  assert.deepEqual(segments[0]!.end, { x: 30, y: 160 });
});

test('collectIndicatorLineSegments takes the per-bar colour when the series has one', () => {
  const colors: Array<string | null> = [null, null, '#00ff00', null];
  const segments = collectIndicatorLineSegments([line({ colors })], 2, xForIndex, valueToY);

  assert.equal(segments.length, 2);
  segments.forEach((collected) => assert.equal(collected.color, '#00ff00'));
});

test('collectIndicatorSegmentLines projects a connector across every column it spans', () => {
  const segments = collectIndicatorSegmentLines(
    [{ fromIndex: 1, fromValue: 20, toIndex: 3, toValue: 40, color: '#26a69a' }],
    xForIndex,
    valueToY
  );

  assert.equal(segments.length, 1);
  assert.deepEqual(segments[0]!.start, { x: 10, y: 180 });
  assert.deepEqual(segments[0]!.end, { x: 30, y: 160 });
  assert.equal(segments[0]!.color, '#26a69a');
  // The whole point of taking these whole: a column between the pivots still reads a value.
  assert.equal(getSegmentYAtX(segments[0]!, 20), 170);
});

test('collectIndicatorSegmentLines drops a connector with an unplottable value', () => {
  assert.deepEqual(
    collectIndicatorSegmentLines(
      [{ fromIndex: 1, fromValue: Number.NaN, toIndex: 3, toValue: 40, color: '#26a69a' }],
      xForIndex,
      valueToY
    ),
    []
  );
  assert.deepEqual(collectIndicatorSegmentLines(undefined, xForIndex, valueToY), []);
});

test('collectIndicatorGuideLines spans the plot at the guide value', () => {
  const chartArea = { left: 12, top: 0, width: 300, height: 200 };
  const segments = collectIndicatorGuideLines([{ value: 30 }, { value: 70 }], chartArea, valueToY, '#888888');

  assert.equal(segments.length, 2);
  assert.deepEqual(segments[0]!.start, { x: 12, y: 170 });
  assert.deepEqual(segments[0]!.end, { x: 312, y: 170 });
  assert.equal(segments[0]!.color, '#888888');
  // Horizontal, so every column it covers carries the same value.
  assert.equal(getSegmentYAtX(segments[1]!, 200), getSegmentYAtX(segments[1]!, 20));
});

test('collectIndicatorGuideLines drops a guide the scale cannot place', () => {
  const chartArea = { left: 0, top: 0, width: 100, height: 100 };
  assert.deepEqual(collectIndicatorGuideLines([{ value: Number.NaN }], chartArea, valueToY, '#888'), []);
  assert.deepEqual(collectIndicatorGuideLines(undefined, chartArea, valueToY, '#888'), []);
});
