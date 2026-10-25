import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  FIN_COLORS,
  FIN_SEGMENT_SHADOW,
  VIZ_COLORS,
  mixColors,
  resolveFinancialsColor,
  toFinName,
} from '../features/financials/lib/financials-colors.ts';

// The native financials palette is a mirror of design/tokens.css, as the web's
// `test:design-token-parity` pins the canvas chart tokens. A failure means one side moved:
// decide which is right and move the other.
const tokensCss = readFileSync(
  fileURLToPath(new URL('../../../design/tokens.css', import.meta.url)),
  'utf8',
);

/** The light value of a token: the light block's override, or the theme-neutral value. */
const readLightToken = (name: string): string => {
  const lightBlock = tokensCss.slice(tokensCss.indexOf('[data-theme="light"] {\n  --fin-bg'));
  const light = lightBlock.match(new RegExp(`^\\s*${name}\\s*:\\s*([^;]+);`, 'm'));
  if (light) return light[1]!.trim();
  const neutral = tokensCss.match(new RegExp(`^\\s*${name}\\s*:\\s*([^;]+);`, 'm'));
  assert.ok(neutral, `design/tokens.css declares ${name}`);
  return neutral[1]!.trim();
};

test('every --fin-* value is the light theme value in design/tokens.css', () => {
  for (const [key, value] of Object.entries(FIN_COLORS)) {
    assert.equal(value, readLightToken(toFinName(key)), toFinName(key));
  }
  assert.equal(
    readLightToken('--fin-segment-shadow'),
    `0 0 ${FIN_SEGMENT_SHADOW.radius}px ${FIN_SEGMENT_SHADOW.color}`,
  );
});

test('every --viz-* value is the light value in design/tokens.css, and none is missing', () => {
  for (const [name, value] of Object.entries(VIZ_COLORS)) {
    assert.equal(value, readLightToken(name), name);
  }
  const declared = new Set([...tokensCss.matchAll(/^\s*(--viz-[a-z0-9-]+)\s*:/gm)].map((match) => match[1]));
  assert.deepEqual([...declared].sort(), Object.keys(VIZ_COLORS).sort());
});

test('a colour name resolves with or without var(), and an unknown one falls back', () => {
  assert.equal(resolveFinancialsColor('--viz-series-3'), '#f57f17');
  assert.equal(resolveFinancialsColor('var(--viz-total)'), '#3179f5');
  assert.equal(resolveFinancialsColor('--fin-row-highlight'), '#e3effd');
  assert.equal(resolveFinancialsColor('--viz-series-99'), FIN_COLORS.inkMuted);
  assert.equal(resolveFinancialsColor('--nope', '#000000'), '#000000');
});

test('mixColors is color-mix in srgb', () => {
  assert.equal(mixColors('#3179f5', '#ffffff', 0.3), '#c1d7fc');
  assert.equal(mixColors('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(mixColors('#448aff', '#ffffff', 1), '#448aff');
});
