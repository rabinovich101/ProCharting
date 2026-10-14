import assert from 'node:assert/strict';
import test from 'node:test';

import { fitMenuToViewport } from '../features/chart/lib/menu-viewport-fit.ts';

// Measured on tradingview.com: trigger bottom 83 + 2px gap, a 523px menu (five recents).
const tradingView = (viewportHeight: number) =>
  fitMenuToViewport({
    anchorLeft: 1102,
    anchorBottom: 83,
    gap: 2,
    menuWidth: 210,
    menuHeight: 523,
    viewportWidth: 1440,
    viewportHeight,
  });

test('opens under the trigger when it fits', () => {
  assert.deepEqual(tradingView(900), { left: 1102, top: 85, height: null });
  assert.deepEqual(tradingView(608), { left: 1102, top: 85, height: null }, 'bottom edge exactly on the viewport');
});

test('slides up so the bottom edge meets the viewport edge', () => {
  assert.deepEqual(tradingView(600), { left: 1102, top: 77, height: null });
  assert.deepEqual(tradingView(560), { left: 1102, top: 37, height: null });
  assert.deepEqual(tradingView(523), { left: 1102, top: 0, height: null }, 'fits exactly, no scrolling');
});

test('pins to the top and scrolls once taller than the viewport', () => {
  assert.deepEqual(tradingView(520), { left: 1102, top: 0, height: 520 });
  assert.deepEqual(tradingView(480), { left: 1102, top: 0, height: 480 });
});

test('a menu with no recents (326px) still fits the common heights', () => {
  const plain = (viewportHeight: number) =>
    fitMenuToViewport({
      anchorLeft: 1102,
      anchorBottom: 83,
      gap: 2,
      menuWidth: 210,
      menuHeight: 326,
      viewportWidth: 1440,
      viewportHeight,
    });

  assert.deepEqual(plain(600), { left: 1102, top: 85, height: null });
  assert.deepEqual(plain(400), { left: 1102, top: 74, height: null });
});

test('a wide menu slides left rather than crossing the right edge', () => {
  const fit = fitMenuToViewport({
    anchorLeft: 1250,
    anchorBottom: 83,
    gap: 2,
    menuWidth: 320,
    menuHeight: 326,
    viewportWidth: 1440,
    viewportHeight: 900,
  });

  assert.deepEqual(fit, { left: 1120, top: 85, height: null });
});

test('the menu never starts left of the viewport', () => {
  const fit = fitMenuToViewport({
    anchorLeft: -20,
    anchorBottom: 83,
    gap: 2,
    menuWidth: 210,
    menuHeight: 326,
    viewportWidth: 200,
    viewportHeight: 900,
  });

  assert.equal(fit.left, 0);
});
