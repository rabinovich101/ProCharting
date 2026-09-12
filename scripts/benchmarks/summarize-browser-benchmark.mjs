#!/usr/bin/env node
/** Summarize completed browser observations offline, preserving measurement limitations. */
import { existsSync } from 'node:fs';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const resultDirectory = path.join(root, 'docs/benchmarks/2026-09-12');
const pilotFiles = new Set(['browser-results.jsonl', 'browser-clean.jsonl']);
const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const rounded = (value) => (number(value) === null ? null : Math.round(value * 1000) / 1000);
const rate = (count, durationMs) =>
  number(count) === null ? null : rounded((count / durationMs) * 1000);

function readOptions() {
  const options = new Map();
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 1) {
    const match = /^--(input|output)(?:=(.*))?$/.exec(args[index]);
    if (!match) throw new Error('Use --input comma-separated-paths and --output path.');
    const value = match[2] ?? args[++index];
    if (!value || value.startsWith('--') || options.has(match[1]))
      throw new Error('Missing or duplicate option.');
    options.set(match[1], value);
  }
  const defaults = [
    'browser-candles.jsonl',
    'browser-final.jsonl',
    'browser-indicators.jsonl',
    'browser-indicator-profile.jsonl',
    'launcher-smoke/stocks-unique.jsonl',
  ]
    .map((name) => path.join(resultDirectory, name))
    .filter(existsSync);
  const inputs = options.has('input')
    ? options
        .get('input')
        .split(',')
        .map((file) => path.resolve(file.trim()))
    : defaults;
  return {
    inputs: [...new Set(inputs)],
    output: path.resolve(
      options.get('output') ?? path.join(resultDirectory, 'browser-summary.json'),
    ),
  };
}

function distribution(values) {
  const valid = values.filter((value) => number(value) !== null);
  if (!valid.length) return { count: 0, min: null, mean: null, max: null };
  return {
    count: valid.length,
    min: rounded(Math.min(...valid)),
    mean: rounded(valid.reduce((total, value) => total + value, 0) / valid.length),
    max: rounded(Math.max(...valid)),
  };
}

function phase(name) {
  if (name.includes('cleanup')) return 'cleanup';
  if (name.includes('interaction')) return 'interaction';
  if (name.includes('idle')) return 'idle';
  return 'setup';
}

function workload(source) {
  if (path.basename(source) === 'browser-indicators.jsonl') return 'initial-pane1-indicators';
  if (path.basename(source) === 'browser-indicator-profile.jsonl')
    return 'followup-pane1-volume-rsi';
  if (source.includes('launcher-smoke/')) return 'fresh-launcher-smoke';
  return 'bare-candle-baseline';
}

function indicatorConfiguration(source) {
  if (path.basename(source) === 'browser-indicators.jsonl')
    return 'Volume, SMA and RSI on pane 1 only; other panes bare';
  if (path.basename(source) === 'browser-indicator-profile.jsonl')
    return 'Volume and RSI on pane 1 only; SMA absent; sidebar collapsed; fresh browser with different RAF cadence; no removal-control sample completed';
  return 'Bare-candle workload; see source run configuration';
}

function incompleteReason(record) {
  if (![record.name, record.venue, record.suite].every((value) => typeof value === 'string'))
    return 'missing-identity';
  if (
    !Number.isFinite(Date.parse(record.start)) ||
    !Number.isFinite(Date.parse(record.end)) ||
    Date.parse(record.end) < Date.parse(record.start)
  )
    return 'missing-or-invalid-utc-window';
  if (!record.browser || !record.cdp) return 'missing-browser-or-cdp-metrics';
  if (number(record.browser.durationMs) === null || record.browser.durationMs <= 0)
    return 'invalid-observation-duration';
  if (number(record.cdp.taskSeconds) === null || record.cdp.taskSeconds < 0)
    return 'invalid-task-duration';
  return null;
}

function responseSummary(records = [], sample) {
  const statuses = {};
  const counts = {
    empty: 0,
    ordered: 0,
    unordered: 0,
    orderUnknown: 0,
    validOhlc: 0,
    invalidOhlc: 0,
    ohlcUnknown: 0,
    confirmedTrue: 0,
    confirmedFalse: 0,
    confirmationAbsentOrOther: 0,
    bodyUnavailable: 0,
    startedBeforeSample: 0,
    differentStartPhase: 0,
    startUnknown: 0,
  };
  for (const record of records) {
    const status = record.status ?? 'unknown';
    statuses[status] = (statuses[status] ?? 0) + 1;
    if (record.bars === 0) counts.empty += 1;
    counts[
      record.ordered === true ? 'ordered' : record.ordered === false ? 'unordered' : 'orderUnknown'
    ] += 1;
    counts[
      record.validOhlc === true
        ? 'validOhlc'
        : record.validOhlc === false
          ? 'invalidOhlc'
          : 'ohlcUnknown'
    ] += 1;
    counts[
      record.confirmed === 'true'
        ? 'confirmedTrue'
        : record.confirmed === 'false'
          ? 'confirmedFalse'
          : 'confirmationAbsentOrOther'
    ] += 1;
    if (record.bodyUnavailable) counts.bodyUnavailable += 1;
    if (record.requestStart?.utc && Date.parse(record.requestStart.utc) < Date.parse(sample.start))
      counts.startedBeforeSample += 1;
    if (record.requestStart?.phase && record.requestStart.phase !== sample.name)
      counts.differentStartPhase += 1;
    if (!record.requestStart?.utc) counts.startUnknown += 1;
  }
  return {
    count: records.length,
    statuses,
    durationMs: distribution(records.map((record) => record.durationMs)),
    counts,
    pendingBodiesAtEnd: number(sample.pendingBodiesAtEnd),
  };
}

