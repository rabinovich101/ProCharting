import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeSessionVolumeProfiles,
  createSessionKeyResolver,
  findSessionVolumeProfileRowIndex,
  type SessionVolumeProfileBar,
} from '../lib/sessionVolumeProfile.ts';

const utcKey = createSessionKeyResolver('Etc/UTC');
const HOUR = 3_600_000;

const bar = (
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number
): SessionVolumeProfileBar => ({ time, open, high, low, close, volume });

/**
 * BINANCE:BTCUSDT 1h klines for 2026-09-21 UTC — the session TradingView rendered in the
 * reference recording. Every expectation below was read back off that render pixel by pixel
 * (24 row bands at x=1044..1170), so this fixture is what pins our profile to TradingView's.
 */
const BTCUSDT_2026_09_21: SessionVolumeProfileBar[] = [
  bar(1789948800000, 81178.01, 81849.15, 81178.01, 81607.72, 855.46281),
  bar(1789952400000, 81607.72, 82100.0, 80850.22, 80996.97, 1183.18776),
  bar(1789956000000, 80996.98, 81514.01, 80952.35, 81310.61, 488.74903),
  bar(1789959600000, 81310.61, 81576.01, 81250.0, 81425.23, 378.81841),
  bar(1789963200000, 81425.24, 81509.25, 81228.15, 81400.01, 436.96949),
  bar(1789966800000, 81400.0, 81792.01, 81302.05, 81550.0, 458.38404),
  bar(1789970400000, 81550.01, 81878.98, 81400.0, 81639.9, 532.02348),
  bar(1789974000000, 81639.91, 81725.74, 81458.42, 81720.01, 624.88244),
  bar(1789977600000, 81720.01, 84174.1, 81720.0, 83760.0, 4553.74746),
  bar(1789981200000, 83760.0, 85299.87, 83700.0, 84653.71, 3826.57309),
  bar(1789984800000, 84653.7, 84816.42, 84130.21, 84441.77, 1696.63605),
  bar(1789988400000, 84441.77, 84917.36, 84392.41, 84887.19, 1151.00512),
  bar(1789992000000, 84887.19, 85473.68, 84820.0, 85323.0, 2004.93408),
  bar(1789995600000, 85323.0, 85845.27, 84778.0, 85466.34, 2331.00479),
  bar(1789999200000, 85466.35, 86125.0, 85050.0, 85844.14, 2395.21576),
  bar(1790002800000, 85844.13, 86344.7, 85799.99, 85927.71, 1968.31466),
  bar(1790006400000, 85927.71, 86103.73, 85607.42, 85961.91, 1192.70075),
  bar(1790010000000, 85961.91, 86108.0, 85667.5, 85897.21, 651.02583),
  bar(1790013600000, 85897.2, 86071.19, 85800.0, 86051.75, 748.46369),
  bar(1790017200000, 86051.75, 86895.7, 85980.76, 86490.11, 1357.8892),
  bar(1790020800000, 86490.11, 87395.67, 86490.11, 87001.68, 1271.53725),
  bar(1790024400000, 87001.68, 87001.68, 86537.53, 86588.29, 569.97751),
  bar(1790028000000, 86588.29, 86758.01, 86295.78, 86453.74, 657.63026),
  bar(1790031600000, 86453.73, 86697.52, 86364.05, 86620.0, 628.04576),
];

/** Row bar lengths measured off the recording, session high first, scaled so the POC is 124px. */
const MEASURED_ROW_PIXELS_HIGH_FIRST = [
  14, 24, 58, 56, 73, 124, 64, 81, 90, 84, 71, 52, 43, 32, 18, 18, 18, 18, 18, 24, 50, 76, 47, 14,
];

test('one profile per session, cut on the exchange calendar day', () => {
  const bars = [
    bar(Date.UTC(2026, 8, 21, 22), 100, 101, 99, 100, 10),
    bar(Date.UTC(2026, 8, 21, 23), 100, 101, 99, 100, 10),
    bar(Date.UTC(2026, 8, 22, 0), 100, 101, 99, 100, 10),
  ];
  const profiles = computeSessionVolumeProfiles(bars, utcKey);

  assert.equal(profiles.length, 2);
  assert.deepEqual(
    profiles.map((profile) => profile.key),
    ['2026-09-21', '2026-09-22']
  );
  assert.equal(profiles[0]!.totalVolume, 20);
  assert.equal(profiles[1]!.totalVolume, 10);
});

test('a New York session splits a day later than a UTC one', () => {
  // 2026-09-21T02:00Z is still 2026-09-20 in New York.
  const bars = [bar(Date.UTC(2026, 8, 21, 2), 100, 101, 99, 100, 10)];

  assert.equal(computeSessionVolumeProfiles(bars, utcKey)[0]!.key, '2026-09-21');
  assert.equal(
    computeSessionVolumeProfiles(bars, createSessionKeyResolver('America/New_York'))[0]!.key,
    '2026-09-20'
  );
});

test('rows split the session range into 24 equal price bands', () => {
  const bars = [bar(0, 100, 124, 100, 120, 24), bar(HOUR, 120, 124, 100, 110, 24)];
  const [profile] = computeSessionVolumeProfiles(bars, utcKey);

  assert.ok(profile);
  assert.equal(profile.rows.length, 24);
  assert.equal(profile.low, 100);
  assert.equal(profile.high, 124);
  assert.equal(profile.rowSize, 1);
  assert.equal(profile.rows[0]!.priceLow, 100);
  assert.equal(profile.rows[23]!.priceHigh, 124);
});

