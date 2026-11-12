import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DRAWING_STATS_CARD_COLORS } from '../features/chart/lib/drawing-stats.ts';
import { AXIS_BADGE_HEIGHT } from '../features/chart/lib/painters/axis-badge.ts';
import { EARNINGS_MARKER_COLORS } from '../features/chart/lib/painters/earnings.ts';
import { PALETTES } from '../features/chart/lib/palettes.ts';
import { LAST_PRICE_TEXT_COLOR, PRICE_AXIS_TEXT_INSET, PRICE_SCALE_TEXT_COLORS } from '../features/chart/lib/price-axis.ts';

/**
 * `design/tokens.css` carries nine `--chart-*` tokens the app never reads, because CSS
 * custom properties cannot reach a canvas — the chart paints from the TypeScript constants
 * below instead. The gallery needs them as CSS to draw the same chrome in HTML, so the two
 * are a deliberate mirror rather than a fork.
 *
 * Nothing enforced that mirror until this file. Without it the gallery can drift from what
 * the chart actually paints and every visual check still passes, because each side is
 * internally consistent and no one compares them.
 *
 * A failure here is not "the test is stale": one of the two sides moved, and the fix is to
 * decide which is right and move the other to match.
 */

const TOKENS_PATH = fileURLToPath(new URL('../../../design/tokens.css', import.meta.url));
const tokensCss = readFileSync(TOKENS_PATH, 'utf8');

/**
 * Reads a token's value. `occurrence` picks between the theme blocks in source order —
 * `design/tokens.css` declares the dark values first and overrides them in the light block,
 * so 1 is dark and 2 is light for any token that is themed.
 */
const readToken = (name: string, occurrence = 1) => {
  const matches = [...tokensCss.matchAll(new RegExp(`^\\s*--${name}\\s*:\\s*([^;]+);`, 'gm'))];
  assert.ok(
    matches.length >= occurrence,
    `design/tokens.css declares --${name} ${matches.length} time(s), expected at least ${occurrence}`
  );
  return matches[occurrence - 1]![1]!.trim();
};

/** Hex casing is not meaningful — `#B8B8B8` and `#b8b8b8` are the same colour. */
const sameColour = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

const assertColour = (token: string, occurrence: number, actual: string, source: string) => {
  const declared = readToken(token, occurrence);
  assert.ok(
    sameColour(declared, actual),
    `--${token} is ${declared} in design/tokens.css but ${actual} in ${source}`
  );
};

// ---- canvas bull/bear -------------------------------------------------------------
// One pair for both themes, on purpose: traders read those two colours as up/down.
assertColour('chart-bull', 1, PALETTES.dark.green, 'PALETTES.dark.green');
assertColour('chart-bear', 1, PALETTES.dark.red, 'PALETTES.dark.red');
assert.equal(PALETTES.light.green, PALETTES.dark.green, 'the bull colour must not be themed');
assert.equal(PALETTES.light.red, PALETTES.dark.red, 'the bear colour must not be themed');

// ---- price/time axis skin ---------------------------------------------------------
assertColour('chart-axis-bg', 1, PALETTES.dark.axisBg, 'PALETTES.dark.axisBg');
assertColour('chart-axis-bg', 2, PALETTES.light.axisBg, 'PALETTES.light.axisBg');
assertColour('chart-axis-ink', 1, PRICE_SCALE_TEXT_COLORS.dark, 'PRICE_SCALE_TEXT_COLORS.dark');
assertColour('chart-axis-ink', 2, PRICE_SCALE_TEXT_COLORS.light, 'PRICE_SCALE_TEXT_COLORS.light');

// Ink on both saturated fills, in both themes — so it is declared once and never overridden.
assertColour('chart-badge-ink', 1, LAST_PRICE_TEXT_COLOR, 'LAST_PRICE_TEXT_COLOR');

// ---- trend-line / info-line stats card ---------------------------------------------
assertColour('chart-drawing-stats-bg', 1, DRAWING_STATS_CARD_COLORS.dark.background, 'DRAWING_STATS_CARD_COLORS.dark.background');
assertColour('chart-drawing-stats-bg', 2, DRAWING_STATS_CARD_COLORS.light.background, 'DRAWING_STATS_CARD_COLORS.light.background');
assertColour('chart-drawing-stats-ink', 1, DRAWING_STATS_CARD_COLORS.dark.ink, 'DRAWING_STATS_CARD_COLORS.dark.ink');
assertColour('chart-drawing-stats-ink', 2, DRAWING_STATS_CARD_COLORS.light.ink, 'DRAWING_STATS_CARD_COLORS.light.ink');

