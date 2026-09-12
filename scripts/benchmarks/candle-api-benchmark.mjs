#!/usr/bin/env node
/** Read-only, rate-bounded candle HTTP measurements; never reads credentials or saves bodies. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';

const intervals = ['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M'];
const headerNames = [
  'x-candle-confirmed',
  'x-candle-degraded',
  'x-candle-source',
  'x-candle-stale',
  'x-candle-cache',
  'x-candle-age-ms',
  'x-cache',
  'age',
  'cache-control',
  'date',
  'content-type',
  'server-timing',
  'retry-after',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
];
const allowedOptions = new Set([
  'base-url',
  'output',
  'venue',
  'symbols',
  'intervals',
  'repetitions',
  'concurrency',
  'pause-ms',
  'timeout-ms',
  'max-requests',
]);

function readOptions() {
  const options = new Map();
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 1) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(args[index]);
    if (!match || !allowedOptions.has(match[1])) throw new Error('Unknown command option.');
    const value = match[2] ?? args[++index];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${match[1]}.`);
    if (options.has(match[1])) throw new Error(`Duplicate --${match[1]}.`);
    options.set(match[1], value);
  }
  return options;
}

function integerOption(options, key, fallback, minimum, maximum) {
  const value = Number(options.get(key) ?? fallback);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`--${key} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}

function readOrigin(value) {
  let base;
  try {
    base = new URL(value);
  } catch {
    throw new Error('Invalid --base-url.');
  }
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== '/'
  ) {
    throw new Error(
      '--base-url must be an HTTP(S) origin without credentials, path, query or fragment.',
    );
  }
  return base.origin;
}

function readSymbols(value, venue) {
  const symbols = [
    ...new Set(
      (value ?? (venue === 'stocks' ? 'AAPL' : 'BTCUSDT'))
        .split(',')
        .map((symbol) => symbol.trim().toUpperCase()),
    ),
  ];
  if (symbols.some((symbol) => !/^[A-Z0-9^=.-]{1,24}$/.test(symbol)))
    throw new Error('Invalid --symbols.');
  return symbols;
}

function readIntervals(value) {
  const selectedIntervals = value ?? 'all';
  const requestedIntervals = [
    ...new Set(
      selectedIntervals === 'all'
        ? intervals
        : selectedIntervals.split(',').map((value) => value.trim()),
    ),
  ];
  if (requestedIntervals.some((value) => !intervals.includes(value)))
    throw new Error('Invalid --intervals.');
  return requestedIntervals;
}

function readConfig(options) {
  if (!options.has('base-url') || !options.has('output')) {
    throw new Error('--base-url and --output are required.');
  }
  const venue = options.get('venue') ?? 'stocks';
  if (!['stocks', 'crypto'].includes(venue)) throw new Error('--venue must be stocks or crypto.');
  return {
    baseUrl: readOrigin(options.get('base-url')),
    output: options.get('output'),
    venue,
    symbols: readSymbols(options.get('symbols'), venue),
    intervals: readIntervals(options.get('intervals')),
    repetitions: integerOption(options, 'repetitions', 3, 1, 10),
    concurrency: integerOption(options, 'concurrency', 1, 1, 2),
    pauseMs: integerOption(options, 'pause-ms', 1000, 500, 60000),
    timeoutMs: integerOption(options, 'timeout-ms', 20000, 100, 20000),
    maxRequests: integerOption(options, 'max-requests', 200, 1, 500),
    limit: 300,
  };
}

function makeJobs(config) {
  const jobs = [];
  for (let repetition = 1; repetition <= config.repetitions; repetition += 1) {
    for (const symbol of config.symbols) {
      for (const interval of config.intervals) jobs.push({ repetition, symbol, interval });
    }
  }
  if (jobs.length > config.maxRequests) throw new Error('Request matrix exceeds --max-requests.');
  return jobs;
}

function finiteNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function inspectTuple(tuple) {
  if (!Array.isArray(tuple) || tuple.length < 6) return { valid: false, time: null };
  const [time, open, high, low, close, volume] = tuple.slice(0, 6).map(finiteNumber);
  const valid =
    time !== null &&
    Number.isSafeInteger(time) &&
    time > 0 &&
    [open, high, low, close, volume].every((value) => value !== null) &&
    volume >= 0 &&
    high >= Math.max(open, close) &&
    low <= Math.min(open, close);
  return { valid, time: Number.isSafeInteger(time) && time > 0 ? time : null };
}

function inspectCandles(body) {
  if (!Array.isArray(body)) return { bodyKind: 'non-array', bars: null, validNonEmptyBars: false };
  const tuples = body.map(inspectTuple);
  const invalidTupleCount = tuples.filter((tuple) => !tuple.valid).length;
  const unorderedTimestampCount = tuples.filter(
    (tuple, index) =>
      index > 0 &&
      tuple.time !== null &&
      tuples[index - 1].time !== null &&
      tuple.time <= tuples[index - 1].time,
  ).length;
  return {
    bodyKind: 'array',
    bars: body.length,
    empty: body.length === 0,
    invalidTupleCount,
    unorderedTimestampCount,
    ohlcvValid: body.length ? invalidTupleCount === 0 : null,
    strictlyOrdered: body.length
      ? tuples.every((tuple) => tuple.time !== null) && unorderedTimestampCount === 0
      : null,
    validNonEmptyBars: body.length > 0 && invalidTupleCount === 0 && unorderedTimestampCount === 0,
    firstTimestampMs: tuples[0]?.time ?? null,
    lastTimestampMs: tuples.at(-1)?.time ?? null,
    latestClose: Array.isArray(body.at(-1)) ? finiteNumber(body.at(-1)[4]) : null,
  };
}

/** Limit response buffering while preserving the original deadline through body consumption. */
async function readCandles(response) {
  if (!response.body) return { bodyKind: 'missing-body', bars: null, validNonEmptyBars: false };
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 5_000_000) {
      await reader.cancel();
      return { bodyKind: 'oversize', bars: null, validNonEmptyBars: false, bodyBytes: bytes };
    }
    chunks.push(Buffer.from(value));
  }
  try {
    return {
      ...inspectCandles(JSON.parse(Buffer.concat(chunks).toString('utf8'))),
      bodyBytes: bytes,
    };
  } catch {
    return { bodyKind: 'invalid-json', bars: null, validNonEmptyBars: false, bodyBytes: bytes };
  }
}