test('a bar spreads its volume across the rows its high-low touches', () => {
  // One bar covering the lower half of the session leaves the upper half empty and fills the
  // lower half evenly — the flat plateau the reference render shows for a single source bar.
  const bars = [bar(0, 100, 148, 100, 148, 48), bar(HOUR, 100, 124, 100, 124, 24)];
  const [profile] = computeSessionVolumeProfiles(bars, utcKey);

  assert.ok(profile);
  const totals = profile.rows.map((row) => row.totalVolume);
  const lower = totals.slice(0, 12);
  const upper = totals.slice(12);

  lower.forEach((value) => assert.ok(Math.abs(value - 4) < 1e-9, `lower row ${value} != 4`));
  upper.forEach((value) => assert.ok(Math.abs(value - 2) < 1e-9, `upper row ${value} != 2`));
});

test('a source bar sends its whole volume to one side by close against open', () => {
  const up = computeSessionVolumeProfiles([bar(0, 100, 110, 100, 105, 50)], utcKey)[0]!;
  assert.equal(up.upVolume, 50);
  assert.equal(up.downVolume, 0);

  const down = computeSessionVolumeProfiles([bar(0, 105, 110, 100, 100, 50)], utcKey)[0]!;
  assert.equal(down.upVolume, 0);
  assert.equal(down.downVolume, 50);

  // An unchanged close counts as up, matching TradingView's documented `close >= open`.
  const flat = computeSessionVolumeProfiles([bar(0, 100, 110, 100, 100, 50)], utcKey)[0]!;
  assert.equal(flat.upVolume, 50);
});

test('a zero-range bar lands wholly in the row holding its price', () => {
  const bars = [bar(0, 100, 124, 100, 124, 24), bar(HOUR, 110, 110, 110, 110, 100)];
  const [profile] = computeSessionVolumeProfiles(bars, utcKey);

  assert.ok(profile);
  assert.equal(profile.rows[10]!.totalVolume, 101);
});

test('the value area stops before it would pass the target, so it never covers more', () => {
  const [profile] = computeSessionVolumeProfiles(BTCUSDT_2026_09_21, utcKey);
  assert.ok(profile);

  const covered = profile.rows
    .slice(profile.valueAreaLowIndex, profile.valueAreaHighIndex + 1)
    .reduce((sum, row) => sum + row.totalVolume, 0);

  assert.ok(covered / profile.totalVolume <= 0.7);
  assert.ok(covered / profile.totalVolume > 0.6);
});

test('the reference session reproduces the rows TradingView rendered', () => {
  const [profile] = computeSessionVolumeProfiles(BTCUSDT_2026_09_21, utcKey);
  assert.ok(profile);

  // The recording shows the session high first; our rows ascend, so compare reversed.
  const highFirst = [...profile.rows].reverse();
  const scale = 124 / profile.maxRowVolume;

  // The reference is a compressed screen recording downscaled from a retina capture, so a row
  // edge can land a pixel or two out. The per-row bound catches a wrong shape; the mean bound
  // catches a wrong model, which would bias every row rather than blur one edge.
  const errors = highFirst.map((row, index) =>
    Math.abs(row.totalVolume * scale - MEASURED_ROW_PIXELS_HIGH_FIRST[index]!)
  );
  errors.forEach((error, index) => {
    assert.ok(error <= 3, `row ${index} is ${error.toFixed(1)}px off the reference render`);
  });
  const meanError = errors.reduce((sum, error) => sum + error, 0) / errors.length;
  assert.ok(meanError < 1, `mean row error ${meanError.toFixed(2)}px should stay under 1px`);

  // Point of control and value area, read off the saturated band in the same render.
  assert.equal(profile.rows.length - 1 - profile.pocIndex, 5);
  assert.equal(profile.rows.length - 1 - profile.valueAreaHighIndex, 2);
  assert.equal(profile.rows.length - 1 - profile.valueAreaLowIndex, 12);
});

test('a session with no volume produces no profile', () => {
  assert.deepEqual(computeSessionVolumeProfiles([bar(0, 100, 110, 100, 105, 0)], utcKey), []);
  assert.deepEqual(computeSessionVolumeProfiles([], utcKey), []);
});

test('a bar carrying a non-finite field is skipped rather than poisoning the session', () => {
  const bars = [bar(0, 100, Number.NaN, 100, 105, 50), bar(HOUR, 100, 110, 100, 105, 50)];
  const [profile] = computeSessionVolumeProfiles(bars, utcKey);

  assert.ok(profile);
  assert.equal(profile.totalVolume, 50);
  assert.equal(profile.high, 110);
});

test('a flat session still yields rows rather than dividing by zero', () => {
  const [profile] = computeSessionVolumeProfiles([bar(0, 100, 100, 100, 100, 50)], utcKey);

  assert.ok(profile);
  assert.ok(profile.rowSize > 0);
  assert.equal(profile.totalVolume, 50);
});

test('the legend row lookup maps a price onto its row and rejects prices outside', () => {
  const bars = [bar(0, 100, 124, 100, 120, 24)];
  const [profile] = computeSessionVolumeProfiles(bars, utcKey);

  assert.ok(profile);
  assert.equal(findSessionVolumeProfileRowIndex(profile, 100), 0);
  assert.equal(findSessionVolumeProfileRowIndex(profile, 110.5), 10);
  assert.equal(findSessionVolumeProfileRowIndex(profile, 124), 23);
  assert.equal(findSessionVolumeProfileRowIndex(profile, 99), null);
  assert.equal(findSessionVolumeProfileRowIndex(profile, 125), null);
  assert.equal(findSessionVolumeProfileRowIndex(profile, Number.NaN), null);
});

test('an unknown time zone falls back to UTC instead of throwing', () => {
  const resolve = createSessionKeyResolver('Not/AZone');
  assert.equal(resolve(Date.UTC(2026, 8, 21, 12)), '2026-09-21');
});