function canvasSummary(canvases = []) {
  const fields = [
    'width',
    'height',
    'loadedCandles',
    'candleCount',
    'viewStart',
    'viewEnd',
    'visibleCandlesEstimate',
  ];
  const panes = canvases.map((canvas) =>
    Object.fromEntries([
      ['label', canvas.label ?? null],
      ...fields.map((key) => [key, number(canvas[key])]),
    ]),
  );
  return {
    panes,
    observedIntervals: [
      ...new Set(
        panes
          .map((pane) =>
            typeof pane.label === 'string'
              ? pane.label.split(' chart pane ')[0].split(' ').at(-1)
              : null,
          )
          .filter(Boolean),
      ),
    ],
    loadedCandles: distribution(panes.map((pane) => pane.loadedCandles)),
    visibleCandlesEstimate: distribution(panes.map((pane) => pane.visibleCandlesEstimate)),
  };
}

function httpErrorSummary(errors) {
  if (!Array.isArray(errors))
    return { collected: false, count: null, statuses: null, routes: null };
  const statuses = {};
  const routes = {};
  for (const error of errors) {
    const status = error.status ?? 'unknown';
    statuses[status] = (statuses[status] ?? 0) + 1;
    let route = 'unknown';
    try {
      route = new URL(error.url).pathname;
    } catch {
      /* Older harness may omit URLs. */
    }
    routes[route] = (routes[route] ?? 0) + 1;
  }
  return { collected: true, count: errors.length, statuses, routes };
}

function liveSummary(sample, durationMs) {
  const websocket = sample.websocket ?? {};
  const events = sample.eventSource?.events ?? {};
  const eventCount = Object.values(events).reduce(
    (total, count) => total + (number(count) ?? 0),
    0,
  );
  return {
    websocketReceivedFrames: number(websocket.received),
    websocketReceivedFramesPerSecond: rate(websocket.received, durationMs),
    websocketSentFrames: number(websocket.sent),
    websocketPayloadSizeReported: number(websocket.bytes),
    observedOpenSockets: number(websocket.observedOpenSockets),
    eventSourceEvents: events,
    eventSourceEventCount: eventCount,
    eventSourceEventsPerSecond: sample.eventSource ? rate(eventCount, durationMs) : null,
    eventSourceRatesByEvent: Object.fromEntries(
      Object.entries(events).map(([name, count]) => [name, rate(count, durationMs)]),
    ),
    observedOpenStreams: number(sample.eventSource?.observedOpenStreams),
  };
}

function summarizeSample(sample, source, line) {
  const { browser, cdp } = sample;
  const frame = browser.frameIntervalsMs ?? {};
  const longTasks = browser.longTasksMs ?? {};
  return {
    source,
    line,
    workload: workload(source),
    indicatorConfiguration: indicatorConfiguration(source),
    recordedAt: sample.utc ?? null,
    start: sample.start,
    end: sample.end,
    phase: phase(sample.name),
    expectedPanes: number(sample.expectedPanes),
    canvasCount: number(browser.canvasCount),
    durationMs: rounded(browser.durationMs),
    wallWindowMs: Date.parse(sample.end) - Date.parse(sample.start),
    visibility: browser.visibility ?? null,
    hiddenSamples: number(browser.hiddenSamples),
    paintCounters: browser.paintCounters ?? null,
    taskBusyPercent: rounded((cdp.taskSeconds / browser.durationMs) * 100000),
    cdpHeapMiB: number(cdp.heapBytes) === null ? null : rounded(cdp.heapBytes / 1048576),
    browserHeapMiB:
      number(browser.heapBytes) === null ? null : rounded(browser.heapBytes / 1048576),
    cdpNodes: number(cdp.nodes),
    cdpListeners: number(cdp.listeners),
    raf: {
      count: number(frame.count),
      p95Ms: rounded(frame.p95),
      maxMs: rounded(frame.max),
      framesOver34Ms: number(browser.framesOver34Ms),
    },
    longTasks: {
      count: number(longTasks.count),
      totalMs: rounded(longTasks.total),
      maxMs: rounded(longTasks.max),
    },
    canvases: canvasSummary(browser.paints),
    responses: responseSummary(sample.responses, sample),
    sameOriginHttpErrors: httpErrorSummary(sample.httpErrors),
    networkFailureCount: sample.failures?.length ?? 0,
    pageErrorCount: sample.pageErrors?.length ?? 0,
    live: liveSummary(sample, browser.durationMs),
  };
}

