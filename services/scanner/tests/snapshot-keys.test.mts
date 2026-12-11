import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  SCANNER_ALGO_VERSION,
  scannerVolumeZoneOptionsSuffix,
  type Candle,
  type VolumeZoneOptions,
} from '../../../packages/scanner-core/src/index.ts';
import { BASE_TECHNICAL_COLUMNS } from '../src/rows.ts';
import { calculateSnapshotMetrics } from '../src/snapshot-calculation.ts';
import { AAPL_DAILY_BARS } from './fixtures/aapl-daily.ts';

/**
 * The keys a snapshot row carries, pinned to the algo version that produced them.
 *
 * This exists because of a failure mode with no error in it: a filter that is valid, well-formed,
 * and matches nobody. It has happened three times, and only one of those was a formula bug.
 *
 *  - A metric key was added without bumping `SCANNER_ALGO_VERSION` (PR #361). `enqueueStaleSeries`
 *    matches rows on the *exact* writer version, so a row already stamped current is never
 *    re-enqueued and never gains the new key. On a closed market that reaches no symbol at all, and
 *    the filter reading it returns zero rows with nothing logged anywhere.
 *  - The volume-scored S/R levels moved into the snapshot, adding `SRVS`/`SRVR` for the same
 *    reason and with the same result. Their weekly and monthly tiers (`SRVS@W`, `SRVS@M`) and
 *    scores (`SRVS.score`) were added under a bump, and the merged zones (`SRVZS`, `SRVZR`, with
 *    their `.score` and `.tiers`) under another, which is what this list is for.
 *  - An Auto Trend Line settings set lost its sweep and stayed dark for good (fixed 2026-09-14).
 *  - The merged S/R Vol zones (`SRVZS`/`SRVZR`) were added to the worker under a bump, but this
 *    fixture was not given the new writer call, so the pinned list kept describing a key set the
 *    worker no longer had. `snapshotRowKeys` therefore calls `calculateSnapshotMetrics`, the
 *    function `drainSnapshotQueue` runs for every symbol, instead of composing the calls again: a
 *    guard that does not read the writer guards nothing. Doing so exposed `SRVZOK`, written on
 *    every daily row since #468 and missing from the old composed list.
 *
 * The first two are what this test catches, and it catches them at the only moment anyone is
 * looking: the diff. Changing the writer's key set means changing this list, and the version stamp
 * below means changing it in the same commit as a version bump -- which is the thing that was
 * forgotten. The third is registry-shaped and cannot be a static list; `/coverage` reports
 * `missing` per registered settings set instead.
 *
 * Keys added without a bump, on purpose: `previous_week_close` and `previous_month_close` (Chg %
 * 1W / 1M), and `average_volume_10d_calc` in `previous_values` (Rel vol's divisor). No filter
 * matches on them in the snapshot: `rows.ts` turns them into row values, and a row without them
 * lacks Chg % 1W / 1M or keeps its stored Rel vol. Every trading daily row gains them at its next candle write (the
 * nightly sweep or the candle audit writes each new session; the session-bar pacing sooner), so a
 * bump's universe rebuild buys nothing but load.
 */
