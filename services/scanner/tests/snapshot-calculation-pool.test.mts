import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer, get } from 'node:http';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  normalizeAutomaticTrendLineOptions,
  scannerProScriptReadyColumn,
  scannerVolumeZoneOptionsSuffix,
  scannerVwapSnapshotValues,
  type Candle,
  type VolumeZoneOptions,
} from '../../../packages/scanner-core/src/index.ts';
import { computeSeriesMetrics } from '../src/metrics.ts';
import { calculateSnapshotMetrics, type SnapshotCalculation } from '../src/snapshot-calculation.ts';
import { SnapshotCalculationPool } from '../src/snapshot-calculation-pool.ts';
import { AAPL_DAILY_BARS } from './fixtures/aapl-daily.ts';

const DAY = 86_400_000;
const HOUR = 3_600_000;

const request = (overrides: Partial<SnapshotCalculation>): SnapshotCalculation => ({
  candles: [],
  venue: 'stocks',
  interval: '1d',
  metricBars: 1_000,
  usSession: false,
  isCompleteVwapHistory: true,
  trendlineOptions: [],
  volumeZoneOptions: [],
  studies: [],
  ...overrides,
});

/** A smooth daily ramp with a 15,000-bar trend-line lookback: the heaviest registered geometry. */
const calculation = (bars: number): SnapshotCalculation =>
  request({
    candles: Array.from({ length: bars }, (_, index) => {
      const close = 100 + index * 0.01 + Math.sin(index / 11) * 4;
      return {
        time: Date.UTC(1966, 0, 1) + index * DAY,
        open: close,
        high: close + 1,
        low: close - 1,
        close,
        volume: 100_000,
      };
    }),
    trendlineOptions: [
      normalizeAutomaticTrendLineOptions({
        pivotBars: 8,
        lookbackBars: 15000,
        minTouches: 3,
        maxLinesPerSide: 3,
        atrTolerance: 0.4,
        minLengthBars: 0,
        maxLengthBars: 15000,
      }),
    ],
  });

/** Real AAPL bars tiled over a slow drift, as snapshot-keys.test.mts builds them. */
const dailySeries = (bars: number): Candle[] =>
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

/** Regular-session hourly bars in New York summer time, Monday to Friday. */
const sessionHourly = (): Candle[] => {
  const candles: Candle[] = [];
  for (let day = Date.UTC(2026, 2, 16); day <= Date.UTC(2026, 8, 25); day += DAY) {
    const weekday = new Date(day).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (let hour = 0; hour < 7; hour += 1) {
      const index = candles.length;
      const close = 100 + Math.sin(index / 9) * 5 + index * 0.01;
      candles.push({
        time: day + (13 * 60 + 30) * 60_000 + hour * HOUR,
        open: close - Math.cos(index / 3),
        high: close + 1.5,
        low: close - 1.5 - (index % 5) * 0.2,
        close,
        volume: 1_000 + (index % 17) * 50,
      });
    }
  }
  return candles;
};

/** Monday bars keyed at 00:00 New York, as the lake stores 1w. */
const weeklyRows = (count: number): Candle[] =>
  Array.from({ length: count }, (_, index) => ({
    time: Date.parse('2024-01-01T05:00:00Z') + index * 7 * DAY,
    open: 100 + index,
    high: 101 + index * 2,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1_000 + index,
  }));

/** The geometry `/scanner` pre-fills a new zone filter with. */
const ZONE_GEOMETRY: VolumeZoneOptions = {
  pivotBars: 20,
  maxLevels: 8,
  minScore: 2,
  lookbackBars: 300,
  fibWeightPercent: 30,
  mergePercent: 3.31,
};

const STUDY = {
  indicatorId: 'aaaaaaaa-0000-4000-8000-000000000001',
  sourceHash: 'f18a3415af9b',
  source: `indicator "Moving average cross"
overlay = true
fast = sma(close, 10)
slow = sma(close, 30)
buy_signal = crossover(fast, slow)
sell_signal = crossunder(fast, slow)

plotshape buy_signal triangle_up below
plotshape sell_signal triangle_down above`,
};

/**
 * Every request through real worker threads must come back equal to the inline result, and
 * serialize to the same JSON `upsertSnapshotRows` stores.
 */
const calculateBothWays = async (requests: SnapshotCalculation[]) => {
  const direct = requests.map((entry) => calculateSnapshotMetrics(entry));
  const pool = new SnapshotCalculationPool(2, requests.length);
  try {
    const pooled = await Promise.all(requests.map((entry) => pool.calculate(entry)));
    assert.deepEqual(pooled, direct);
    assert.equal(JSON.stringify(pooled), JSON.stringify(direct));
    return direct;
  } finally {
    await pool.close();
  }
};

