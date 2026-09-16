import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  CANDLE_REQUEST_STEP_BARS,
  MAX_CRYPTO_REQUEST_BARS,
  MAX_VISIBLE_BARS,
  TV_BAR_SPACING_PX,
  TV_MIN_LOAD_BARS,
  TV_RIGHT_MARGIN_BARS,
  defaultViewRangeNeedsRefit,
  getBarSlotsForWidth,
  getDefaultVisibleBars,
  getInitialCandleLoadBars,
  getRequiredLoadedBars,
  planDefaultViewRange,
} from '../features/chart/lib/bar-density.ts';
import {
  MAX_INDICATOR_WARMUP_BARS,
  getIndicatorWarmupBars,
  getIndicatorsWarmupBars,
} from '../features/chart/lib/indicator-warmup.ts';
import type { ActiveIndicator } from '../lib/indicators.ts';

interface MeasuredRow {
  viewportPx: number;
  chartPanePx: number;
  loadedBars: number;
  visibleSlots: number;
  visibleCandles: number;
}

/** The 225 TradingView widths measured in research/tv-candles-by-width.csv. */
const measuredRows = (): MeasuredRow[] => {
  const csvPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../research/tv-candles-by-width.csv',
  );
  const [, ...lines] = readFileSync(csvPath, 'utf8').trim().split('\n');

  return lines.map((line) => {
    const [viewportPx, chartPanePx, , , loadedBars, visibleSlots, visibleCandles] = line
      .split(',')
      .map(Number);
    return { viewportPx, chartPanePx, loadedBars, visibleSlots, visibleCandles };
  });
};

test('the measured TradingView dataset is intact', () => {
  const rows = measuredRows();
  assert.equal(rows.length, 225);
  assert.equal(rows[0]!.viewportPx, 320);
  assert.equal(rows.at(-1)!.viewportPx, 2560);
});

test('slots = ceil(pane / 6) on every measured width', () => {
  for (const row of measuredRows()) {
    assert.equal(
      getBarSlotsForWidth(row.chartPanePx),
      row.visibleSlots,
      `slots mismatch at pane ${row.chartPanePx}px`,
    );
  }
});

test('visible = slots - 10 on every measured width', () => {
  for (const row of measuredRows()) {
    assert.equal(
      getDefaultVisibleBars(row.chartPanePx),
      row.visibleCandles,
      `visible mismatch at pane ${row.chartPanePx}px`,
    );
  }
});

test('the initial load covers TradingView\'s on every measured width', () => {
  for (const row of measuredRows()) {
    const loaded = getInitialCandleLoadBars(row.chartPanePx);
    // Never short of what TradingView ended up holding...
    assert.ok(
      loaded >= row.loadedBars,
      `pane ${row.chartPanePx}px: computed ${loaded}, measured ${row.loadedBars}`,
    );
    // ...and never more than one quantization step past it, since requests are bucketed
    // to keep the request-pool key stable against width jitter.
    assert.ok(
      loaded - row.loadedBars < CANDLE_REQUEST_STEP_BARS,
      `pane ${row.chartPanePx}px over-fetches: computed ${loaded}, measured ${row.loadedBars}`,
    );
  }
});

test('requests are quantized so width jitter cannot churn the request-pool key', () => {
  for (const row of measuredRows()) {
    assert.equal(getInitialCandleLoadBars(row.chartPanePx) % CANDLE_REQUEST_STEP_BARS, 0);
  }
  // A few bars of width drift between the pre-measure and measured passes must not move it.
  assert.equal(getInitialCandleLoadBars(1260), getInitialCandleLoadBars(1272));
});

test('the 300-bar floor dominates until the pane outgrows it', () => {
  // 1828px is the first measured pane where TradingView holds more than 300 bars.
  assert.equal(getInitialCandleLoadBars(1818), TV_MIN_LOAD_BARS);
  assert.ok(getInitialCandleLoadBars(1828) > TV_MIN_LOAD_BARS);
});