const SNAPSHOT_KEYS = {
  /**
   * The version the list below was captured at. A key set that changed without this changing is a
   * rollout that reaches no existing row; see `packages/scanner-core/src/version.ts`.
   */
  version: 'scanner-v14',
  keys: [
  'ADX', 'ADX+DI', 'ADX+DI[1]', 'ADX-DI', 'ADX-DI[1]', 'ADX[1]', 'ATLOK', 'ATR', 'ATR[1]',
  'BB.basis', 'BB.basis[1]', 'BB.basis_50', 'BB.basis_50[1]', 'BB.lower', 'BB.lower[1]',
  'BB.lower_50', 'BB.lower_50[1]', 'BB.upper', 'BB.upper[1]', 'BB.upper_50', 'BB.upper_50[1]',
  'CCI20', 'CCI20[1]',
  'Candle.3BlackCrows',
  'Candle.3WhiteSoldiers',
  'Candle.AbandonedBaby.Bearish',
  'Candle.AbandonedBaby.Bullish',
  'Candle.DarkCloudCover.Bearish',
  'Candle.Doji', 'Candle.Doji.Dragonfly',
  'Candle.Doji.Gravestone',
  'Candle.DojiStar.Bearish',
  'Candle.DojiStar.Bullish',
  'Candle.DownsideTasukiGap.Bearish',
  'Candle.Engulfing.Bearish',
  'Candle.Engulfing.Bullish',
  'Candle.EveningDojiStar.Bearish',
  'Candle.EveningStar',
  'Candle.FallingThreeMethods.Bearish',
  'Candle.FallingWindow.Bearish',
  'Candle.Hammer', 'Candle.HangingMan',
  'Candle.Harami.Bearish',
  'Candle.Harami.Bullish',
  'Candle.HaramiCross.Bearish',
  'Candle.HaramiCross.Bullish',
  'Candle.InvertedHammer',
  'Candle.Kicking.Bearish',
  'Candle.Kicking.Bullish',
  'Candle.LongShadow.Lower',
  'Candle.LongShadow.Upper',
  'Candle.Marubozu.Black',
  'Candle.Marubozu.White',
  'Candle.MorningDojiStar.Bullish',
  'Candle.MorningStar',
  'Candle.OnNeck.Bearish',
  'Candle.Piercing.Bullish', 'Candle.Ready',
  'Candle.RisingThreeMethods.Bullish',
  'Candle.RisingWindow.Bullish',
  'Candle.ShootingStar',
  'Candle.SpinningTop.Black',
  'Candle.SpinningTop.White',
  'Candle.TriStar.Bearish',
  'Candle.TriStar.Bullish',
  'Candle.TweezerBottom.Bullish',
  'Candle.TweezerTop.Bearish',
  'Candle.UpsideTasukiGap.Bullish',
  'DonchCh20.Lower', 'DonchCh20.Lower[1]', 'DonchCh20.Middle',
  'DonchCh20.Middle[1]', 'DonchCh20.Upper', 'DonchCh20.Upper[1]', 'EMA10', 'EMA100',
  'EMA100[1]', 'EMA10[1]', 'EMA12', 'EMA120', 'EMA120[1]', 'EMA12[1]', 'EMA13', 'EMA13[1]',
  'EMA14', 'EMA144', 'EMA144[1]', 'EMA14[1]', 'EMA15', 'EMA150', 'EMA150[1]', 'EMA15[1]',
  'EMA2', 'EMA20', 'EMA200', 'EMA200[1]', 'EMA20[1]', 'EMA21', 'EMA21[1]', 'EMA25', 'EMA250',
  'EMA250[1]', 'EMA25[1]', 'EMA26', 'EMA26[1]', 'EMA2[1]', 'EMA3', 'EMA30', 'EMA300',
  'EMA300[1]', 'EMA30[1]', 'EMA34', 'EMA34[1]', 'EMA3[1]', 'EMA40', 'EMA40[1]', 'EMA5', 'EMA50',
  'EMA50[1]', 'EMA55', 'EMA55[1]', 'EMA5[1]', 'EMA6', 'EMA60', 'EMA60[1]', 'EMA6[1]', 'EMA7',
  'EMA75', 'EMA75[1]', 'EMA7[1]', 'EMA8', 'EMA89', 'EMA89[1]', 'EMA8[1]', 'EMA9', 'EMA9[1]',
  'FROMLISTING',
  'High.1M', 'High.3M', 'High.52W', 'High.6M', 'High.All', 'HullMA20', 'HullMA200', 'HullMA200[1]',
  'HullMA20[1]', 'HullMA9', 'HullMA9[1]', 'Ichimoku.BLine', 'Ichimoku.BLine[1]',
  'Ichimoku.CLine', 'Ichimoku.CLine[1]', 'Ichimoku.Lead1', 'Ichimoku.Lead1[1]',
  'Ichimoku.Lead2', 'Ichimoku.Lead2[1]', 'KltChnl.basis', 'KltChnl.basis[1]', 'KltChnl.lower',
  'KltChnl.lower[1]', 'KltChnl.upper', 'KltChnl.upper[1]', 'Low.1M', 'Low.3M', 'Low.52W',
  'Low.6M', 'Low.All', 'MACD.hist', 'MACD.hist[1]', 'MACD.macd', 'MACD.macd[1]', 'MACD.signal',
  'MACD.signal[1]', 'MPD', 'MoneyFlow', 'MoneyFlow[1]', 'P.SAR', 'P.SAR[1]', 'Perf.1M',
  'Perf.3M', 'Perf.6M', 'Perf.W', 'Perf.Y', 'Perf.YTD', 'RSI', 'RSI10', 'RSI10[1]', 'RSI2',
  'RSI20', 'RSI20[1]', 'RSI21', 'RSI21[1]', 'RSI2[1]', 'RSI3', 'RSI30', 'RSI30[1]', 'RSI3[1]',
  'RSI4', 'RSI4[1]', 'RSI5', 'RSI5[1]', 'RSI7', 'RSI7[1]', 'RSI9', 'RSI9[1]', 'RSI[1]', 'SMA10',
  'SMA100', 'SMA100[1]', 'SMA10[1]', 'SMA12', 'SMA120', 'SMA120[1]', 'SMA12[1]', 'SMA13',
  'SMA13[1]', 'SMA14', 'SMA144', 'SMA144[1]', 'SMA14[1]', 'SMA15', 'SMA150', 'SMA150[1]',
  'SMA15[1]', 'SMA2', 'SMA20', 'SMA200', 'SMA200[1]', 'SMA20[1]', 'SMA21', 'SMA21[1]', 'SMA25',
  'SMA250', 'SMA250[1]', 'SMA25[1]', 'SMA26', 'SMA26[1]', 'SMA2[1]', 'SMA3', 'SMA30', 'SMA300',
  'SMA300[1]', 'SMA30[1]', 'SMA34', 'SMA34[1]', 'SMA3[1]', 'SMA40', 'SMA40[1]', 'SMA5', 'SMA50',
  'SMA50[1]', 'SMA55', 'SMA55[1]', 'SMA5[1]', 'SMA6', 'SMA60', 'SMA60[1]', 'SMA6[1]', 'SMA7',
  'SMA75', 'SMA75[1]', 'SMA7[1]', 'SMA8', 'SMA89', 'SMA89[1]', 'SMA8[1]', 'SMA9', 'SMA9[1]',
  'SNRR@34', 'SNRR@34|1M', 'SNRR@34|1W', 'SNRS@34', 'SNRS@34|1M', 'SNRS@34|1W', 'SRVR',
  'SRVR.score', 'SRVR.score@M', 'SRVR.score@W', 'SRVR@M', 'SRVR@W', 'SRVS', 'SRVS.score',
  'SRVS.score@M', 'SRVS.score@W', 'SRVS@M', 'SRVS@W', 'SRVZOK', 'SRVZR', 'SRVZR.score',
  'SRVZR.tiers', 'SRVZS', 'SRVZS.score', 'SRVZS.tiers',
  'STA', 'STD', 'Stoch.D', 'Stoch.D[1]', 'Stoch.D_14_1_3', 'Stoch.D_14_1_3[1]', 'Stoch.D_5_3_3',
  'Stoch.D_5_3_3[1]', 'Stoch.D_6_3_3', 'Stoch.D_6_3_3[1]', 'Stoch.D_8_3_3', 'Stoch.D_8_3_3[1]',
  'Stoch.K', 'Stoch.K[1]', 'Stoch.K_14_1_3', 'Stoch.K_14_1_3[1]', 'Stoch.K_5_3_3',
  'Stoch.K_5_3_3[1]', 'Stoch.K_6_3_3', 'Stoch.K_6_3_3[1]', 'Stoch.K_8_3_3', 'Stoch.K_8_3_3[1]',
  'Stoch.RSI.D', 'Stoch.RSI.D[1]', 'Stoch.RSI.K', 'Stoch.RSI.K[1]', 'VWAP',
  'VWAP.sd', 'VWAP.sd@100Y', 'VWAP.sd@100Y[1]', 'VWAP.sd@10Y', 'VWAP.sd@10Y[1]', 'VWAP.sd@M',
  'VWAP.sd@M[1]', 'VWAP.sd@Q', 'VWAP.sd@Q[1]', 'VWAP.sd@W', 'VWAP.sd@W[1]', 'VWAP.sd@Y',
  'VWAP.sd@Y[1]', 'VWAP.sd[1]', 'VWAP@100Y', 'VWAP@100Y[1]', 'VWAP@10Y', 'VWAP@10Y[1]', 'VWAP@M',
  'VWAP@M[1]', 'VWAP@Q', 'VWAP@Q[1]', 'VWAP@W', 'VWAP@W[1]', 'VWAP@Y', 'VWAP@Y[1]', 'VWAPOK',
  'VWAP[1]', 'VWMA', 'VWMA[1]', 'Volatility.D', 'average_volume_10d_calc', 'average_volume_10d_calc[1]',
  'average_volume_30d_calc', 'change',
  'change_abs', 'change_from_open', 'close', 'close[1]', 'gap', 'high', 'high[1]', 'low',
  'low[1]', 'open', 'open[1]', 'previous_month_close', 'previous_week_close',
  'relative_volume_10d_calc', 'volume', 'volume[1]'
  ],
} as const;

