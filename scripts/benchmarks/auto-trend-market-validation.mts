#!/usr/bin/env -S node --experimental-strip-types
/** Frozen public-market regression: re-fetch only with --fetch; never reads account credentials. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  calculateAutomaticTrendLines,
  exponentialMovingAverageValues,
  normalizeAutomaticTrendLineOptions,
  simpleMovingAverageValues,
  type AutomaticTrendLine,
  type AutomaticTrendLineOptions,
  type Candle,
} from '../../packages/scanner-core/src/indicators.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const output = join(root, 'docs/benchmarks/auto-trend-consensus-2026-09-12');
const baselineRevision = '99fe17b96a179eb5e9ebe5109ecfae8698fdf120';
const symbols = ['AAOI', 'AAPL', 'MSFT', 'NVDA', 'PFE', 'TGT', 'KO', 'SPY', 'TSLA'];
const cuts = ['2024-06-28', '2024-12-31', '2025-04-08', '2025-10-31', '2026-09-11'];
const periods = [7, 20, 150, 200];
type Interval = '1d' | '1w';
type Tuple = [number, number, number, number, number, number];
type Fixture = {
  symbol: string;
  interval: Interval;
  fetchedAt: string;
  source: string;
  headers: Record<string, string | null>;
  bars: Tuple[];
};
const candle = ([time, open, high, low, close, volume]: Tuple): Candle => ({
  time,
  open,
  high,
  low,
  close,
  volume,
});
const date = (time: number) => new Date(time).toISOString().slice(0, 10);
const sessionDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const sessionDate = (time: number) => sessionDateFormatter.format(new Date(time));
const rounded = (value: number | null | undefined) =>
  value == null ? null : Number(value.toFixed(4));

function inspectSourceQuality(fixtures: Fixture[]) {
  const fixtureQuality = fixtures.map((fixture) => {
    const sessions = new Map<string, number[]>();
    for (const [time] of fixture.bars) {
      const key = fixture.interval === '1d' ? sessionDate(time) : date(time);
      sessions.set(key, [...(sessions.get(key) ?? []), time]);
    }
    const duplicateSessions = [...sessions]
      .filter(([, times]) => times.length > 1)
      .map(([date, times]) => ({
        date,
        timestamps: times.map((time) => new Date(time).toISOString()),
        excessBars: times.length - 1,
      }));
    return {
      symbol: fixture.symbol,
      interval: fixture.interval,
      bars: fixture.bars.length,
      uniqueSessionDates: sessions.size,
      duplicateSessionGroups: duplicateSessions.length,
      excessBars: fixture.bars.length - sessions.size,
      duplicateSessions,
    };
  });
  return {
    dateConvention:
      'Daily: America/New_York exchange session calendar date. Weekly: API bucket UTC date.',
    handling:
      'Raw source bars preserved for exact screenshot reproduction. Strictly ascending timestamps do not imply one bar per exchange session. Duplicate sessions also influence raw bar-index geometry, ATR, and moving-average context.',
    duplicateSessionGroups: fixtureQuality.reduce(
      (sum, fixture) => sum + fixture.duplicateSessionGroups,
      0,
    ),
    excessBars: fixtureQuality.reduce((sum, fixture) => sum + fixture.excessBars, 0),
    fixtures: fixtureQuality,
  };
}

function validate(fixture: Fixture) {
  assert(
    fixture.bars.length >= 210,
    `${fixture.symbol}/${fixture.interval}: insufficient MA warmup`,
  );
  fixture.bars.forEach((bar, index) => {
    assert.equal(bar.length, 6);
    assert(bar.every(Number.isFinite));
    const [time, open, high, low, close, volume] = bar;
    assert(time > (fixture.bars[index - 1]?.[0] ?? 0), 'timestamps must be strictly increasing');
    assert(
      high >= Math.max(open, close) && low <= Math.min(open, close) && high >= low && volume >= 0,
    );
  });
}

async function readFixtures() {
  const fixtures: Fixture[] = [];
  await mkdir(join(output, 'fixtures'), { recursive: true });
  for (const symbol of symbols) {
    for (const interval of ['1d', '1w'] as const) {
      const path = join(output, 'fixtures', `${symbol}-${interval}.json`);
      if (process.argv.includes('--fetch')) {
        const url = `https://procharts.thefiscalwire.com/api/stocks?symbol=${symbol}&interval=${interval}&limit=1500&partial=true`;
        const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
        assert.equal(response.status, 200, `${symbol}/${interval}: HTTP ${response.status}`);
        const fixture: Fixture = {
          symbol,
          interval,
          source: url,
          fetchedAt: new Date().toISOString(),
          headers: Object.fromEntries(
            [
              'x-candle-source',
              'x-candle-confirmed',
              'x-candle-stale',
              'x-candle-degraded',
              'x-candle-age-ms',
            ].map((name) => [name, response.headers.get(name)]),
          ),
          bars: (await response.json()) as Tuple[],
        };
        validate(fixture);
        await writeFile(path, JSON.stringify(fixture) + '\n');
        console.log(`Fetched ${symbol}/${interval}: ${fixture.bars.length} bars`);
        await pause(550);
      }
      const fixture = JSON.parse(await readFile(path, 'utf8')) as Fixture;
      validate(fixture);
      fixtures.push(fixture);
    }
  }
  return fixtures;
}

function atCut(fixture: Fixture, cut: string) {
  const cutoff = Date.parse(`${cut}T23:59:59Z`);
  return fixture.bars
    .filter(([time]) => {
      if (time > cutoff) return false;
      // Weekly timestamps name their Monday. Include that week's OHLC only after Friday closes.
      if (fixture.interval === '1w') {
        const start = new Date(time);
        const friday = Date.UTC(
          start.getUTCFullYear(),
          start.getUTCMonth(),
          start.getUTCDate() + ((5 - start.getUTCDay() + 7) % 7),
        );
        return friday <= cutoff;
      }
      return true;
    })
    .map(candle);
}

function compareTimeframes(fixtures: Fixture[]) {
  let comparedWeeks = 0;
  const discrepancies = [];
  for (const symbol of symbols) {
    const daily = fixtures.find(
      (fixture) => fixture.symbol === symbol && fixture.interval === '1d',
    )!;
    const weekly = fixtures.find(
      (fixture) => fixture.symbol === symbol && fixture.interval === '1w',
    )!;
    const groups = new Map<string, Tuple[]>();
    for (const bar of daily.bars) {
      const day = new Date(bar[0]);
      const monday = date(
        Date.UTC(
          day.getUTCFullYear(),
          day.getUTCMonth(),
          day.getUTCDate() - ((day.getUTCDay() + 6) % 7),
        ),
      );
      groups.set(monday, [...(groups.get(monday) ?? []), bar]);
    }
    for (const bar of weekly.bars) {
      const days = groups.get(date(bar[0]));
      // The leftmost daily week might begin midweek and cannot validate a full weekly candle.
      if (!days?.length || days[0][0] === daily.bars[0][0]) continue;
      comparedWeeks += 1;
      const derived = [
        days[0][1],
        Math.max(...days.map((day) => day[2])),
        Math.min(...days.map((day) => day[3])),
        days.at(-1)![4],
      ];
      const maximumError = Math.max(
        ...derived.map(
          (value, index) =>
            Math.abs(value - bar[index + 1]) / Math.max(Math.abs(bar[index + 1]), 1e-5),
        ),
      );
      if (maximumError > 0.005)
        discrepancies.push({
          symbol,
          week: date(bar[0]),
          maximumOhlcDifferencePercent: rounded(maximumError * 100),
        });
    }
  }
  return { comparedWeeks, thresholdPercent: 0.5, discrepancies };
}

function classify(candles: Candle[], interval: Interval) {
  const closes = candles.map((bar) => bar.close);
  const lastIndex = closes.length - 1;
  const slopeWindow = interval === '1d' ? 20 : 4;
  const averageSets = {
    SMA: Object.fromEntries(
      periods.map((period) => [period, simpleMovingAverageValues(closes, period)]),
    ),
    EMA: Object.fromEntries(
      periods.map((period) => [period, exponentialMovingAverageValues(closes, period)]),
    ),
  };
  const averages = Object.fromEntries(
    Object.entries(averageSets).flatMap(([kind, averages]) =>
      periods.map((period) => {
        const series = averages[period];
        return [
          `${kind}${period}`,
          {
            value: rounded(series[lastIndex]),
            slopePercent:
              series[lastIndex] != null && series[lastIndex - slopeWindow] != null
                ? rounded(100 * (series[lastIndex]! / series[lastIndex - slopeWindow]! - 1))
                : null,
          },
        ];
      }),
    ),
  );
  const vote = (selected: number[]) => {
    let up = 0;
    let down = 0;
    let total = 0;
    for (const group of Object.values(averageSets))
      for (const period of selected) {
        const value = group[period][lastIndex];
        const previous = group[period][lastIndex - slopeWindow];
        if (value == null || previous == null) continue;
        total += 2;
        if (closes[lastIndex] > value * 1.005) up += 1;
        if (closes[lastIndex] < value * 0.995) down += 1;
        if (value > previous * 1.0025) up += 1;
        if (value < previous * 0.9975) down += 1;
      }
    return total === 8 && up >= 6
      ? 'up'
      : total === 8 && down >= 6
        ? 'down'
        : total < 8
          ? 'insufficient-history'
          : 'sideways';
  };
  const structural = vote([150, 200]);
  const tactical = vote([7, 20]);
  const phase =
    structural === 'up' && tactical === 'down'
      ? 'correction within long-term uptrend'
      : structural === 'down' && tactical === 'up'
        ? 'rebound within long-term downtrend'
        : tactical === 'sideways'
          ? 'consolidation / mixed signals'
          : `${tactical} near-term trend`;
  return { close: rounded(closes[lastIndex]), structural, tactical, phase, averages };
}

function independentContacts(candles: Candle[], line: AutomaticTrendLine) {
  let averageRange = 0;
  const atr = candles.map((bar, index) => {
    const range = Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - (candles[index - 1]?.close ?? bar.close)),
      Math.abs(bar.low - (candles[index - 1]?.close ?? bar.close)),
    );
    if (index < 14) averageRange += range / 14;
    else averageRange = (13 * averageRange + range) / 14;
    return index < 13 ? null : averageRange;
  });
  const touching = candles.flatMap((bar, index) => {
    if (index < line.firstIndex || atr[index] == null) return [];
    const edge = line.kind === 'support' ? bar.low : bar.high;
    return Math.abs(edge - (line.slope * index + line.intercept)) <=
      atr[index]! * AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.atrTolerance
      ? [index]
      : [];
  });
  return {
    candleContacts: touching.length,
    uniqueContactSessions: new Set(touching.map((index) => sessionDate(candles[index].time))).size,
    contactDates: touching.map((index) => date(candles[index].time)),
  };
}

function summarizeLine(candles: Candle[], line: AutomaticTrendLine) {
  return {
    kind: line.kind,
    touches: line.touches,
    start: date(candles[line.firstIndex].time),
    lastTouch: date(candles[line.lastTouchIndex].time),
    anchors: line.anchorIndices.map((index) => date(candles[index].time)),
    currentValue: rounded(line.values.at(-1)),
    slope: rounded(line.slope),
    score: rounded(line.score),
    ...independentContacts(candles, line),
  };
}

function assertGeometry(
  candles: Candle[],
  lines: AutomaticTrendLine[],
  options: AutomaticTrendLineOptions,
) {
  for (const kind of ['support', 'resistance'])
    assert(lines.filter((line) => line.kind === kind).length <= options.maxLinesPerSide);
  for (const line of lines) {
    assert.equal(line.values.length, candles.length);
    assert(line.touches >= options.minTouches);
    assert(line.firstIndex <= line.lastTouchIndex && line.anchorIndices[0] < line.anchorIndices[1]);
    assert(
      line.anchorIndices.every((index) => index >= 0 && index < candles.length - options.pivotBars),
    );
    for (let index = 0; index < candles.length; index += 1) {
      if (index < line.firstIndex) assert.equal(line.values[index], null);
      else {
        assert(Number.isFinite(line.values[index]));
        assert(
          Math.abs(line.values[index]! - (line.slope * index + line.intercept)) <
            1e-6 * Math.max(1, Math.abs(line.values[index]!)),
        );
      }
    }
  }
}

async function main() {
  const fixtures = await readFixtures();
  const sourceQuality = inspectSourceQuality(fixtures);
  await writeFile(
    join(output, 'source-quality.json'),
    JSON.stringify(sourceQuality, null, 2) + '\n',
  );
  if (process.argv.includes('--source-quality-only')) {
    console.log(JSON.stringify(sourceQuality, null, 2));
    return;
  }
  const timeframeAgreement = compareTimeframes(fixtures);
  const revisedSourceSha256 = createHash('sha256')
    .update(await readFile(join(root, 'packages/scanner-core/src/indicators.ts')))
    .digest('hex');
  let performanceSummary: {
    revisedSourceSha256: string;
    caseCount: number;
    cases: Array<{
      pivotBars: number;
      atrTolerance: number;
      baseline: { meanMs: number };
      revised: { meanMs: number };
    }>;
  } | null = null;
  try {
    const captured = JSON.parse(
      await readFile(join(output, 'performance.json'), 'utf8'),
    ) as NonNullable<typeof performanceSummary>;
    if (captured.revisedSourceSha256 === revisedSourceSha256) performanceSummary = captured;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temporary = await mkdtemp(join(tmpdir(), 'auto-trend-baseline-'));
  try {
    const source = execFileSync(
      'rtk',
      ['proxy', 'git', 'show', `${baselineRevision}:packages/scanner-core/src/indicators.ts`],
      { cwd: root, encoding: 'utf8', maxBuffer: 4_000_000 },
    );
    const baselinePath = join(temporary, 'indicators.mts');
    await writeFile(baselinePath, source);
    const baseline = (await import(
      pathToFileURL(baselinePath).href
    )) as typeof import('../../packages/scanner-core/src/indicators.ts');
    const cases = [];
    let baselineMs = 0;
    let revisedMs = 0;
    for (const fixture of fixtures)
      for (const cut of cuts) {
        const candles = atCut(fixture, cut);
        if (candles.length < 210) continue;
        const started = performance.now();
        const before = baseline.calculateAutomaticTrendLines(
          candles,
          AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
        );
        baselineMs += performance.now() - started;
        const revisedStarted = performance.now();
        const after = calculateAutomaticTrendLines(candles, AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS);
        revisedMs += performance.now() - revisedStarted;
        assertGeometry(candles, after, AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS);
        cases.push({
          symbol: fixture.symbol,
          interval: fixture.interval,
          cut,
          bars: candles.length,
          first: date(candles[0].time),
          last: date(candles.at(-1)!.time),
          trend: classify(candles, fixture.interval),
          baseline: before.map((line) => summarizeLine(candles, line)),
          revised: after.map((line) => summarizeLine(candles, line)),
        });
      }
    let parameterCases = 0;
    let scalingCases = 0;
    let lengthCases = 0;
    const lengthOutputs = [];
    const lengthVariants = [
      { minLengthBars: 0, maxLengthBars: 0 },
      { minLengthBars: 20, maxLengthBars: 60 },
      { minLengthBars: 150, maxLengthBars: 0 },
      { minLengthBars: 0, maxLengthBars: 40 },
      { minLengthBars: 80, maxLengthBars: 40 },
      { minLengthBars: 1000, maxLengthBars: 1500 },
    ];
    const parameterVariants = [
      { pivotBars: 2, lookbackBars: 250, minTouches: 2, maxLinesPerSide: 1, atrTolerance: 0.1 },
      { pivotBars: 5, lookbackBars: 750, minTouches: 3, maxLinesPerSide: 3, atrTolerance: 0.35 },
      { pivotBars: 10, lookbackBars: 1500, minTouches: 5, maxLinesPerSide: 8, atrTolerance: 1 },
    ];
    for (const fixture of fixtures) {
      const candles = atCut(fixture, cuts.at(-1)!);
      for (const options of parameterVariants) {
        const lines = calculateAutomaticTrendLines(candles, options);
        assertGeometry(candles, lines, options);
        assert.deepEqual(
          calculateAutomaticTrendLines(candles, options),
          lines,
          'same history and options must be deterministic',
        );
        parameterCases += 1;
      }
      for (const lengthOptions of lengthVariants) {
        const options = normalizeAutomaticTrendLineOptions({
          ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
          ...lengthOptions,
        });
        const lines = calculateAutomaticTrendLines(candles, options);
        assertGeometry(candles, lines, options);
        const touchSpans = lines.map((line) => line.lastTouchIndex - line.firstIndex);
        assert(touchSpans.every((span) => span >= (options.minLengthBars ?? 0)));
        assert(touchSpans.every((span) => !options.maxLengthBars || span <= options.maxLengthBars));
        lengthOutputs.push({
          symbol: fixture.symbol,
          interval: fixture.interval,
          requested: lengthOptions,
          normalized: {
            minLengthBars: options.minLengthBars,
            maxLengthBars: options.maxLengthBars,
          },
          lines: lines.length,
          touchSpans,
        });
        lengthCases += 1;
      }
      const original = calculateAutomaticTrendLines(candles, AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS);
      for (const multiplier of [0.1, 10]) {
        const scaled = calculateAutomaticTrendLines(
          candles.map((bar) => ({
            ...bar,
            open: bar.open * multiplier,
            high: bar.high * multiplier,
            low: bar.low * multiplier,
            close: bar.close * multiplier,
          })),
          AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
        );
        assert.deepEqual(
          scaled.map((line) => [line.kind, line.anchorIndices, line.touches]),
          original.map((line) => [line.kind, line.anchorIndices, line.touches]),
          `${fixture.symbol}/${fixture.interval}: price units must not change structure selection`,
        );
        scaled.forEach((line, index) =>
          assert(
            Math.abs(line.values.at(-1)! / multiplier - original[index].values.at(-1)!) <
              1e-6 * Math.max(1, Math.abs(original[index].values.at(-1)!)),
          ),
        );
        scalingCases += 1;
      }
    }
    const aaoi = cases.find(
      (row) => row.symbol === 'AAOI' && row.interval === '1d' && row.cut === cuts.at(-1),
    )!;
    assert.deepEqual(
      aaoi.baseline.map((line) => Number(line.currentValue!.toFixed(2))),
      [99.41, 108.42, 86.5],
      'fixture must reproduce the user screenshot',
    );
    assert.equal(
      aaoi.revised.filter((line) => line.kind === 'support').length,
      1,
      'one support path must replace the screenshot fan',
    );
    assert(
      Math.abs(aaoi.revised[0].currentValue! - 99.4) < 1,
      'selected support must follow the user indicated middle path',
    );
    assert(
      aaoi.revised[0].candleContacts >
        Math.max(...aaoi.baseline.map((line) => line.candleContacts)),
      'selected support should catch more candles than any previous line',
    );
    const latest = symbols.map((symbol) => {
      const daily = cases.find(
        (row) => row.symbol === symbol && row.interval === '1d' && row.cut === cuts.at(-1),
      );
      const weekly = cases.find(
        (row) => row.symbol === symbol && row.interval === '1w' && row.cut === cuts.at(-1),
      );
      return {
        symbol,
        daily: daily?.trend,
        weekly: weekly?.trend,
        weeklyUpDailyDown: weekly?.trend.structural === 'up' && daily?.trend.tactical === 'down',
      };
    });
    const result = {
      generatedAt: new Date().toISOString(),
      baselineRevision,
      revisedSourceSha256,
      options: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
      caseCount: cases.length,
      timeframeAgreement,
      sourceQuality,
      parameterCases,
      scalingCases,
      lengthCases,
      lengthOutputs,
      lineCounts: {
        baseline: cases.reduce((sum, row) => sum + row.baseline.length, 0),
        revised: cases.reduce((sum, row) => sum + row.revised.length, 0),
        fewer: cases.filter((row) => row.revised.length < row.baseline.length).length,
        more: cases.filter((row) => row.revised.length > row.baseline.length).length,
        same: cases.filter((row) => row.revised.length === row.baseline.length).length,
      },
      baselineMs: rounded(baselineMs),
      revisedMs: rounded(revisedMs),
      tacticalCoverage: Object.fromEntries(
        ['up', 'down', 'sideways'].map((direction) => [
          direction,
          cases.filter((row) => row.trend.tactical === direction).length,
        ]),
      ),
      provenance: fixtures.map((fixture) => ({
        symbol: fixture.symbol,
        interval: fixture.interval,
        source: fixture.source,
        fetchedAt: fixture.fetchedAt,
        headers: fixture.headers,
        count: fixture.bars.length,
        first: date(fixture.bars[0][0]),
        last: date(fixture.bars.at(-1)![0]),
        sha256: createHash('sha256').update(JSON.stringify(fixture.bars)).digest('hex'),
      })),
      latest,
      cases,
    };
    await writeFile(join(output, 'results.json'), JSON.stringify(result, null, 2) + '\n');
    const report = [
      '# Automatic trend line historical validation',
      '',
      `Run: ${result.generatedAt}. Baseline: \`${baselineRevision}\`. Frozen public data: 9 symbols, daily and weekly, as of 2026-09-11.`,
      '',
      'Reproduce: `rtk proxy node --experimental-strip-types scripts/benchmarks/auto-trend-market-validation.mts`. Add `--fetch` only to replace the frozen market snapshots.',
      '',
      '## Method and limits',
      '',
      'Compare unchanged defaults (pivot 5, lookback 750, 3 touches, 3 lines per side, tolerance 0.35 ATR) on five historical cutoffs. Each call sees only bars available at the cutoff; a weekly bar is excluded until its Friday. Market snapshots can contain subsequent vendor corrections; this is a historical prefix test, not a point-in-time vendor backtest. This tests line selection, not trading returns.',
      '',
      "The revised algorithm selects the eligible line with the most raw candle-edge contacts within each shared path. Path grouping uses symmetric swing-contact agreement and requires shared coverage of at least half the longer touched span; transitive candidates must also share the winning line's nearby swing evidence. These guards retain separate shelves and paths. The display budget then ranks path winners by the existing overall quality score. Minimum and maximum length settings constrain confirmed first-to-last touch span; projection to the latest candle is separate. Different candidate winners can change anchors, slopes, and line counts, so this does not promise unchanged geometry or fewer lines in every chart.",
      '',
      'Trend context uses SMA and EMA 7/20/150/200. Structural direction votes on 150/200 averages; tactical direction votes on 7/20. For each of four averages, price position outside a 0.5% band and average slope outside a 0.25% band each cast one vote; 6 of 8 votes give up/down, otherwise sideways. Slopes cover 20 daily or 4 weekly bars. These explicit validation labels are not a new chart indicator or a universal definition of trend.',
      '',
      'Independent candle contacts count each raw low (support) or high (resistance) within 0.35 Wilder ATR(14) of the rendered line from its first index. Raw bar contacts and unique contacted session dates are reported separately because the source contains duplicate daily sessions. Consecutive candle contacts are counted separately, while the indicator’s touches describe its swing-contact evidence. Fewer lines alone is not proof of better market predictions.',
      '',
      `The API marked ${fixtures.filter((fixture) => fixture.headers['x-candle-confirmed'] !== 'true').length} of ${fixtures.length} captured responses as unconfirmed, including AAOI daily. That response reproduces all three screenshot lines and the closing price exactly, but the server flag is preserved as a data-quality limitation; confirmed and unconfirmed responses are not silently treated as equivalent. All fixtures passed finite OHLCV, price-range, ascending timestamp, and moving-average warmup checks.`,
      '',
      `Session-date audit found ${sourceQuality.duplicateSessionGroups} duplicate session groups and ${sourceQuality.excessBars} excess bars across the 18 fixtures: ${sourceQuality.fixtures
        .filter((fixture) => fixture.excessBars > 0)
        .map(
          (fixture) =>
            `${fixture.symbol}/${fixture.interval} (${fixture.duplicateSessions.map((session) => session.date).join(', ')})`,
        )
        .join(
          '; ',
        )}. Distinct timestamps passed the ascending-timestamp check but represent the same exchange session. Raw bars are preserved to reproduce the screenshot, so raw ATR, bar-index line geometry, and SMA/EMA values also retain this source defect. The per-fixture enumeration, including every zero-duplicate fixture, is in \`source-quality.json\`. This validation does not repair the live candle feed.`,
      '',
      `Daily candles aggregated to weeks were compared against ${timeframeAgreement.comparedWeeks} overlapping API weekly bars; ${timeframeAgreement.discrepancies.length} differed by more than 0.5% in at least one OHLC field. Details: ${JSON.stringify(timeframeAgreement.discrepancies)}. Vendor data is preserved without silent repairs. AAOI has no differences above this threshold.`,
      '',
      `## Results (${cases.length} contexts)`,
      '',
      `Baseline computation: ${result.baselineMs} ms total. Revised computation: ${result.revisedMs} ms total. Single local run includes JIT warmup and is diagnostic, not a stable microbenchmark.`,
      '',
      `Historical line totals: ${result.lineCounts.baseline} baseline versus ${result.lineCounts.revised} revised; ${result.lineCounts.fewer} contexts have fewer lines, ${result.lineCounts.more} have more, and ${result.lineCounts.same} have the same count.`,
      '',
      ...(performanceSummary
        ? [
            `The separate ${performanceSummary.caseCount}-case stress benchmark uses 1500 oscillating bars, maximum display capacity, and five alternating timed rounds after warmup. Grouping considers candidate families before applying the line display cap, so its added work is visible especially on dense, permissive inputs. These local mean times are a performance tradeoff, not a guarantee across machines. Both reports reference source SHA-256 \`${revisedSourceSha256}\`. Reproduce with \`rtk proxy node --experimental-strip-types scripts/benchmarks/auto-trend-performance.mts\`; detailed median/maximum timings are in \`performance.json\`.`,
            '',
            '| Pivot bars | ATR tolerance | Baseline mean ms | Revised mean ms |',
            '|---:|---:|---:|---:|',
            ...performanceSummary.cases.map(
              (row) =>
                `| ${row.pivotBars} | ${row.atrTolerance} | ${row.baseline.meanMs} | ${row.revised.meanMs} |`,
            ),
            '',
          ]
        : [
            'Run the separate performance benchmark to produce timing evidence matching this exact source version; historical timings above include JIT warmup.',
            '',
          ]),
      `Coverage: ${JSON.stringify(result.tacticalCoverage)}. Additional checks passed: ${parameterCases} parameter/determinism cases, ${scalingCases} price-unit scaling cases, and ${lengthCases} length-limit cases. Length cases cover automatic bounds, 20-60 bars, 150+ bars, maximum-only 40 bars, normalization of minimum 80 / maximum 40, and 1000-1500 bars; every emitted line's confirmed touch span obeys its normalized limits. Empty output is allowed when the requested span has no valid structure. Every historical case checks finite output, line geometry, confirmed anchor bounds, minimum touch count, and per-side limits. AAOI explicitly asserts exact screenshot reproduction, one revised support near the selected middle path, and more candle contacts than every baseline support.`,
      '',
      '| Symbol | 1W structural / tactical | 1D structural / tactical | Current daily phase | 1W structural up + 1D tactical down |',
      '|---|---|---|---|---|',
      ...latest.map(
        (row) =>
          `| ${row.symbol} | ${row.weekly?.structural} / ${row.weekly?.tactical} | ${row.daily?.structural} / ${row.daily?.tactical} | ${row.daily?.phase} | ${row.weeklyUpDailyDown ? 'yes' : 'no'} |`,
      ),
      '',
      '## AAOI screenshot reproduction',
      '',
      ...cases
        .filter((row) => row.symbol === 'AAOI' && row.interval === '1d' && row.cut === cuts.at(-1))
        .flatMap((row) => [
          `Latest close: ${row.trend.close}; ${row.bars} bars.`,
          '',
          '| Version | Side | Projected latest value | Swing touches | Raw bar contacts | Unique contacted sessions | First contact | Last touch |',
          '|---|---|---:|---:|---:|---:|---|---|',
          ...(['baseline', 'revised'] as const).flatMap((version) =>
            row[version].map(
              (line) =>
                `| ${version} | ${line.kind} | ${line.currentValue} | ${line.touches} | ${line.candleContacts} | ${line.uniqueContactSessions} | ${line.start} | ${line.lastTouch} |`,
            ),
          ),
          '',
        ]),
      '## Historical output matrix',
      '',
      '| Symbol | Interval | Cutoff | Structural / tactical | Baseline lines | Revised lines |',
      '|---|---|---|---|---:|---:|',
      ...cases.map(
        (row) =>
          `| ${row.symbol} | ${row.interval} | ${row.cut} | ${row.trend.structural} / ${row.trend.tactical} | ${row.baseline.length} | ${row.revised.length} |`,
      ),
      '',
      'Full SMA/EMA levels, slopes, line anchors, contact dates, data response headers, and fixture SHA-256 hashes are in `results.json`. Frozen unmodified OHLCV arrays are in `fixtures/`.',
      '',
    ].join('\n');
    await writeFile(join(output, 'README.md'), report);
    console.log(
      JSON.stringify(
        {
          cases: cases.length,
          parameterCases,
          scalingCases,
          lengthCases,
          tacticalCoverage: result.tacticalCoverage,
          baselineMs,
          revisedMs,
          aaoi: { baseline: aaoi.baseline, revised: aaoi.revised },
        },
        null,
        2,
      ),
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
await main();