function requestUrl(config, job) {
  const url = new URL(config.venue === 'stocks' ? '/api/stocks' : '/api/binance', config.baseUrl);
  url.searchParams.set('symbol', job.symbol);
  url.searchParams.set('interval', job.interval);
  url.searchParams.set('limit', String(config.limit));
  if (config.venue === 'stocks') url.searchParams.set('partial', 'true');
  return url;
}

function observedConfirmation(config, headers) {
  const value = headers['x-candle-confirmed'];
  if (config.venue === 'stocks') return value === 'true';
  return value !== 'false';
}

async function inspectResponse(config, response) {
  const headers = Object.fromEntries(
    headerNames
      .filter((name) => response.headers.has(name))
      .map((name) => [name, response.headers.get(name)]),
  );
  const candles = await readCandles(response);
  let outcome = 'valid-history';
  if (!response.ok) outcome = 'http-error';
  else if (candles.empty) outcome = 'empty';
  else if (!candles.validNonEmptyBars) outcome = 'invalid-data';
  return {
    ...candles,
    headers,
    outcome,
    clientConfirmation:
      response.ok && candles.validNonEmptyBars ? observedConfirmation(config, headers) : null,
  };
}

async function measureRequest(config, job, signal) {
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const url = requestUrl(config, job);
  const row = { ...job, url: url.href, startedAt, status: null, headers: {} };
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)]),
    });
    row.headersMs = Math.round((performance.now() - start) * 100) / 100;
    row.status = response.status;
    Object.assign(row, await inspectResponse(config, response));
  } catch (error) {
    row.outcome = error.name === 'TimeoutError' ? 'timeout' : 'network-error';
    if (signal.aborted) row.outcome = 'interrupted';
    row.validNonEmptyBars = false;
  }
  return {
    ...row,
    completedAt: new Date().toISOString(),
    elapsedMs: Math.round((performance.now() - start) * 100) / 100,
  };
}