test('the default view pins bar spacing at 6px with a 10-bar right margin', () => {
  const viewRange = planDefaultViewRange(1428, 300, MAX_VISIBLE_BARS);

  assert.deepEqual(viewRange, { startIndex: 72, endIndex: 310, candlesPerView: 238 });
  assert.equal(1428 / viewRange.candlesPerView, TV_BAR_SPACING_PX);
  // Drawn candles fall out as slots minus the right margin.
  assert.equal(viewRange.candlesPerView - TV_RIGHT_MARGIN_BARS, 228);
  assert.equal(viewRange.endIndex - 300, TV_RIGHT_MARGIN_BARS);
});

test('the default view keeps the latest candle visible', () => {
  const candleCount = 300;
  const { startIndex, endIndex } = planDefaultViewRange(1428, candleCount, MAX_VISIBLE_BARS);

  assert.ok(startIndex < candleCount);
  assert.ok(endIndex >= candleCount);
});

test('an empty series never yields a negative start index', () => {
  for (const width of [0, 184, 980, 1428, 2068]) {
    const viewRange = planDefaultViewRange(width, 0, MAX_VISIBLE_BARS);
    assert.equal(viewRange.startIndex, 0);
    assert.ok(viewRange.candlesPerView > 0);
  }
});

test('a short series fits rather than showing a screen of dead space', () => {
  // 40 bars on a 2068px pane would be 345 slots at 6px; the caller's clamp keeps it fitted.
  const viewRange = planDefaultViewRange(2068, 40, 160);

  assert.equal(viewRange.candlesPerView, 160);
  assert.ok(viewRange.candlesPerView <= 160, 'default must stay inside the pan/zoom clamp');
});

test('the default view never exceeds the clamp it is given', () => {
  for (const width of [184, 216, 980, 1428, 2068, 5000]) {
    for (const maxVisibleBars of [10, 160, 1000, MAX_VISIBLE_BARS]) {
      const viewRange = planDefaultViewRange(width, 300, maxVisibleBars);
      assert.ok(
        viewRange.candlesPerView <= Math.max(10, maxVisibleBars),
        `pane ${width}px clamped at ${maxVisibleBars} produced ${viewRange.candlesPerView}`,
      );
    }
  }
});

test('warmup extends the load, bounded by the provider ceiling', () => {
  // 1428px pane: 228 visible, +200 warmup = 428, bucketed up to 500.
  assert.equal(getInitialCandleLoadBars(1428, { warmupBars: 200 }), 500);
  // Under the floor a small warmup changes nothing.
  assert.equal(getInitialCandleLoadBars(1428, { warmupBars: 20 }), TV_MIN_LOAD_BARS);
  // 2068px pane: 335 visible, +600 warmup = 935, bucketed to 1000 — still at the ceiling.
  assert.equal(
    getInitialCandleLoadBars(2068, { warmupBars: 600, maxRequestBars: MAX_CRYPTO_REQUEST_BARS }),
    MAX_CRYPTO_REQUEST_BARS,
  );
  // A pane wide enough to need more than one request is capped, and pages the rest.
  assert.equal(
    getInitialCandleLoadBars(4000, { warmupBars: 600, maxRequestBars: MAX_CRYPTO_REQUEST_BARS }),
    MAX_CRYPTO_REQUEST_BARS,
  );
});

test('required depth tracks width and warmup for the history top-up', () => {
  assert.equal(getRequiredLoadedBars(1428), TV_MIN_LOAD_BARS);
  assert.equal(getRequiredLoadedBars(1428, 200), 428);
  // Not clamped to a provider ceiling: a deficit larger than one request pages.
  assert.ok(getRequiredLoadedBars(6000, 600) > MAX_CRYPTO_REQUEST_BARS);
});

test('a refit is only worth applying when the slot count actually moved', () => {
  const applied = planDefaultViewRange(1428, 300, MAX_VISIBLE_BARS);

  assert.equal(defaultViewRangeNeedsRefit(applied, planDefaultViewRange(1428, 300, MAX_VISIBLE_BARS)), false);
  assert.equal(defaultViewRangeNeedsRefit(applied, planDefaultViewRange(1920, 300, MAX_VISIBLE_BARS)), true);
});

const indicator = (definitionId: string, settings: ActiveIndicator['settings'] = {}): ActiveIndicator => ({
  id: `${definitionId}-1`,
  definitionId,
  visible: true,
  settings,
});