/**
 * A long, deterministic series, because a key is only written when there is enough history to
 * compute it -- the deepest window here is 300 bars and the extremes span a year. Real bars are
 * tiled with a slow drift rather than invented, so pivots, ranges and volumes stay well formed and
 * every conditional key is actually reached. The drift is one full cycle, up and back down, so
 * the last close sits inside the range of the years before it: the monthly S/R Vol tier is only
 * written on a side that has a level there, and a series ending at its own high has no monthly
 * resistance to write. The values are never asserted; only which keys exist.
 */
const DAY = 86_400_000;

const syntheticDailySeries = (bars: number): Candle[] =>
  Array.from({ length: bars }, (_, index) => {
    const bar = AAPL_DAILY_BARS[index % AAPL_DAILY_BARS.length];
    const drift = 1 + 0.2 * Math.sin((index / bars) * Math.PI * 2);
    return {
      time: AAPL_DAILY_BARS[0][0] + index * DAY,
      open: bar[1] * drift,
      high: bar[2] * drift,
      low: bar[3] * drift,
      close: bar[4] * drift,
      volume: bar[5],
    };
  });

/**
 * Every key one daily stock row carries, from the same `calculateSnapshotMetrics` call the drain
 * makes: the default snapshot window, the full-history extremes, the shipped trend-line set, and
 * no registered study. Previous-bar values are named the way a filter names them (`SMA50[1]`),
 * because that is the key space `parseTechnicalColumn` resolves against `previous_values`.
 */