const workerModule = (source: string): URL =>
  new URL(`data:text/javascript,${encodeURIComponent(source)}`);

const probeHttp = (port: number): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const probe = get(`http://127.0.0.1:${port}/health`, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => resolve(body));
    });
    probe.on('error', reject);
    probe.setTimeout(1_000, () => probe.destroy(new Error('HTTP blocked by snapshot calculation')));
  });

test('a daily row with zones, trend lines, a study and earnings is identical through the pool', async () => {
  const candles = dailySeries(1_500);
  const [metrics] = await calculateBothWays([
    request({
      candles,
      extremes: {
        high: Math.max(...candles.map((candle) => candle.high)),
        low: Math.min(...candles.map((candle) => candle.low)),
      },
      earningsTime: candles[1_400].time + 21 * HOUR,
      trendlineOptions: [
        AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
        { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, pivotBars: 7 },
      ],
      volumeZoneOptions: [ZONE_GEOMETRY],
      studies: [STUDY],
    }),
  ]);
  // The equality above is only worth something if these paths actually wrote values.
  assert.ok(metrics);
  const suffix = scannerVolumeZoneOptionsSuffix(ZONE_GEOMETRY);
  assert.equal(metrics.values[`SRVZOK${suffix}`], 1);
  assert.equal(typeof metrics.values[`SRVZS${suffix}`], 'number');
  assert.equal(metrics.values.SRVZOK, 1);
  assert.equal(typeof metrics.values['SNRS@34|1M'], 'number');
  assert.ok(Object.keys(metrics.values).some((key) => /^ATL[SR]$/.test(key)), 'a trend line');
  assert.equal(metrics.values[scannerProScriptReadyColumn(STUDY.indicatorId, STUDY.sourceHash)], 1);
  assert.equal(typeof metrics.values['VWAP@E'], 'number');
  assert.equal(typeof metrics.previousValues['VWAP@Y'], 'number');
  assert.equal(typeof metrics.values['High.All'], 'number');
});

test('an hourly US-session stock row is identical through the pool', async () => {
  const candles = sessionHourly();
  const [session, noSession] = await calculateBothWays([
    request({ candles, interval: '1h', usSession: true, isCompleteVwapHistory: false }),
    request({ candles, interval: '1h', usSession: false, isCompleteVwapHistory: false }),
  ]);
  assert.equal(session?.values['Candle.Ready|120'], 1);
  assert.equal(session?.values['Candle.Ready|240'], 1);
  assert.equal(noSession?.values['Candle.Ready|120'], undefined, 'the flag must cross the thread');
});

test('a weekly row with a complete VWAP history is identical through the pool', async () => {
  const candles = weeklyRows(120);
  const earningsTime = Date.parse('2025-07-30T20:33:00Z');
  const [complete, partial] = await calculateBothWays([
    request({ candles, interval: '1w', isCompleteVwapHistory: true, earningsTime }),
    request({ candles, interval: '1w', isCompleteVwapHistory: false, earningsTime }),
  ]);
  assert.equal(typeof complete?.values['VWAP@100Y'], 'number');
  assert.equal(typeof complete?.previousValues['VWAP@10Y'], 'number');
  assert.equal(typeof complete?.values['VWAP@E'], 'number');
  assert.equal(partial?.values['VWAP@100Y'], undefined, 'the flag must cross the thread');
});

test('a round-the-clock 4h stock row is dated in New York time, inline and through the pool', async () => {
  // Bars every four hours from 00:00 UTC: the 00:00 bar is the previous evening in New York, so the
  // day a bar falls on, and with it the performance windows and the anchored VWAP periods, depend
  // on the venue time zone reaching both calls.
  const candles = Array.from({ length: 1_200 }, (_, index) => {
    const close = 100 + index * 0.05 + Math.sin(index / 5) * 3;
    return {
      time: Date.UTC(2026, 2, 1) + index * 4 * HOUR,
      open: close - 0.5,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1_000 + index,
    };
  });
  const [metrics] = await calculateBothWays([
    request({ candles, interval: '4h', isCompleteVwapHistory: false }),
  ]);
  const tail = candles.slice(-1_000);
  const newYork = computeSeriesMetrics(tail, undefined, 'America/New_York');
  const utc = computeSeriesMetrics(tail);
  const newYorkVwap = scannerVwapSnapshotValues(candles, {
    timeZone: 'America/New_York',
    isCompleteHistory: false,
  });
  const utcVwap = scannerVwapSnapshotValues(candles, { timeZone: 'Etc/UTC', isCompleteHistory: false });
  for (const key of ['Perf.W', 'Perf.1M', 'Perf.3M']) {
    // Without this the fixture would not tell the two zones apart.
    assert.notEqual(newYork?.values[key], utc?.values[key], key);
    assert.equal(metrics?.values[key], newYork?.values[key], key);
  }
  for (const key of ['VWAP@W', 'VWAP@M', 'VWAP@Q']) {
    assert.notEqual(newYorkVwap.values[key], utcVwap.values[key], key);
    assert.equal(metrics?.values[key], newYorkVwap.values[key], key);
  }
});