test('indicator warmup sums only the inputs a formula declares', () => {
  assert.equal(getIndicatorWarmupBars(indicator('sma', { period: 200 })), 200);
  // MACD: 12 + 26 + 9.
  assert.equal(getIndicatorWarmupBars(indicator('macd')), 47);
  // Volume declares no bar-valued input.
  assert.equal(getIndicatorWarmupBars(indicator('volume')), 0);
});

test('a hidden indicator needs no warmup', () => {
  assert.equal(getIndicatorWarmupBars({ ...indicator('sma', { period: 200 }), visible: false }), 0);
});

test('indicator warmup is bounded', () => {
  // sanitizePeriod clamps a single period at 500; the module caps the total.
  const absurd = getIndicatorWarmupBars(indicator('sma', { period: 9999 }));
  assert.ok(absurd <= MAX_INDICATOR_WARMUP_BARS);
  assert.equal(absurd, 500);
});

test('a pane takes the widest study, not the sum', () => {
  const indicators = [indicator('sma', { period: 200 }), indicator('macd'), indicator('volume')];

  assert.equal(getIndicatorsWarmupBars(indicators), 200);
  assert.equal(getIndicatorsWarmupBars([]), 0);
});

// A ProScript study declares no IndicatorSettings periods, so its warmup is read off the
// compiled program. Reporting 0 used to hand a 150-bar average the bare 300-bar default.
const proScriptStudy = (source: string): ActiveIndicator =>
  ({
    id: 'study',
    definitionId: 'proscript',
    visible: true,
    settings: {},
    proScript: { scriptId: 'study', title: 'Study', source, pane: 'price' },
  }) as ActiveIndicator;

test('a ProScript study reports the lookback its own script declares', () => {
  assert.equal(getIndicatorWarmupBars(proScriptStudy('indicator "Bare"\nplot close')), 0);
  assert.equal(
    getIndicatorWarmupBars(
      proScriptStudy('indicator "Ribbon"\nfast = ema(close, 9)\nslow = ema(close, 21)\nplot fast\nplot slow'),
    ),
    21,
  );
});

test('a chained ProScript pipeline accumulates its windows', () => {
  // sma(sma(close, 150), 30) needs 180 bars, not 30 — the inner average warms up first.
  assert.equal(
    getIndicatorWarmupBars(
      proScriptStudy('indicator "Chain"\nslow = sma(close, 150)\nsmooth = sma(slow, 30)\nplot smooth'),
    ),
    180,
  );
  // A cross reads the previous bar on top of whatever its operands needed.
  assert.equal(
    getIndicatorWarmupBars(
      proScriptStudy('indicator "Cross"\nma = sma(close, 10)\nhit = crossover(close, ma)\nplot hit'),
    ),
    11,
  );
});

test('a ProScript study only sizes the fetch when it is visible and compiles', () => {
  const study = proScriptStudy('indicator "Chain"\nslow = sma(close, 150)\nsmooth = sma(slow, 30)\nplot smooth');
  assert.equal(getIndicatorWarmupBars({ ...study, visible: false }), 0);
  // A study that no longer compiles draws nothing, so it does not get to size the request.
  assert.equal(
    getIndicatorWarmupBars(proScriptStudy('indicator "Broken"\nplot missing_series')),
    0,
  );
});

test('a ProScript warmup is bounded like every other study', () => {
  const huge = getIndicatorWarmupBars(
    proScriptStudy('indicator "Huge"\na = sma(close, 2000)\nb = sma(a, 2000)\nplot b'),
  );
  assert.equal(huge, MAX_INDICATOR_WARMUP_BARS);
});

test("a long ProScript study lifts its pane's first fetch above the floor", () => {
  const study = proScriptStudy(
    'indicator "Long"\nslow = sma(close, 150)\nsmooth = sma(slow, 30)\nplot smooth',
  );
  const warmupBars = getIndicatorsWarmupBars([study]);
  assert.equal(warmupBars, 180);
  // 980px pane: 154 visible. Without the warmup it sits on the 300-bar floor.
  assert.equal(getInitialCandleLoadBars(980), TV_MIN_LOAD_BARS);
  assert.ok(getInitialCandleLoadBars(980, { warmupBars }) > TV_MIN_LOAD_BARS);
});