// ---- earnings markers --------------------------------------------------------------
// The upcoming report's magenta in both themes, a quarter without an estimate in the Financials
// view's muted ink, and the plot colour a marker fills with.
assertColour('chart-earnings-upcoming', 1, EARNINGS_MARKER_COLORS.upcoming, 'EARNINGS_MARKER_COLORS.upcoming');
assertColour('fin-ink-muted', 1, EARNINGS_MARKER_COLORS.neutral.dark, 'EARNINGS_MARKER_COLORS.neutral.dark');
assertColour('fin-ink-muted', 2, EARNINGS_MARKER_COLORS.neutral.light, 'EARNINGS_MARKER_COLORS.neutral.light');
assertColour('chart-canvas-bottom', 1, PALETTES.dark.canvasBottom, 'PALETTES.dark.canvasBottom');
assertColour('chart-canvas-bottom', 2, PALETTES.light.canvasBottom, 'PALETTES.light.canvasBottom');

// ---- extended-hours shading ----------------------------------------------------------
// TradingView's pre-market orange and post-market blue at 8%, the same in both themes.
assertColour('chart-session-pre', 1, PALETTES.dark.sessionPreMarket, 'PALETTES.dark.sessionPreMarket');
assertColour('chart-session-post', 1, PALETTES.dark.sessionPostMarket, 'PALETTES.dark.sessionPostMarket');
assert.equal(PALETTES.light.sessionPreMarket, PALETTES.dark.sessionPreMarket, 'the pre-market band must not be themed');
assert.equal(PALETTES.light.sessionPostMarket, PALETTES.dark.sessionPostMarket, 'the post-market band must not be themed');

// ---- badge geometry ---------------------------------------------------------------
assert.equal(
  readToken('chart-axis-badge-height'),
  `${AXIS_BADGE_HEIGHT}px`,
  'the gallery badge band and AXIS_BADGE_HEIGHT must be the same height'
);
assert.equal(
  readToken('chart-axis-badge-inset'),
  `${PRICE_AXIS_TEXT_INSET}px`,
  'the gallery badge inset and PRICE_AXIS_TEXT_INSET must be the same inset'
);

// ---- no custom property is referenced without being declared -----------------------
/**
 * `var(--nope)` with no fallback is *invalid at computed-value time*: the declaration is
 * dropped and an inherited property like `color` silently falls back to `inherit`. It
 * therefore fails without an error, without a visual break, and without anything in the
 * build noticing — `--text-bright` was referenced six times for months and happened to
 * inherit the colour it meant, so nothing looked wrong until the token was searched for.
 *
 * A `var()` that supplies a fallback is fine and is not checked; only bare references have
 * to name a property this stylesheet actually declares.
 */
const globalsCss = readFileSync(
  fileURLToPath(new URL('../app/globals.css', import.meta.url)),
  'utf8'
);
const declaredProperties = new Set(
  [...globalsCss.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)].map((match) => match[1]!)
);
const bareReferences = [...globalsCss.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g)]
  .filter((match) => !match[2])
  .map((match) => match[1]!);
const undeclaredReferences = [...new Set(bareReferences)]
  .filter((name) => !declaredProperties.has(name))
  .sort();

assert.ok(globalsCss.length > 1_000, 'app/globals.css did not load');
assert.ok(bareReferences.length > 50, 'no bare var() references found — the scan is broken');
assert.deepEqual(
  undeclaredReferences,
  [],
  `app/globals.css references custom properties it never declares: ${undeclaredReferences.join(', ')}`
);

// ---- Financials palette mirror ----------------------------------------------------
/**
 * The Financials view reads `--fin-*` and `--viz-*` from `.chart-terminal`, and the gallery
 * draws it from `design/tokens.css`. Both declare a dark block, then a light block that
 * re-declares only what changes, so the n-th declaration of a token is the same theme on
 * both sides. A value that differs means one side moved without the other.
 */
const readDeclarations = (css: string, name: string) =>
  [...css.matchAll(new RegExp(`^\\s*--${name}\\s*:\\s*([^;]+);`, 'gm'))].map((match) =>
    match[1]!.trim().toLowerCase(),
  );
const financialsTokenNames = [
  ...new Set(
    [...tokensCss.matchAll(/^\s*--((?:fin|viz)-[a-z0-9-]+)\s*:/gm)].map((match) => match[1]!),
  ),
];
assert.ok(financialsTokenNames.length >= 45, 'design/tokens.css lost its --fin-*/--viz-* tokens');
for (const name of [...financialsTokenNames, 'type-title-sm-size', 'type-title-sm-weight']) {
  assert.deepEqual(
    readDeclarations(globalsCss, name),
    readDeclarations(tokensCss, name),
    `--${name} differs between design/tokens.css and app/globals.css`,
  );
}

// ---- the gate on the gate ---------------------------------------------------------
// Every assertion above passes vacuously if the file failed to load, so prove it did.
assert.ok(tokensCss.length > 1_000, 'design/tokens.css did not load');
assert.ok(
  readToken('chart-axis-bg', 2) !== readToken('chart-axis-bg', 1),
  'the light block must actually override --chart-axis-bg, or occurrence 2 is not the light theme'
);

console.log(
  `design token parity: 11 canvas-chrome tokens match the app constants; ${bareReferences.length} bare var() references all declared`
);