const snapshotRowKeys = (
  candles: Candle[],
  zoneSets: readonly VolumeZoneOptions[] = [],
  earningsTime?: number,
): string[] => {
  const metrics = calculateSnapshotMetrics({
    candles,
    venue: 'stocks',
    interval: '1d',
    // `SCANNER_SNAPSHOT_BARS`' default.
    metricBars: 1_000,
    extremes: {
      high: Math.max(...candles.map((candle) => candle.high)),
      low: Math.min(...candles.map((candle) => candle.low)),
    },
    usSession: false,
    // The daily path: a complete history, so every calendar anchor is reachable. Earnings is
    // written only for a stock whose release date is known, which is why it is not in the pinned
    // set.
    isCompleteVwapHistory: true,
    earningsTime,
    trendlineOptions: [AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS],
    volumeZoneOptions: [...zoneSets],
    studies: [],
  });
  assert.ok(metrics, 'the synthetic series must be long enough to describe');
  return [
    ...Object.keys(metrics.values),
    ...Object.keys(metrics.previousValues).map((key) => `${key}[1]`),
  ].sort();
};

/**
 * The trend-line level, cross, touch and candidate keys are deliberately not pinned: whether a
 * line exists on a given series is geometry the maths is tuned against its own benchmarks
 * (`npm run test:indicators`), and pinning it here would make this a second, accidental gate on
 * that tuning. `ATLOK`, the ready marker, is unconditional and is pinned -- it is written whenever
 * the geometry ran at all, which is the part that must not silently stop.
 */
const GEOMETRY_CONDITIONAL = /^ATL(?!OK$)/;

/**
 * A registered S/R Vol geometry's keys, which are conditional in a stronger sense than the
 * trend-line ones: no row carries them at all unless a scan has registered that geometry.
 *
 * The `@` is load-bearing. The shipped geometry's keys are the bare `SRVZS`/`SRVZR` family and
 * stay pinned above, which is exactly what lets an adjustable geometry ship without an algo
 * version bump -- the pinned key set does not move, so `enqueueStaleSeries` is not the mechanism
 * that has to deliver it. A sweep is.
 */
const ZONE_GEOMETRY_CONDITIONAL = /^SRVZ(?:R|S|OK)@/;

/** The geometry `/scanner` pre-fills a new zone filter with; see scanner-volume-zone-editor.ts. */
const SCANNER_ZONE_GEOMETRY: VolumeZoneOptions = {
  pivotBars: 20,
  maxLevels: 8,
  minScore: 2,
  lookbackBars: 300,
  fibWeightPercent: 30,
  mergePercent: 3.31,
};

test('the snapshot writer emits exactly the pinned key set', () => {
  const keys = snapshotRowKeys(syntheticDailySeries(1_200)).filter(
    (key) => !GEOMETRY_CONDITIONAL.test(key),
  );
  assert.deepEqual(
    keys,
    [...SNAPSHOT_KEYS.keys],
    'The snapshot writer\'s key set changed. If that was intended, bump SCANNER_ALGO_VERSION, ' +
      'list the previous version in scannerCompatibleAlgoVersions, and update SNAPSHOT_KEYS here ' +
      '(both the list and the version). Without the bump, enqueueStaleSeries never re-enqueues a ' +
      'row already stamped current, so no existing symbol ever gains the key and every filter ' +
      'reading it matches nobody, with no error anywhere.',
  );
});

