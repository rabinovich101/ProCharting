import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  getAutomaticTrendLineMinimumLookbackBars,
} from '../../../packages/scanner-core/src/indicators.ts';
import {
  SCANNER_TRENDLINE_DEFAULT_OPTIONS,
  TRENDLINE_SETTING_FIELDS,
  TRENDLINE_SIDES,
  hasCustomTrendlineOptions,
  isCustomTrendlineGeometry,
  showsCustomTrendlineGeometry,
  trendlineDraftErrors,
  trendlineDraftFromFilter,
  trendlineFilterFromDraft,
  trendlineFilterSummary,
  trendlineOptionDraft,
} from '../features/scanner/lib/scanner-trendline-editor.ts';
import type { ScannerFieldFilter } from '../lib/scanner.ts';

const nearFilter: ScannerFieldFilter = {
  field: 'trendlineSupportDistance',
  operator: 'near',
  value: '1',
  timeframe: '1D',
};

test('default geometry remains implicit while partial custom settings survive reopen', () => {
  assert.deepEqual(trendlineFilterFromDraft(trendlineDraftFromFilter(nearFilter)), nearFilter);
  const custom: ScannerFieldFilter = {
    ...nearFilter,
    trendlineOptions: { pivotBars: 8, lookbackBars: 900, minLengthBars: 20, maxLengthBars: 100 },
  };
  const draft = trendlineDraftFromFilter(custom);
  const applied = trendlineFilterFromDraft(draft);
  assert.ok(applied);
  assert.deepEqual(applied.trendlineOptions, {
    ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
    ...custom.trendlineOptions,
  });
  assert.equal(hasCustomTrendlineOptions(applied), true);
  assert.deepEqual(trendlineDraftFromFilter(applied), draft);
  assert.equal(custom.trendlineOptions?.minTouches, undefined);
});

test('incomplete and out-of-range geometry stays invalid without changing typed text', () => {
  const draft = trendlineDraftFromFilter(nearFilter);
  for (const [key, value] of [
    ['pivotBars', ''],
    ['pivotBars', '2.5'],
    ['pivotBars', '21'],
    ['lookbackBars', '50001'],
    ['minTouches', '9'],
    ['maxLinesPerSide', '0'],
    ['atrTolerance', '.'],
    ['atrTolerance', '0.09'],
    ['atrTolerance', 'Infinity'],
    ['minLengthBars', '-1'],
    ['maxLengthBars', '1e3'],
  ] as const) {
    const modified = { ...draft, options: { ...draft.options, [key]: value } };
    assert.ok(trendlineDraftErrors(modified)[key], `${key}=${value}`);
    assert.equal(trendlineFilterFromDraft(modified), null);
    assert.equal(modified.options[key], value);
  }
});

test('lookback follows the shared geometry minimum and lengths reject reversed limits', () => {
  const draft = trendlineDraftFromFilter(nearFilter);
  draft.options = { ...draft.options, pivotBars: '20', minTouches: '8', lookbackBars: '174' };
  assert.equal(getAutomaticTrendLineMinimumLookbackBars(20, 8), 175);
  assert.match(trendlineDraftErrors(draft).lookbackBars ?? '', /175 bars/);
  draft.options.lookbackBars = '175';
  assert.ok(trendlineFilterFromDraft(draft));
  draft.options.minLengthBars = '50';
  draft.options.maxLengthBars = '49';
  assert.ok(trendlineDraftErrors(draft).maxLengthBars);
  draft.options.maxLengthBars = '0';
  assert.ok(trendlineFilterFromDraft(draft));
  draft.options = trendlineOptionDraft();
  assert.deepEqual(trendlineFilterFromDraft(draft), nearFilter);
});

test('near accepts zero but rejects negative and missing tolerance', () => {
  const draft = trendlineDraftFromFilter(nearFilter);
  for (const value of ['', '-', '-0.1']) {
    assert.equal(trendlineFilterFromDraft({ ...draft, value }), null);
  }
  assert.equal(trendlineFilterFromDraft({ ...draft, value: '0' })?.value, '0');
  assert.equal(trendlineFilterFromDraft({ ...draft, value: '.25' })?.value, '.25');
});

test('signed comparisons and ranges remain editable without stale range or event values', () => {
  const draft = trendlineDraftFromFilter({
    ...nearFilter,
    operator: 'between',
    value: '-2',
    valueTo: '3',
  });
  assert.equal(trendlineFilterFromDraft(draft)?.value, '-2');
  assert.equal(trendlineFilterFromDraft({ ...draft, valueTo: '-3' }), null);
  assert.equal(trendlineFilterFromDraft({ ...draft, operator: 'lt' })?.valueTo, undefined);
  for (const operator of ['touches', 'crosses', 'crossesUp', 'crossesDown'] as const) {
    const applied = trendlineFilterFromDraft({ ...draft, operator, value: '', valueTo: 'bad' });
    assert.ok(applied);
    assert.equal(applied.value, '');
    assert.equal(applied.valueTo, undefined);
  }
});