test('one-bar and empty series match the inline result through the pool', async () => {
  const [oneBar, empty] = await calculateBothWays([
    request({ candles: dailySeries(1), trendlineOptions: [AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS] }),
    request({ candles: [] }),
  ]);
  assert.equal(oneBar?.values['Candle.Ready'], 1);
  assert.equal(oneBar?.values.ATLOK, 1);
  assert.equal(empty, null);
});

test('two 15,100-bar calculations run on worker threads and match the inline result', { timeout: 60_000 }, async (context) => {
  const heavy = calculation(15_100);
  const start = performance.now();
  const expected = calculateSnapshotMetrics(heavy);
  const inlineMs = performance.now() - start;
  const pool = new SnapshotCalculationPool(2, 2);
  const server = createServer((_request, response) => response.end('ready'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    let finished = false;
    const jobs = Promise.all([pool.calculate(heavy), pool.calculate(heavy)]).finally(() => {
      finished = true;
    });
    // Evidence only: how the event loop answered while the threads computed. Whether any probe
    // lands before the jobs finish depends on the machine, so nothing is asserted on the count.
    const timings: number[] = [];
    while (!finished) {
      const probeStart = performance.now();
      assert.equal(await probeHttp(address.port), 'ready');
      if (!finished) timings.push(performance.now() - probeStart);
      await delay(10);
    }
    for (const actual of await jobs) assert.deepEqual(actual, expected);
    context.diagnostic(
      `inline ${inlineMs.toFixed(0)} ms; ${timings.length} HTTP probes during the pooled run, ` +
        `max ${Math.max(0, ...timings).toFixed(1)} ms`,
    );
  } finally {
    await pool.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('HTTP answers while a calculation thread is busy', async () => {
  // The thread spins until released, so "still running" is a fact rather than a race with a clock.
  const pool = new SnapshotCalculationPool(
    1,
    1,
    workerModule(`
    import { parentPort } from 'node:worker_threads';
    parentPort.on('message', (request) => {
      Atomics.store(request.gate, 0, 1);
      while (Atomics.load(request.gate, 1) === 0) {}
      parentPort.postMessage({ metrics: null });
    });
  `),
  );
  const gate = new Int32Array(new SharedArrayBuffer(8));
  const server = createServer((_request, response) => response.end('ready'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    let finished = false;
    const job = pool.calculate({ ...calculation(2), gate } as SnapshotCalculation).finally(() => {
      finished = true;
    });
    const deadline = Date.now() + 5_000;
    while (Atomics.load(gate, 0) === 0) {
      assert.ok(Date.now() < deadline, 'the thread must start the calculation');
      await delay(5);
    }
    for (let probe = 0; probe < 3; probe += 1) {
      const start = performance.now();
      assert.equal(await probeHttp(address.port), 'ready');
      assert.ok(performance.now() - start < 1_000);
      assert.equal(finished, false, 'the calculation must still be running');
    }
    Atomics.store(gate, 1, 1);
    assert.equal(await job, null);
  } finally {
    Atomics.store(gate, 1, 1);
    await pool.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('pool bounds active plus queued work and cancels both promptly on stop', async () => {
  const pool = new SnapshotCalculationPool(
    1,
    2,
    workerModule(`
    import { parentPort } from 'node:worker_threads';
    parentPort.on('message', (request) => {
      Atomics.store(request.started, 0, 1);
      while (true) {}
    });
  `),
  );
  const started = new Int32Array(new SharedArrayBuffer(4));
  const active = pool.calculate({ ...calculation(2), started } as SnapshotCalculation);
  const queued = pool.calculate(calculation(2));
  const settled = Promise.allSettled([active, queued]);
  try {
    await assert.rejects(pool.calculate(calculation(2)), /pool is full/);
    const deadline = Date.now() + 5_000;
    while (Atomics.load(started, 0) === 0) {
      assert.ok(Date.now() < deadline, 'worker must enter the CPU calculation before cancellation');
      await delay(5);
    }
    const start = performance.now();
    await pool.close();
    assert.ok(
      performance.now() - start < 1_000,
      'shutdown must terminate CPU work rather than drain it',
    );
    for (const result of await settled) {
      assert.equal(result.status, 'rejected');
      if (result.status === 'rejected') assert.match(result.reason.message, /pool is stopped/);
    }
    await assert.rejects(pool.calculate(calculation(2)), /pool is stopped/);
    await pool.close();
  } finally {
    await pool.close();
  }
});

test('worker exit rejects its active job and a replacement serves queued work', async () => {
  const pool = new SnapshotCalculationPool(
    1,
    2,
    workerModule(`
    import { parentPort } from 'node:worker_threads';
    parentPort.on('message', (request) => {
      if (request.metricBars === 1) process.exit(7);
      parentPort.postMessage({ metrics: null });
    });
  `),
  );
  try {
    const exited = pool.calculate({ ...calculation(2), metricBars: 1 });
    const pending = pool.calculate(calculation(2));
    await assert.rejects(exited, /exited with code 7/);
    assert.equal(await pending, null);
    assert.equal(await pool.calculate(calculation(2)), null);
  } finally {
    await pool.close();
  }
});

test('calculation errors reject one job without losing queued requests', async () => {
  const pool = new SnapshotCalculationPool(
    1,
    2,
    workerModule(`
    import { parentPort } from 'node:worker_threads';
    parentPort.on('message', (request) => {
      parentPort.postMessage(request.metricBars === 1 ? { error: 'bad input' } : { metrics: null });
    });
  `),
  );
  try {
    const failed = pool.calculate({ ...calculation(2), metricBars: 1 });
    const pending = pool.calculate(calculation(2));
    await assert.rejects(failed, /bad input/);
    assert.equal(await pending, null);
  } finally {
    await pool.close();
  }
});

test('a worker entry that cannot load rejects every job instead of hanging', async () => {
  const pool = new SnapshotCalculationPool(
    1,
    2,
    new URL('./missing-snapshot-calculation-worker.js', import.meta.url),
  );
  try {
    await assert.rejects(pool.calculate(calculation(2)));
    await assert.rejects(pool.calculate(calculation(2)));
  } finally {
    await pool.close();
  }
});

test('a pool loaded from node --input-type=module -e still starts its threads', { timeout: 30_000 }, async () => {
  // The image build's smoke check loads the compiled pool this way. A worker inherits the parent's
  // flags, and `--input-type` stops a worker started from a file.
  const poolModule = new URL('../src/snapshot-calculation-pool.ts', import.meta.url).href;
  const script = `
    const { SnapshotCalculationPool } = await import(${JSON.stringify(poolModule)});
    const pool = new SnapshotCalculationPool(1, 1);
    try {
      const metrics = await pool.calculate(${JSON.stringify(request({ candles: dailySeries(1) }))});
      console.log(metrics.close);
    } finally {
      await pool.close();
    }
  `;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script],
    { cwd: fileURLToPath(new URL('..', import.meta.url)) },
  );
  assert.equal(stdout.trim(), String(dailySeries(1)[0].close));
});

test('a pool in a process started with a V8 heap flag still starts its threads', { timeout: 30_000 }, async () => {
  // Node rejects V8 and per-process flags in an explicit worker `execArgv` but accepts them when a
  // worker inherits them, so the pool must not pass the parent's flags back unless it dropped one.
  // No `--input-type` here: the promise chain runs as a CommonJS `-e` script.
  const poolModule = new URL('../src/snapshot-calculation-pool.ts', import.meta.url).href;
  const script = `
    import(${JSON.stringify(poolModule)}).then(async ({ SnapshotCalculationPool }) => {
      const pool = new SnapshotCalculationPool(1, 1);
      try {
        const metrics = await pool.calculate(${JSON.stringify(request({ candles: dailySeries(1) }))});
        console.log(metrics.close);
      } finally {
        await pool.close();
      }
    });
  `;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', '--max-old-space-size=512', '-e', script],
    { cwd: fileURLToPath(new URL('..', import.meta.url)) },
  );
  assert.equal(stdout.trim(), String(dailySeries(1)[0].close));
});