async function readRecords(file, summary) {
  const contents = await readFile(file, 'utf8');
  const lines = contents.split('\n');
  const source = path.relative(root, file);
  const records = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue;
    try {
      records.push({ record: JSON.parse(lines[index]), source, line: index + 1 });
    } catch {
      if (index !== lines.length - 1 || contents.endsWith('\n'))
        throw new Error(`Invalid JSON at ${source}:${index + 1}.`);
      summary.excluded.push({ source, line: index + 1, reason: 'partial-tail-line' });
    }
  }
  summary.sources.push({
    path: source,
    bytes: Buffer.byteLength(contents),
    records: records.length,
  });
  return records;
}

function collectRecord(entry, summary, groups) {
  const { record, source, line } = entry;
  if (record.type === 'failure') {
    summary.failures.push({
      source,
      line,
      utc: record.utc,
      venue: record.venue,
      suite: record.suite,
      error: record.error,
    });
    return;
  }
  if (record.type === 'environment') {
    summary.environments.push({ source, line, ...record });
    return;
  }
  if (record.type !== 'sample') return;
  const reason = incompleteReason(record);
  if (reason) {
    summary.excluded.push({ source, line, name: record.name, reason });
    return;
  }
  const key = JSON.stringify([record.venue, record.suite, record.name, workload(source)]);
  if (!groups.has(key))
    groups.set(key, {
      venue: record.venue,
      suite: record.suite,
      name: record.name,
      workload: workload(source),
      phase: phase(record.name),
      samples: [],
    });
  groups.get(key).samples.push(summarizeSample(record, source, line));
}

function createSummary() {
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    sources: [],
    environments: [],
    groups: [],
    failures: [],
    excluded: [],
    caveats: [
      'These are controlled single-browser observations, not real-user percentiles or enterprise concurrency capacity.',
      'RAF p95/max are per-observation main-thread frame intervals from the harness; they are not chart repaint FPS. No percentiles are pooled across observations.',
      'Event Timing is intentionally omitted: it does not establish mousemove, crosshair or wheel latency.',
      'Paint counters add Canvas instrumentation overhead. Preserve each sample paintCounters flag and do not combine instrumented and uninstrumented cost estimates.',
      'Setup includes UI automation and may use cached candle previews. It is not confirmed-data-ready time or simultaneous pane-load latency.',
      'Response statistics belong to completion windows. Prior-phase starts and pending bodies are counted separately; empty or unknown data is not proof of valid live candles.',
      'WebSocket frames and SSE events include protocol/control/heartbeat traffic and are not validated candle updates. Open-connection counts include only connections observed after CDP attached.',
      'Heap is an observation with uncontrolled garbage collection, not proof of a leak. Visible candle counts are dataset estimates where the harness recorded them.',
      'Weekend stock data measures loading/history/interaction only. Live-market freshness, corrections and sustained stock streaming require a market-open repeat.',
      'Earlier files did not collect all same-origin HTTP errors. Missing httpErrors is unknown, never zero. The indicator run has Volume/SMA/RSI only on pane 1, not on all 16 panes.',
      'Initial three-indicator cases, the later Volume/RSI case, fresh launcher smoke and bare-candle baselines have separate workload group keys. The follow-up used pane 1 Volume/RSI, no SMA, a collapsed sidebar and different RAF cadence; no removal-control sample completed. Do not pool these as matching repeats.',
      'Only complete sample records are included; a complete sample can belong to a run that later failed or was interrupted. Failure records remain separate.',
    ],
  };
}

async function main() {
  const options = readOptions();
  if (options.inputs.includes(options.output))
    throw new Error('Output must differ from every input.');
  const summary = createSummary();
  const groups = new Map();
  for (const file of options.inputs) {
    if (pilotFiles.has(path.basename(file))) {
      summary.excluded.push({
        source: path.relative(root, file),
        reason: 'instrumented-or-offscreen-pilot-file',
      });
      continue;
    }
    for (const entry of await readRecords(file, summary)) collectRecord(entry, summary, groups);
  }
  summary.groups = [...groups.values()].map((group) => ({
    ...group,
    sampleCount: group.samples.length,
  }));
  summary.completeSampleCount = summary.groups.reduce(
    (count, group) => count + group.sampleCount,
    0,
  );
  await mkdir(path.dirname(options.output), { recursive: true });
  await writeFile(options.output, JSON.stringify(summary, null, 2) + '\n');
  console.log(
    JSON.stringify({
      completeSamples: summary.completeSampleCount,
      groups: groups.size,
      failures: summary.failures.length,
      excluded: summary.excluded.length,
    }),
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