test('summaries distinguish condition, timeframe, and custom geometry', () => {
  assert.equal(trendlineFilterSummary(nearFilter), 'Near ≤ 1% · 1D');
  assert.equal(
    trendlineFilterSummary({
      ...nearFilter,
      operator: 'touches',
      value: '',
      timeframe: '15',
      trendlineOptions: { pivotBars: 8 },
    }),
    'Touching · 15m · Custom settings',
  );
  assert.equal(
    hasCustomTrendlineOptions({ ...nearFilter, trendlineOptions: { pivotBars: 5 } }),
    false,
  );
});

test('a chart seed only becomes explicit geometry when it differs from the shipped defaults', () => {
  // What `/scanner` asks before attaching the chart's Auto Trend Lines settings to a new chip:
  // a chart left on the defaults must still save the bare filter it saves today, because the
  // server resolves an absent `trendlineOptions` to that same constant.
  assert.equal(isCustomTrendlineGeometry(undefined), false);
  assert.equal(isCustomTrendlineGeometry(AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS), false);
  assert.equal(
    isCustomTrendlineGeometry({ ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, pivotBars: 9 }),
    true,
  );
  assert.equal(hasCustomTrendlineOptions(nearFilter), false);

  // A seeded chip round-trips its geometry rather than collapsing back to the defaults.
  const seeded: ScannerFieldFilter = {
    ...nearFilter,
    trendlineOptions: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, pivotBars: 9, lookbackBars: 1_500 },
  };
  const applied = trendlineFilterFromDraft(trendlineDraftFromFilter(seeded));
  assert.deepEqual(applied, seeded);
});

test('the settings are named and ordered as the chart names and orders them', () => {
  // One study, one vocabulary: these are the labels `SETTING_LABEL_OVERRIDES['auto-trendlines']`
  // uses in `lib/indicators.ts`, in the order `indicator-settings-fields.tsx` renders them --
  // period, period2, period3, period4, the two line lengths, then multiplier. Two screens that
  // name the same seven settings differently, or ask for them in a different order, read as two
  // geometries.
  assert.deepEqual(
    TRENDLINE_SETTING_FIELDS.map(({ key, label }) => [key, label]),
    [
      ['pivotBars', 'Pivot strength'],
      ['lookbackBars', 'Lookback bars'],
      ['minTouches', 'Minimum touches'],
      ['maxLinesPerSide', 'Lines per side'],
      ['minLengthBars', 'Minimum line length'],
      ['maxLengthBars', 'Maximum line length'],
      ['atrTolerance', 'ATR tolerance'],
    ],
  );
});

test('one filter, two sides', () => {
  assert.deepEqual(
    TRENDLINE_SIDES.map((side) => side.value),
    ['trendlineResistanceDistance', 'trendlineSupportDistance'],
  );
});

test('the geometry /scanner hands out is not announced as custom', () => {
  // Storage and display answer different questions. The server resolves an absent key to the
  // shipped constant, so `hasCustomTrendlineOptions` has to keep comparing against it; a person
  // reading a chip means "not what this screen just gave me", which is the scanner's own opening
  // geometry. A filter carrying the opening geometry is custom to the first and plain to the
  // second, and a filter carrying none is plain to both.
  const opened: ScannerFieldFilter = {
    ...nearFilter,
    trendlineOptions: { ...SCANNER_TRENDLINE_DEFAULT_OPTIONS },
  };
  assert.equal(hasCustomTrendlineOptions(opened), true);
  assert.equal(showsCustomTrendlineGeometry(opened), false);
  assert.ok(!trendlineFilterSummary(opened).includes('Custom settings'));

  assert.equal(showsCustomTrendlineGeometry(nearFilter), false);

  const edited: ScannerFieldFilter = {
    ...nearFilter,
    trendlineOptions: { ...SCANNER_TRENDLINE_DEFAULT_OPTIONS, pivotBars: 9 },
  };
  assert.equal(showsCustomTrendlineGeometry(edited), true);
  assert.ok(trendlineFilterSummary(edited).includes('Custom settings'));

  // It stays a geometry the server can serve: every value is inside the study's own limits, and
  // it is not the shipped constant, so a filter built from it carries its options explicitly.
  assert.equal(isCustomTrendlineGeometry(SCANNER_TRENDLINE_DEFAULT_OPTIONS), true);
  assert.deepEqual(trendlineDraftErrors(trendlineDraftFromFilter(opened)), {});
  assert.deepEqual(
    trendlineFilterFromDraft(trendlineDraftFromFilter(opened))?.trendlineOptions,
    SCANNER_TRENDLINE_DEFAULT_OPTIONS,
  );
  assert.ok(
    SCANNER_TRENDLINE_DEFAULT_OPTIONS.lookbackBars >=
      getAutomaticTrendLineMinimumLookbackBars(
        SCANNER_TRENDLINE_DEFAULT_OPTIONS.pivotBars,
        SCANNER_TRENDLINE_DEFAULT_OPTIONS.minTouches,
      ),
  );
});