function retryDelay(row) {
  const value = row.headers['retry-after'];
  if (!value) return 0;
  const seconds = Number(value);
  return Number.isFinite(seconds)
    ? Math.max(0, seconds * 1000)
    : Math.max(0, Date.parse(value) - Date.now()) || 0;
}

function summarize(rows) {
  const elapsed = rows.map((row) => row.elapsedMs).sort((left, right) => left - right);
  const outcomes = {};
  for (const row of rows) outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + 1;
  return {
    completedRequests: rows.length,
    outcomes,
    medianMs: elapsed.length ? elapsed[Math.ceil(elapsed.length * 0.5) - 1] : null,
    p95Ms: elapsed.length ? elapsed[Math.ceil(elapsed.length * 0.95) - 1] : null,
    maxMs: elapsed.at(-1) ?? null,
  };
}

async function recordRequest(row, state, report, save) {
  report.requests.push(row);
  const unhealthy = row.status === 429 || row.status >= 500;
  state.consecutiveFailures = unhealthy ? state.consecutiveFailures + 1 : 0;
  const retryMs = retryDelay(row);
  state.nextLaunchAt = Math.max(state.nextLaunchAt, Date.now() + retryMs);
  if (state.consecutiveFailures >= 2) state.stopReason = 'two-consecutive-429-or-5xx';
  if (retryMs > 60000) state.stopReason = 'retry-after-exceeds-60-seconds';
  if (['timeout', 'network-error'].includes(row.outcome)) state.stopReason = row.outcome;
  await save();
  console.log(
    `${row.completedAt} ${row.symbol} ${row.interval} r${row.repetition} HTTP ${row.status ?? '-'} ${row.elapsedMs}ms ${row.outcome} bars=${row.bars ?? '-'}`,
  );
}

async function runBenchmark(config, jobs, report, save) {
  const controller = new AbortController();
  const active = new Set();
  const state = { stopReason: null, consecutiveFailures: 0, nextLaunchAt: 0 };
  const interrupt = () => {
    state.stopReason = 'interrupted';
    controller.abort();
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  for (const job of jobs) {
    if (active.size >= config.concurrency) await Promise.race(active);
    while (!state.stopReason && Date.now() < state.nextLaunchAt)
      await pause(Math.min(100, state.nextLaunchAt - Date.now()));
    if (state.stopReason) break;
    state.nextLaunchAt = Date.now() + config.pauseMs;
    const request = measureRequest(config, job, controller.signal)
      .then((row) => recordRequest(row, state, report, save))
      .finally(() => active.delete(request));
    active.add(request);
  }
  await Promise.all(active);
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  return state.stopReason;
}

function createReport(config, jobs) {
  return {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    completedAt: null,
    config: { ...config, output: undefined },
    plannedRequests: jobs.length,
    stopReason: null,
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
    interpretation:
      'HTTP history probe only. Valid bars or confirmation headers do not establish live-market freshness, browser performance, or concurrent-user capacity. Repetitions are first-observed and subsequent observations, not guaranteed cold/warm cache states.',
    requests: [],
  };
}

async function main() {
  const config = readConfig(readOptions());
  const jobs = makeJobs(config);
  const report = createReport(config, jobs);
  await mkdir(dirname(config.output), { recursive: true });
  await writeFile(config.output, JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  let saveQueue = Promise.resolve();
  const save = () => {
    const json = JSON.stringify({ ...report, summary: summarize(report.requests) }, null, 2) + '\n';
    saveQueue = saveQueue.then(() => writeFile(config.output, json, { mode: 0o600 }));
    return saveQueue;
  };
  report.stopReason = await runBenchmark(config, jobs, report, save);
  report.completedAt = new Date().toISOString();
  await save();
  console.log(JSON.stringify({ ...summarize(report.requests), stopReason: report.stopReason }));
  if (report.stopReason || report.requests.some((row) => row.outcome !== 'valid-history'))
    process.exitCode = 1;
}

main().catch((error) => {
  console.error(
    error.code === 'EEXIST'
      ? 'Output already exists; choose a new --output path.'
      : error instanceof TypeError
        ? 'Invalid configuration or I/O operation.'
        : error.message,
  );
  process.exitCode = 1;
});
