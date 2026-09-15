import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MIN_VISIBLE_BARS,
  OVERSCROLL_KEEP_BARS,
  clampViewport,
  initialViewport,
  panViewport,
  pinchViewport,
  visibleCandles,
} from '../features/chart/lib/chart-viewport.ts';

test('the chart opens on the newest bars, or on everything when the series is short', () => {
  assert.deepEqual(initialViewport(500, 150), { start: 350, count: 150 });
  assert.deepEqual(initialViewport(30, 150), { start: 0, count: 30 });
  assert.deepEqual(initialViewport(0, 150), { start: 0, count: 1 });
});

test('dragging right reveals older bars; dragging left runs past the end but keeps five bars', () => {
  const total = 500;
  const opening = initialViewport(total, 150);
  assert.deepEqual(panViewport(opening, 40, total), { start: 310, count: 150 });
  // The first bar is the left wall.
  assert.deepEqual(panViewport(opening, 9_999, total), { start: 0, count: 150 });
  // Empty space to the right of the last bar, as far as five bars remaining.
  assert.deepEqual(panViewport(opening, -9_999, total), { start: total - OVERSCROLL_KEEP_BARS, count: 150 });
  // A short series has nowhere to go.
  assert.deepEqual(panViewport(initialViewport(30, 150), 10, 30), { start: 0, count: 30 });
});

test('pinching keeps the bar under the fingers under them', () => {
  const total = 500;
  const opening = initialViewport(total, 150); // bars 350..499
  // Focal point mid-plot at start: index 425. Zoom in 2x: 75 bars, 425 still at the middle.
  const zoomed = pinchViewport(opening, 2, 425, 0.5, total);
  assert.deepEqual(zoomed, { start: 388, count: 75 });
  // Zoom out 2x from the opening: 300 bars, pulled back so the last bar stays on screen
  // (a pinch never leaves empty space past the end; only a pan does).
  const wide = pinchViewport(opening, 0.5, 425, 0.5, total);
  assert.deepEqual(wide, { start: 200, count: 300 });
  // With room on both sides the focal bar stays put.
  assert.deepEqual(pinchViewport({ start: 200, count: 100 }, 0.5, 250, 0.5, total), { start: 150, count: 200 });
  // Fingers at the right edge: the focal index is the window's exclusive end, which stays put.
  const edge = pinchViewport(opening, 2, 500, 1, total);
  assert.deepEqual(edge, { start: 425, count: 75 });
});

test('a pinch never leaves fewer than ten bars or more than the series, and shrugs off a bad scale', () => {
  const total = 500;
  const opening = initialViewport(total, 150);
  assert.equal(pinchViewport(opening, 1_000, 425, 0.5, total).count, MIN_VISIBLE_BARS);
  assert.equal(pinchViewport(opening, 0.001, 425, 0.5, total).count, total);
  assert.deepEqual(pinchViewport(opening, Number.NaN, 425, 0.5, total), opening);
  assert.deepEqual(pinchViewport(opening, 0, 425, 0.5, total), opening);
  // A series shorter than the minimum shows all of it.
  assert.deepEqual(clampViewport({ start: 0, count: 3 }, 4), { start: 0, count: 4 });
  // Zooming out near the end pulls the window back so the last bar stays on screen;
  // only a pan is allowed the empty space past it.
  assert.deepEqual(pinchViewport({ start: 425, count: 50 }, 0.1, 450, 0.5, total), { start: 0, count: 500 });
  assert.deepEqual(pinchViewport({ start: 440, count: 50 }, 0.5, 465, 0.5, total), { start: 400, count: 100 });
  assert.deepEqual(clampViewport({ start: 480, count: 100 }, total), { start: 400, count: 100 });
  assert.deepEqual(clampViewport({ start: 480, count: 100 }, total, true), { start: 480, count: 100 });
});

test('the visible slice is the window, shorter when the window runs past the end', () => {
  const candles = Array.from({ length: 20 }, (_entry, index) => ({
    time: index,
    open: 1,
    high: 2,
    low: 0.5,
    close: 1.5,
  }));
  assert.equal(visibleCandles(candles, { start: 5, count: 10 }).length, 10);
  assert.equal(visibleCandles(candles, { start: 5, count: 10 })[0]?.time, 5);
  assert.equal(visibleCandles(candles, { start: 15, count: 10 }).length, 5);
});