test('a registered zone geometry adds its own keys and never the pinned ones', () => {
  const candles = syntheticDailySeries(1_200);
  const withGeometry = snapshotRowKeys(candles, [SCANNER_ZONE_GEOMETRY]);
  const suffix = scannerVolumeZoneOptionsSuffix(SCANNER_ZONE_GEOMETRY);
  assert.equal(suffix, '@20:8:2:300:30:3.31', 'the signature is the dialog order, colon-joined');

  // The marker is what tells a scan "searched, nothing here" apart from "not computed yet", so it
  // has to be written for a geometry that found no zone as much as for one that did.
  assert.ok(
    withGeometry.includes(`SRVZOK${suffix}`),
    'a registered geometry must write its ready marker on every row the writer touches',
  );
  // The bare `SRVZOK` is not the shipped geometry's filter marker -- a scan never asks for one
  // (`scannerVolumeZoneReadyColumn` returns null for it). It is the daily row's "zones were
  // calculated" flag the data-quality audit reads, written on every daily row since #468 and pinned
  // above. It must not depend on which geometries are registered.
  assert.ok(withGeometry.includes('SRVZOK') && snapshotRowKeys(candles).includes('SRVZOK'));

  // Everything the geometry adds is suffixed, so the pinned set is untouched by its presence.
  assert.deepEqual(
    withGeometry.filter((key) => !ZONE_GEOMETRY_CONDITIONAL.test(key)),
    snapshotRowKeys(candles),
    'registering a zone geometry changed a key outside its own signature',
  );
});

test('a known earnings release adds the Earnings keys and changes nothing else', () => {
  const candles = syntheticDailySeries(1_200);
  // Mid-series, so the report bar and the bar after it both lie inside the tail.
  const earningsTime = candles[1_000].time;
  const withEarnings = snapshotRowKeys(candles, [], earningsTime);
  assert.deepEqual(
    withEarnings.filter((key) => /^VWAP(?:\.sd)?@E/.test(key)),
    ['VWAP.sd@E', 'VWAP.sd@E[1]', 'VWAP@E', 'VWAP@E[1]'],
  );
  assert.deepEqual(
    withEarnings.filter((key) => !/^VWAP(?:\.sd)?@E/.test(key)),
    snapshotRowKeys(candles),
    'an earnings date changed a key outside the Earnings anchor',
  );
});

test('a key-set change is carried by a version bump, in the same commit', () => {
  assert.equal(
    SCANNER_ALGO_VERSION,
    SNAPSHOT_KEYS.version,
    'SCANNER_ALGO_VERSION moved without SNAPSHOT_KEYS.version following it. Re-capture the key ' +
      'set above against the new version so the two can never drift apart -- that pairing is the ' +
      'whole mechanism, and it is what was missing when a shipped filter matched nobody.',
  );
});

test('every column read on every row is a column the writer actually writes', () => {
  // `BASE_TECHNICAL_COLUMNS` is read for all rows regardless of the query, so a name in it that
  // the writer does not emit is not a slow rollout -- it is a column that is empty forever.
  const written = new Set(snapshotRowKeys(syntheticDailySeries(1_200)));
  const unwritten = BASE_TECHNICAL_COLUMNS.filter((column) => !written.has(column));
  assert.deepEqual(
    unwritten,
    [],
    'These columns are read off every snapshot row but nothing writes them, so the filters and ' +
      'table cells reading them are permanently empty.',
  );
});

test('the Chg % 1W / 1M references are written on daily rows only', () => {
  const request = {
    candles: syntheticDailySeries(400),
    venue: 'stocks' as const,
    metricBars: 1_000,
    usSession: false,
    isCompleteVwapHistory: true,
    trendlineOptions: [AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS],
    volumeZoneOptions: [],
    studies: [],
  };
  const daily = calculateSnapshotMetrics({ ...request, interval: '1d' })!;
  assert.equal(typeof daily.values.previous_week_close, 'number');
  assert.equal(typeof daily.values.previous_month_close, 'number');
  for (const interval of ['1w', '1M', '1h'] as const) {
    const other = calculateSnapshotMetrics({ ...request, interval })!;
    assert.ok(!('previous_week_close' in other.values), interval);
    assert.ok(!('previous_month_close' in other.values), interval);
  }
});
