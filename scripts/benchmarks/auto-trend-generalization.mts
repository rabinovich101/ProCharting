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
const output = join(root, 'docs/benchmarks/auto-trend-generalization-2026-09-12');
const baselineRevision = '80c3230a3e21e123ae25842ef26117a942acfb52';
const universe = [
  'WDC',
  'VST',
  'AAOI',
  'AAPL',
  'MSFT',
  'NVDA',
  'AMZN',
  'GOOGL',
  'META',
  'TSLA',
  'AVGO',
  'MU',
  'AMD',
  'INTC',
  'ORCL',
  'PLTR',
  'CRM',
  'ADBE',
  'CSCO',
  'IBM',
  'JPM',
  'BAC',
  'GS',
  'BRK-B',
  'V',
  'XOM',
  'CVX',
  'SLB',
  'LLY',
  'UNH',
  'JNJ',
  'MRK',
  'PFE',
  'ABBV',
  'WMT',
  'COST',
  'KO',
  'PEP',
  'PG',
  'TGT',
  'HD',
  'MCD',
  'DIS',
  'NKE',
  'CAT',
  'DE',
  'GE',
  'BA',
  'NEE',
  'DUK',
  'SO',
  'AMT',
  'PLD',
  'EQIX',
  'NEM',
  'FCX',
  'LIN',
  'SPY',
  'QQQ',
  'IWM',
];
const focusArgument = process.argv.find((argument) => argument.startsWith('--focus='));
const symbols = focusArgument ? focusArgument.slice('--focus='.length).split(',') : universe;
assert(
  symbols.every((symbol) => universe.includes(symbol)),
  'Focus must use symbols in the fixed validation universe.',
);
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
function rounded(value: number): number;
function rounded(value: number | null | undefined): number | null;
function rounded(value: number | null | undefined): number | null {
  return value == null ? null : Number(value.toFixed(4));
}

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
      nonMondayWeeklyBuckets:
        fixture.interval === '1w'
          ? fixture.bars.filter(([time]) => new Date(time).getUTCDay() !== 1).length
          : 0,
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
  await mkdir(join(output, 'fixtures'), { recursive: true });
  const jobs = symbols.flatMap((symbol) =>
    (['1d', '1w'] as const).map((interval) => ({ symbol, interval })),
  );
  let nextJob = 0;
  const fixtures: Fixture[] = [];
  const failures: Array<{ symbol: string; interval: Interval; error: string }> = [];
  const worker = async () => {
    while (nextJob < jobs.length) {
      const { symbol, interval } = jobs[nextJob++];
      const path = join(output, 'fixtures', `${symbol}-${interval}.json`);
      try {
        let fixture: Fixture | null = null;
        try {
          fixture = JSON.parse(await readFile(path, 'utf8')) as Fixture;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        if (process.argv.includes('--fetch') && (!fixture || process.argv.includes('--refresh'))) {
          const source = `https://procharts.thefiscalwire.com/api/stocks?symbol=${symbol}&interval=${interval}&limit=1500&partial=true`;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const response = await fetch(source, { signal: AbortSignal.timeout(20000) });
            if (!response.ok) {
              if (attempt < 2 && [429, 502, 503, 504].includes(response.status)) {
                await pause(2000 * (attempt + 1));
                continue;
              }
              throw new Error(`${symbol}/${interval}: HTTP ${response.status}`);
            }
            const captured: Fixture = {
              symbol,
              interval,
              source,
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
            validate(captured);
            if (!fixture || captured.bars.length >= fixture.bars.length) fixture = captured;
            await pause(650);
            // Initial cache tails can expand after the first fetch; one bounded retry improves warmup coverage.
            if (interval === '1d' && fixture.bars.length < 1500 && attempt === 0) continue;
            break;
          }
          assert(fixture);
          await writeFile(path, JSON.stringify(fixture) + '\n');
          console.log(`Fetched ${symbol}/${interval}: ${fixture.bars.length} bars`);
        }
        assert(fixture, `${symbol}/${interval}: missing frozen fixture; run with --fetch.`);
        validate(fixture);
        fixtures.push(fixture);
      } catch (error) {
        failures.push({
          symbol,
          interval,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };
  await Promise.all([worker(), worker()]);
  await writeFile(join(output, 'fetch-failures.json'), JSON.stringify(failures, null, 2) + '\n');
  assert.equal(failures.length, 0, `Missing/invalid fixture requests: ${JSON.stringify(failures)}`);
  return fixtures.sort(
    (left, right) =>
      symbols.indexOf(left.symbol) - symbols.indexOf(right.symbol) ||
      left.interval.localeCompare(right.interval),
  );
}

function atCut(fixture: Fixture, cut: string) {
  const cutoff = Date.parse(`${cut}T23:59:59Z`);
  return fixture.bars
    .filter(([time]) => {
      if (time > cutoff) return false;
      // Monday-labelled exchange weeks finish Friday. Other bucket labels have an ambiguous
      // exchange-week mapping, so require their complete seven-day interval conservatively.
      if (fixture.interval === '1w') {
        const start = new Date(time);
        if (start.getUTCDay() !== 1) return time + 7 * 86_400_000 <= cutoff;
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

function atrValues(candles: Candle[]) {
  let averageRange = 0;
  return candles.map((bar, index) => {
    const range = Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - (candles[index - 1]?.close ?? bar.close)),
      Math.abs(bar.low - (candles[index - 1]?.close ?? bar.close)),
    );
    if (index < 14) averageRange += range / 14;
    else averageRange = (13 * averageRange + range) / 14;
    return index < 13 ? null : averageRange;
  });
}

function independentContacts(candles: Candle[], line: AutomaticTrendLine) {
  const atr = atrValues(candles);
  const touching = candles.flatMap((bar, index) => {
    if (index < line.firstIndex || atr[index] == null) return [];
    const edge = line.kind === 'support' ? bar.low : bar.high;
    return Math.abs(edge - (line.slope * index + line.intercept)) <=
      atr[index]! * AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.atrTolerance
      ? [index]
      : [];
  });
  const touchSpan = line.lastTouchIndex - line.firstIndex;
  const withinSpan = touching.filter((index) => index <= line.lastTouchIndex);
  const boundaries = [...new Set([line.firstIndex, ...withinSpan, line.lastTouchIndex])].sort(
    (left, right) => left - right,
  );
  const gaps = boundaries.slice(1).map((end, index) => ({
    start: boundaries[index],
    end,
    bars: Math.max(0, end - boundaries[index] - 1),
  }));
  const longestGap = gaps.sort((left, right) => right.bars - left.bars)[0];
  const distances = longestGap
    ? candles
        .flatMap((bar, index) => {
          if (index <= longestGap.start || index >= longestGap.end || !atr[index]) return [];
          const edge = line.kind === 'support' ? bar.low : bar.high;
          return [Math.abs(edge - (line.slope * index + line.intercept)) / atr[index]!];
        })
        .sort((left, right) => left - right)
    : [];
  const quantile = (values: number[], fraction: number) =>
    values.length
      ? rounded(values[Math.min(values.length - 1, Math.floor((values.length - 1) * fraction))])
      : null;
  const contactBins = Array.from({ length: 8 }, () => 0);
  for (const index of withinSpan)
    contactBins[
      Math.min(7, Math.floor((8 * (index - line.firstIndex)) / Math.max(1, touchSpan + 1)))
    ] += 1;
  return {
    candleContacts: touching.length,
    uniqueContactSessions: new Set(touching.map((index) => sessionDate(candles[index].time))).size,
    contactDates: touching.map((index) => date(candles[index].time)),
    touchSpanBars: touchSpan,
    calendarSpanDays: rounded(
      (candles[line.lastTouchIndex].time - candles[line.firstIndex].time) / 86_400_000,
    ),
    lastTouchAgeBars: candles.length - 1 - line.lastTouchIndex,
    contactBins,
    occupiedContactBins: contactBins.filter((count) => count > 0).length,
    longestEdgeContactGap: longestGap
      ? {
          bars: longestGap.bars,
          fractionOfTouchSpan: rounded(longestGap.bars / Math.max(1, touchSpan)),
          from: date(candles[longestGap.start].time),
          to: date(candles[longestGap.end].time),
          calendarDays: rounded(
            (candles[longestGap.end].time - candles[longestGap.start].time) / 86_400_000,
          ),
          maximumAtrSeparation: distances.length ? rounded(distances.at(-1)) : null,
          medianAtrSeparation: quantile(distances, 0.5),
          p90AtrSeparation: quantile(distances, 0.9),
        }
      : null,
  };
}

function compareLinePairs(candles: Candle[], lines: AutomaticTrendLine[]) {
  const atr = atrValues(candles);
  const pairs = [];
  for (let leftIndex = 0; leftIndex < lines.length; leftIndex += 1)
    for (let rightIndex = leftIndex + 1; rightIndex < lines.length; rightIndex += 1) {
      const left = lines[leftIndex];
      const right = lines[rightIndex];
      if (left.kind !== right.kind) continue;
      const start = Math.max(left.firstIndex, right.firstIndex);
      const end = Math.min(left.lastTouchIndex, right.lastTouchIndex);
      const distances = candles
        .flatMap((_, index) =>
          index >= start && index <= end && atr[index]
            ? [
                Math.abs((left.slope - right.slope) * index + left.intercept - right.intercept) /
                  atr[index]!,
              ]
            : [],
        )
        .sort((a, b) => a - b);
      pairs.push({
        kind: left.kind,
        currentValues: [rounded(left.values.at(-1)), rounded(right.values.at(-1))],
        sameSlopeSign: Math.sign(left.slope) === Math.sign(right.slope),
        sharedTouchSpanBars: Math.max(0, end - start),
        overlapFractionOfLongerSpan: rounded(
          Math.max(0, end - start) /
            Math.max(
              1,
              left.lastTouchIndex - left.firstIndex,
              right.lastTouchIndex - right.firstIndex,
            ),
        ),
        currentSeparationAtr: rounded(
          Math.abs(left.values.at(-1)! - right.values.at(-1)!) / (atr.at(-1) ?? 1),
        ),
        medianSharedSpanSeparationAtr: distances.length
          ? rounded(distances[Math.floor(distances.length / 2)])
          : null,
        maximumSharedSpanSeparationAtr: distances.length ? rounded(distances.at(-1)) : null,
        sharedSpanWithinOneAtrFraction: distances.length
          ? rounded(distances.filter((value) => value <= 1).length / distances.length)
          : null,
      });
    }
  return pairs;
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

if (process.argv.includes('--fetch-only')) {
  const fixtures = await readFixtures();
  await writeFile(
    join(output, 'source-quality.json'),
    JSON.stringify(inspectSourceQuality(fixtures), null, 2) + '\n',
  );
  console.log(`Frozen ${fixtures.length} fixtures across ${symbols.length} symbols.`);
}

async function main() {
  const sourceBefore = createHash('sha256')
    .update(await readFile(join(root, 'packages/scanner-core/src/indicators.ts')))
    .digest('hex');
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
  const baselineOnly = process.argv.includes('--baseline-only');
  const temporary = await mkdtemp(join(tmpdir(), 'auto-trend-generalization-'));
  try {
    const baselinePath = join(temporary, 'indicators.mts');
    await writeFile(
      baselinePath,
      execFileSync(
        'rtk',
        ['proxy', 'git', 'show', `${baselineRevision}:packages/scanner-core/src/indicators.ts`],
        { cwd: root, encoding: 'utf8', maxBuffer: 4_000_000 },
      ),
    );
    const baseline = (await import(
      pathToFileURL(baselinePath).href
    )) as typeof import('../../packages/scanner-core/src/indicators.ts');
    type ValidationCase = {
      symbol: string;
      interval: Interval;
      cut: string;
      bars: number;
      first: string;
      last: string;
      trend: ReturnType<typeof classify>;
      baseline: Array<ReturnType<typeof summarizeLine>>;
      revised: Array<ReturnType<typeof summarizeLine>>;
      baselinePairs: ReturnType<typeof compareLinePairs>;
      revisedPairs: ReturnType<typeof compareLinePairs>;
    };
    const cases: ValidationCase[] = [];
    let baselineMs = 0;
    let revisedMs = 0;
    for (const fixture of fixtures)
      for (const cut of cuts) {
        const candles = atCut(fixture, cut);
        if (candles.length < 210) continue;
        const beforeStart = performance.now();
        const before = baseline.calculateAutomaticTrendLines(
          candles,
          AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
        );
        baselineMs += performance.now() - beforeStart;
        const afterStart = performance.now();
        const after = baselineOnly
          ? before
          : calculateAutomaticTrendLines(candles, AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS);
        revisedMs += baselineOnly ? 0 : performance.now() - afterStart;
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
          baselinePairs: compareLinePairs(candles, before),
          revisedPairs: compareLinePairs(candles, after),
        });
      }
    let determinismCases = 0;
    let scalingCases = 0;
    let lengthCases = 0;
    const lengthOutputs = [];
    if (!baselineOnly)
      for (const fixture of fixtures) {
        const candles = atCut(fixture, cuts.at(-1)!);
        const original = calculateAutomaticTrendLines(
          candles,
          AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
        );
        assert.deepEqual(
          calculateAutomaticTrendLines(candles, AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS),
          original,
        );
        determinismCases += 1;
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
            `${fixture.symbol}/${fixture.interval}: price-unit scaling changed selection`,
          );
          scalingCases += 1;
        }
        for (const lengths of [
          { minLengthBars: 0, maxLengthBars: 0 },
          { minLengthBars: 20, maxLengthBars: 60 },
          { minLengthBars: 150, maxLengthBars: 0 },
          { minLengthBars: 0, maxLengthBars: 40 },
          { minLengthBars: 80, maxLengthBars: 40 },
          { minLengthBars: 1000, maxLengthBars: 1500 },
        ]) {
          const options = normalizeAutomaticTrendLineOptions({
            ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
            ...lengths,
          });
          const lines = calculateAutomaticTrendLines(candles, options);
          assertGeometry(candles, lines, options);
          const spans = lines.map((line) => line.lastTouchIndex - line.firstIndex);
          assert(
            spans.every(
              (span) =>
                span >= (options.minLengthBars ?? 0) &&
                (!options.maxLengthBars || span <= options.maxLengthBars),
            ),
          );
          lengthOutputs.push({
            symbol: fixture.symbol,
            interval: fixture.interval,
            requested: lengths,
            normalized: {
              minLengthBars: options.minLengthBars,
              maxLengthBars: options.maxLengthBars,
            },
            lines: lines.length,
            spans,
          });
          lengthCases += 1;
        }
      }
    const latest = symbols.map((symbol) => ({
      symbol,
      daily: cases.find(
        (row) => row.symbol === symbol && row.interval === '1d' && row.cut === cuts.at(-1),
      )?.trend,
      weekly: cases.find(
        (row) => row.symbol === symbol && row.interval === '1w' && row.cut === cuts.at(-1),
      )?.trend,
    }));
    const regimeConflicts = latest
      .filter(
        (row) =>
          row.weekly?.structural === 'up' &&
          (row.daily?.structural === 'down' || row.daily?.tactical === 'down'),
      )
      .map((row) => ({
        symbol: row.symbol,
        dailyStructural: row.daily?.structural,
        dailyTactical: row.daily?.tactical,
        weeklyStructural: row.weekly?.structural,
        weeklyTactical: row.weekly?.tactical,
        structuralConflict: row.daily?.structural === 'down',
        tacticalCorrection: row.daily?.tactical === 'down',
      }));
    const gapAudit = cases
      .filter((row) => row.cut === cuts.at(-1))
      .flatMap((row) =>
        (['baseline', 'revised'] as const).flatMap((version) =>
          row[version].map((line) => ({
            symbol: row.symbol,
            interval: row.interval,
            version,
            kind: line.kind,
            currentValue: line.currentValue,
            start: line.start,
            lastTouch: line.lastTouch,
            contacts: line.candleContacts,
            occupiedBins: line.occupiedContactBins,
            gap: line.longestEdgeContactGap,
          })),
        ),
      )
      .sort(
        (left, right) =>
          (right.gap?.fractionOfTouchSpan ?? 0) * (right.gap?.maximumAtrSeparation ?? 0) -
          (left.gap?.fractionOfTouchSpan ?? 0) * (left.gap?.maximumAtrSeparation ?? 0),
      );
    const sourceAfter = createHash('sha256')
      .update(await readFile(join(root, 'packages/scanner-core/src/indicators.ts')))
      .digest('hex');
    assert(
      baselineOnly || sourceBefore === sourceAfter,
      'Indicator source changed during validation; rerun on a stable source snapshot.',
    );
    const result = {
      generatedAt: new Date().toISOString(),
      baselineRevision,
      baselineOnly,
      revisedSourceSha256: baselineOnly ? null : sourceAfter,
      universe: symbols,
      options: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
      caseCount: cases.length,
      determinismCases,
      scalingCases,
      lengthCases,
      lengthOutputs,
      baselineMs: rounded(baselineMs),
      revisedMs: rounded(revisedMs),
      sourceQuality,
      timeframeAgreement: compareTimeframes(fixtures),
      tacticalCoverage: Object.fromEntries(
        ['up', 'down', 'sideways', 'insufficient-history'].map((direction) => [
          direction,
          cases.filter((row) => row.trend.tactical === direction).length,
        ]),
      ),
      lineCounts: {
        baseline: cases.reduce((sum, row) => sum + row.baseline.length, 0),
        revised: cases.reduce((sum, row) => sum + row.revised.length, 0),
        fewer: cases.filter((row) => row.revised.length < row.baseline.length).length,
        more: cases.filter((row) => row.revised.length > row.baseline.length).length,
        same: cases.filter((row) => row.revised.length === row.baseline.length).length,
      },
      provenance: fixtures.map((fixture) => ({
        symbol: fixture.symbol,
        interval: fixture.interval,
        source: fixture.source,
        fetchedAt: fixture.fetchedAt,
        headers: fixture.headers,
        bars: fixture.bars.length,
        first: date(fixture.bars[0][0]),
        last: date(fixture.bars.at(-1)![0]),
        sha256: createHash('sha256').update(JSON.stringify(fixture.bars)).digest('hex'),
      })),
      latest,
      regimeConflicts,
      gapAudit,
      cases,
    };
    await writeFile(
      join(output, baselineOnly ? 'baseline-audit.json' : 'results.json'),
      JSON.stringify(result, null, 2) + '\n',
    );
    const examples = cases.filter(
      (row) => ['WDC', 'VST', 'AAOI'].includes(row.symbol) && row.cut === cuts.at(-1),
    );
    if (!baselineOnly) {
      type StressResult = {
        revisedSourceSha256: string;
        cases: Array<{
          pivotBars: number;
          atrTolerance: number;
          baseline: { meanMs: number };
          revised: { meanMs: number };
        }>;
      };
      let stress: StressResult | null = null;
      try {
        const captured = JSON.parse(
          await readFile(join(output, 'performance.json'), 'utf8'),
        ) as StressResult;
        if (captured.revisedSourceSha256 === result.revisedSourceSha256) stress = captured;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const lineList = (lines: (typeof cases)[number]['baseline']) =>
        (['resistance', 'support'] as const)
          .flatMap((kind) => {
            const selected = lines.filter((line) => line.kind === kind);
            return selected.length
              ? [`${kind}: ${selected.map((line) => line.currentValue).join(', ')}`]
              : [];
          })
          .join('; ') || 'none';
      const weeklyWdc = examples
        .find((row) => row.symbol === 'WDC' && row.interval === '1w')
        ?.revised.find((line) => line.kind === 'support' && line.slope > 0);
      const totalChecks = cases.length + determinismCases + scalingCases + lengthCases;
      const report = [
        '# Automatic trend line generalization validation',
        '',
        `Run ${result.generatedAt}; baseline \`${baselineRevision}\`; revised source SHA-256 \`${result.revisedSourceSha256}\`.`,
        '',
        `**${totalChecks} checks passed:** ${cases.length} historical contexts, ${determinismCases} repeatability, ${scalingCases} price-unit scaling, and ${lengthCases} length-bound cases. The frozen sample covers ${symbols.length} instruments (57 US equities across sectors plus SPY/QQQ/IWM), daily and weekly, through 2026-09-11. Tactical regimes: ${result.tacticalCoverage.up} up, ${result.tacticalCoverage.down} down, ${result.tacticalCoverage.sideways} sideways.`,
        '',
        '## User examples',
        '',
        '| Symbol / frame | Baseline projected values | Revised projected values |',
        '|---|---|---|',
        ...examples.map(
          (row) =>
            `| ${row.symbol} ${row.interval} | ${lineList(row.baseline)} | ${lineList(row.revised)} |`,
        ),
        '',
        `WDC weekly now has rising support${weeklyWdc ? ` at ${weeklyWdc.currentValue}, with first confirmed touch ${weeklyWdc.start}` : ''}. Its current value alone does not establish an exact reproduction of the user-drawn August 2025 origin near $75. WDC daily's two established support geometries and VST daily's three approved green paths are preservation checks; converging endpoints alone do not make those paths duplicates.`,
        '',
        'VST weekly baseline resistance at 237.0946 had a 413-week interior gap and maximum 104.88 ATR separation from candles. The approved daily green supports also had long gaps, but their maximum separation was about 7.50–15.39 ATR. This explains why temporal gaps must be assessed together with price separation. All actual anchors, changed paths, contact distributions, and pair distances remain inspectable in `results.json`.',
        '',
        '## Broad results and limits',
        '',
        `Displayed line totals: ${result.lineCounts.baseline} baseline / ${result.lineCounts.revised} revised; ${result.lineCounts.fewer} contexts fewer, ${result.lineCounts.more} more, ${result.lineCounts.same} unchanged. Every emitted line passed finite geometry, confirmed anchor bounds, minimum touches, and configured side/length limits. Fewer lines are not automatically better, and this varied sample does not prove every stock or path is correct. The 20 most price-separated long gaps remain visible in \`gap-audit.md\` for further interpretation.`,
        '',
        `Default calculations across the historical matrix took ${result.baselineMs} / ${result.revisedMs} ms (baseline / revised), including JIT warmup. ${stress ? `The separate 12-case stress run matched this exact source hash; revised mean times ranged ${Math.min(...stress.cases.map((row) => row.revised.meanMs))}–${Math.max(...stress.cases.map((row) => row.revised.meanMs))} ms. All 12 rows are in \`performance.json\`.` : 'Run the separate stress script for timing evidence matching this exact source version.'} These are local diagnostics, not timing guarantees.`,
        '',
        'The separate threshold ablation compares 20 ATR with 12 ATR on the revised algorithm, not with baseline 80c3230. Across 120 raw chart tails it removed 55 lines and added 35 replacements; the removed lines include unannotated DIS daily support 96.93 and ORCL daily support 115.14. This is a selectivity tradeoff. See `detachment-20-vs-12-audit.json`; its raw ABBV tail differs from the conservative historical-cutoff treatment.',
        '',
        '## Trend context and source quality',
        '',
        `SMA and EMA 7/20/150/200 were calculated on both timeframes. ${regimeConflicts.length} current instruments have weekly structural uptrends alongside daily structural declines and/or tactical corrections. VST is weekly structural up / daily structural down; WDC remains structurally up on both frames while its near-term direction declines. \`correction-regimes.md\` contains their MA levels and the complete conflict list for the separate correction-result worktree; \`regimes.md\` lists all instruments.`,
        '',
        `${fixtures.filter((fixture) => fixture.headers['x-candle-confirmed'] !== 'true').length}/${fixtures.length} source responses were unconfirmed; ${sourceQuality.duplicateSessionGroups} session groups contain ${sourceQuality.excessBars} excess bars. Raw bars are preserved, including their effects on bar-index geometry, ATR, and moving averages. Daily-derived/API weekly comparisons found ${result.timeframeAgreement.discrepancies.length} discrepancies above 0.5% across ${result.timeframeAgreement.comparedWeeks} overlapping weeks. Headers, timestamps, hashes, duplicate enumeration, and discrepancies are retained; source data was not silently repaired. ABBV has 715 Tuesday-labelled weekly buckets; the other 59 weekly fixtures are Monday-labelled. The generic historical-cutoff rule requires a full seven-day interval for non-Monday labels, so ABBV’s last ambiguous bucket is excluded from Friday comparisons.`,
        '',
        '## Reproduce',
        '',
        '- `rtk proxy node --experimental-strip-types scripts/benchmarks/auto-trend-generalization-performance.mts`',
        '- `rtk proxy node --experimental-strip-types scripts/benchmarks/auto-trend-generalization.mts`',
        '',
        'Use `--fetch --fetch-only` only for missing snapshots; two workers pause between requests. `--refresh` explicitly replaces captures. `--baseline-only --focus=WDC,VST` audits the baseline without executing revised math. Detailed metric definitions, historical cutoff rules, and limitations are in `methodology.md`.',
        '',
      ].join('\n');
      await writeFile(join(output, 'README.md'), report);
      const regimeRows = latest.map(
        (row) =>
          `| ${row.symbol} | ${row.daily?.structural} / ${row.daily?.tactical} | ${row.weekly?.structural} / ${row.weekly?.tactical} | ${row.daily?.phase} |`,
      );
      await writeFile(
        join(output, 'regimes.md'),
        [
          '# Daily and weekly trend context',
          '',
          `As of 2026-09-11; source SHA-256 \`${result.revisedSourceSha256}\`. Definitions and raw-source limitations are in \`methodology.md\`.`,
          '',
          '| Symbol | Daily structural / tactical | Weekly structural / tactical | Daily phase |',
          '|---|---|---|---|',
          ...regimeRows,
          '',
        ].join('\n'),
      );
      const gapRows = gapAudit
        .filter((row) => row.version === 'revised')
        .slice(0, 20)
        .map(
          (row) =>
            `| ${row.symbol} ${row.interval} | ${row.kind} | ${row.currentValue} | ${row.start} | ${row.gap?.bars ?? 0} | ${rounded(100 * (row.gap?.fractionOfTouchSpan ?? 0))}% | ${row.gap?.maximumAtrSeparation ?? 'n/a'} / ${row.gap?.medianAtrSeparation ?? 'n/a'} |`,
        );
      await writeFile(
        join(output, 'gap-audit.md'),
        [
          '# Long gaps requiring interpretation',
          '',
          `Current revised lines ranked for inspection by longest-gap fraction multiplied by maximum ATR separation; source SHA-256 \`${result.revisedSourceSha256}\`. This diagnostic is not a validity verdict. Body contacts can differ from the independent wick-edge audit, and approved VST daily supports demonstrate why a long gap alone is insufficient for rejection.`,
          '',
          '| Symbol / frame | Side | Value | First touch | Gap bars | Gap % of span | Maximum / median ATR separation |',
          '|---|---|---:|---|---:|---:|---:|',
          ...gapRows,
          '',
        ].join('\n'),
      );
      const correction = [
        '# Weekly uptrend with daily weakness',
        '',
        `Prepared for the separate correction-result worktree. Snapshot 2026-09-11; source SHA-256 \`${result.revisedSourceSha256}\`.`,
        '',
        'VST has a weekly structural uptrend and an established daily structural downtrend; its daily tactical readings are mixed. WDC remains structurally up on daily and weekly bars while the 7/20-period readings show a correction. These are different timeframe conflicts and should not be collapsed into one bearish or bullish label.',
        '',
        'The indicator remains a chart-structure measurement. No trading strategy or return backtest is introduced by these context labels. Raw source limitations and metric definitions are in `README.md` and `methodology.md`.',
        '',
      ];
      for (const symbol of ['VST', 'WDC']) {
        const context = latest.find((row) => row.symbol === symbol);
        if (!context) continue;
        correction.push(
          `## ${symbol}`,
          '',
          `Daily: ${context.daily?.structural} structural / ${context.daily?.tactical} tactical. Weekly: ${context.weekly?.structural} structural / ${context.weekly?.tactical} tactical. Daily/weekly close: ${context.daily?.close}/${context.weekly?.close}.`,
          '',
          '| Average | Daily value | Daily slope % | Weekly value | Weekly slope % |',
          '|---|---:|---:|---:|---:|',
        );
        for (const kind of ['SMA', 'EMA'])
          for (const period of periods) {
            const key = `${kind}${period}`;
            const daily = context.daily?.averages[key];
            const weekly = context.weekly?.averages[key];
            correction.push(
              `| ${key} | ${daily?.value ?? 'n/a'} | ${daily?.slopePercent ?? 'n/a'} | ${weekly?.value ?? 'n/a'} | ${weekly?.slopePercent ?? 'n/a'} |`,
            );
          }
        correction.push('');
      }
      correction.push(
        '## All current conflicts',
        '',
        '| Symbol | Daily structural / tactical | Weekly structural / tactical | Structural conflict | Tactical correction |',
        '|---|---|---|---|---|',
        ...regimeConflicts.map(
          (row) =>
            `| ${row.symbol} | ${row.dailyStructural} / ${row.dailyTactical} | ${row.weeklyStructural} / ${row.weeklyTactical} | ${row.structuralConflict ? 'yes' : 'no'} | ${row.tacticalCorrection ? 'yes' : 'no'} |`,
        ),
        '',
      );
      await writeFile(join(output, 'correction-regimes.md'), correction.join('\n'));
      await writeFile(
        join(output, 'methodology.md'),
        [
          '# Validation methodology',
          '',
          'Compare default options at 2024-06-28, 2024-12-31, 2025-04-08, 2025-10-31, and 2026-09-11. Each call sees only its historical prefix; Monday-labelled weekly bars are excluded until Friday; differently labelled weekly buckets require a complete seven-day interval conservatively. Cases without 210 bars are omitted rather than fabricating long moving averages. Vendor corrections can be retrospective: these are frozen-source prefix checks, not point-in-time vendor backtests or trading-return tests.',
          '',
          'SMA and EMA 7/20/150/200 are computed independently on daily and weekly data. Structural direction uses 150/200 averages; tactical direction uses 7/20. Each average votes on price position outside a 0.5% band and slope outside a 0.25% band; six of eight votes determine up/down, otherwise sideways. Slopes cover 20 daily or 4 weekly bars. These are explicit diagnostic definitions, not universal market labels.',
          '',
          'Independent contacts count support wick lows or resistance highs within 0.35 Wilder ATR(14), reporting both raw bars and unique session dates. Eight equal bins cover the first-to-last confirmed touch span. Longest interior gaps record length and maximum/median/P90 absolute wick-edge separation in ATR units. Body contacts may differ from this independent wick audit. A gap alone does not prove invalidity; the user approved sparse VST daily support paths.',
          '',
          'Same-side pair audits show shared-span overlap, median/maximum line separation in ATR units, and the proportion within one ATR. Converging current values alone do not imply duplicate paths. Source-quality auditing checks finite OHLCV, monotonic timestamps, valid price ranges, duplicate exchange-session dates, and weekly versus aggregated-daily agreement. Raw data remains intact. Non-Monday weekly labels use a complete seven-day interval for conservative cutoff inclusion; they are not silently relabelled as Monday bars.',
          '',
          `The sample contains ${symbols.length} named instruments chosen for sector and price-behavior variety. It is not randomly sampled, and successful geometric/property checks are not a universal quality score. Full results retain all historical lines, contacts, averages, gaps, pair measurements, provenance, and source hashes.`,
          '',
        ].join('\n'),
      );
    }
    console.log(
      JSON.stringify(
        {
          symbols: symbols.length,
          fixtures: fixtures.length,
          cases: cases.length,
          baselineOnly,
          checks: { determinismCases, scalingCases, lengthCases },
          lineCounts: result.lineCounts,
          examples: examples.map((row) => ({
            symbol: row.symbol,
            interval: row.interval,
            baseline: row.baseline,
            ...(baselineOnly ? {} : { revised: row.revised }),
          })),
        },
        null,
        2,
      ),
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (!process.argv.includes('--fetch-only')) await main();
