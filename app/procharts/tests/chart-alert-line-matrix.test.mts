/**
 * Every combination an alert on a drawn line can take, run through both evaluators and checked
 * against an expected answer worked out independently:
 *
 * - every line drawing, and each line of a channel, on stock 1D and 4H bars (nights and weekends
 *   are not bars) and crypto 1m bars (continuous; one line pages 2,200 bars back);
 * - every comparison operator against a line; every channel operator between two lines of a
 *   channel, and between a value and a line; a line condition ANDed with a volume condition;
 * - Once and Every time.
 *
 * The browser side is the chart's own path (`resolveChartAlertRuntimeSnapshot`, the live frame,
 * `evaluateChartAlert`, `shouldTriggerChartAlert`); the server side is `services/alerts`'
 * `AlertEvaluator`, paging its bar history from a fake candle route and claiming through a fake
 * database. The expected answer reads each line's price off the segments the chart paints
 * (`getDrawingRenderedSegments`) and applies the operators as the dialog describes them. The
 * server's first pass of an alert only records its values, so its answer starts one bar later.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { AlertEvaluator, type AlertRow } from '../../../services/alerts/src/evaluate.ts';
import { getLogicalIndexAtTime, getTimeAtVirtualIndex } from '../features/chart/lib/bar-index.ts';
import { toChartAlertRow } from '../features/chart/lib/chart-alert-sync.ts';
import {
  CHART_ALERT_STORAGE_VERSION,
  createDefaultChartAlertDraft,
  evaluateChartAlert,
  shouldTriggerChartAlert,
  type ChartAlert,
  type ChartAlertChannelOperator,
  type ChartAlertComparator,
  type ChartAlertComparisonOperator,
  type ChartAlertCondition,
  type ChartAlertSourceValues,
  type ChartAlertTrigger,
} from '../features/chart/lib/chart-alerts.ts';
import { getDrawingAlertLineOptions, type DrawingAlertLineOption } from '../features/chart/lib/drawing-alert-lines.ts';
import { getDrawingRenderedSegments } from '../features/chart/lib/drawing-geometry.ts';
import {
  createLiveChartAlertEvaluationFrame,
  resolveChartAlertRuntimeSnapshot,
} from '../features/chart/lib/use-chart-alerts.ts';
import type { DrawingToolId } from '../features/chart/types/drawing-tools.ts';
import type { ChartDrawing, DrawingExtendMode } from '../features/chart/types/drawings.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const STEPS = 120;
const PRICE = 'price.close';
const VOLUME = 'volume';
const EPSILON = 1e-7;

interface Series {
  readonly name: string;
  readonly interval: string;
  readonly intervalMs: number;
  readonly times: readonly number[];
  /** The symbol prefix the series' alerts use, and the route that serves it. */
  readonly symbol: (variant: number) => string;
}

const sessionTimes = (count: number, stamps: readonly number[]): number[] => {
  const times: number[] = [];
  for (let day = Date.UTC(2024, 0, 1); times.length < count; day += DAY) {
    const weekday = new Date(day).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (const stamp of stamps) if (times.length < count) times.push(day + stamp);
  }
  return times;
};

const SERIES: readonly Series[] = [
  {
    name: 'stock 1D',
    interval: '1d',
    intervalMs: DAY,
    times: sessionTimes(400, [13.5 * HOUR]),
    symbol: (variant) => `STOCK:D${variant}`,
  },
  {
    name: 'stock 4H',
    interval: '4h',
    intervalMs: 4 * HOUR,
    times: sessionTimes(400, [12 * HOUR, 16 * HOUR]),
    symbol: (variant) => `STOCK:H${variant}`,
  },
  {
    name: 'crypto 1m',
    interval: '1m',
    intervalMs: MINUTE,
    times: Array.from({ length: 2_600 }, (_unused, index) => Date.UTC(2026, 0, 1) + index * MINUTE),
    symbol: (variant) => `C${variant}USDT`,
  },
];

interface Variant {
  readonly kind: DrawingToolId;
  /** Anchors as [bar offset from the alert's creation bar, price]. */
  readonly anchors: ReadonlyArray<readonly [number, number]>;
  readonly extend?: DrawingExtendMode;
  readonly cryptoOnly?: boolean;
  /** Lines with the same price everywhere: the price is put exactly on them now and then. */
  readonly flat?: boolean;
  readonly showMidline?: boolean;
}

const VARIANTS: readonly Variant[] = [
  { kind: 'horizontal-line', anchors: [[-10, 150]], flat: true },
  { kind: 'horizontal-ray', anchors: [[30, 152]], flat: true },
  { kind: 'cross-line', anchors: [[-20, 148]], flat: true },
  { kind: 'trend-line', anchors: [[-5, 140], [70, 160]] },
  { kind: 'trend-line', anchors: [[-30, 145], [10, 150]], extend: 'right' },
  { kind: 'trend-line', anchors: [[80, 170], [20, 150]], extend: 'left' },
  { kind: 'trend-line', anchors: [[-60, 140], [-20, 146]], extend: 'both' },
  // Its second point lies past the last bar for the whole run, so it is always extrapolated.
  { kind: 'trend-line', anchors: [[40, 150], [180, 170]], extend: 'right' },
  { kind: 'ray', anchors: [[-40, 150], [-10, 147]] },
  { kind: 'extended-line', anchors: [[-100, 130], [-50, 138]] },
  { kind: 'info-line', anchors: [[5, 150], [100, 165]] },
  { kind: 'trend-angle', anchors: [[10, 160], [110, 150]] },
  { kind: 'arrow', anchors: [[-10, 150], [90, 158]] },
  { kind: 'regression-trend', anchors: [[-10, 150], [90, 140]] },
  { kind: 'parallel-channel', anchors: [[-40, 140], [-5, 150], [-40, 130]], extend: 'right' },
  { kind: 'parallel-channel', anchors: [[-80, 150], [-30, 140], [-80, 162]], extend: 'both' },
  // Drawn into the future: its second point is past the last bar when the alert is made.
  { kind: 'parallel-channel', anchors: [[-10, 140], [60, 160], [-10, 128]] },
  // Drawn into the future with its width point clicked between the two points.
  { kind: 'parallel-channel', anchors: [[-10, 140], [60, 160], [20, 128]], extend: 'right' },
  // Its midline hidden: the chart draws two lines, so the alert offers two.
  { kind: 'parallel-channel', anchors: [[-40, 140], [-5, 150], [-40, 130]], extend: 'right', showMidline: false },
  { kind: 'flat-top-bottom', anchors: [[-10, 160], [90, 150], [40, 140]], flat: true },
  { kind: 'disjoint-channel', anchors: [[-10, 140], [90, 160], [-5, 130], [95, 145]] },
  // 2,200 one-minute bars back: the server has to page its history three times.
  { kind: 'extended-line', anchors: [[-2_200, 140], [-2_100, 141]], cryptoOnly: true },
];

const COMPARISONS: readonly ChartAlertComparisonOperator[] = [
  'crossing',
  'crossing-up',
  'crossing-down',
  'greater-than',
  'less-than',
];
const CHANNELS: readonly ChartAlertChannelOperator[] = [
  'entering-channel',
  'exiting-channel',
  'inside-channel',
  'outside-channel',
];
const TRIGGERS: readonly ChartAlertTrigger[] = ['once', 'every-time'];

// --- The expected answer -------------------------------------------------------------------------

/** The chart's projection, wide enough that every extended line reaches every bar it covers. */
const AREA = { left: 0, top: 0, width: 100_000, height: 100_000 };
const PRICE_RANGE = { min: -5_000, max: 5_000 };
const yForPrice = (price: number) =>
  ((PRICE_RANGE.max - price) / (PRICE_RANGE.max - PRICE_RANGE.min)) * AREA.height;
const priceForY = (y: number) => PRICE_RANGE.max - (y / AREA.height) * (PRICE_RANGE.max - PRICE_RANGE.min);

/** The price the chart paints for one line of `drawing` on bar `bar`, with `count` bars loaded. */
const paintedPrice = (
  drawing: ChartDrawing,
  option: DrawingAlertLineOption,
  series: Series,
  count: number,
  bar: number,
): number | undefined => {
  const bars = series.times.slice(0, count).map((time) => ({ time }));
  const view = { startIndex: -3_000, candlesPerView: count + 6_000 };
  const x = (index: number) => ((index - view.startIndex) / view.candlesPerView) * AREA.width;
  const points = drawing.anchors.map((anchor) => ({
    x: x(getLogicalIndexAtTime(anchor.time!, bars, series.intervalMs)),
    y: yForPrice(anchor.price),
  }));
  const painted = getDrawingRenderedSegments(drawing, points, AREA);
  const segments =
    painted.length > 0 ? painted : [{ start: points[0]!, end: points[1]! }]; // the arrow is a shape
  const { rail } = option.comparator;
  let segment = segments[0]!;
  if (drawing.kind === 'parallel-channel') segment = segments[{ base: 0, offset: 1, middle: 2 }[rail as 'base']]!;
  if (drawing.kind === 'disjoint-channel') segment = segments[rail === 'first' ? 0 : 1]!;
  if (drawing.kind === 'flat-top-bottom') {
    // Painted top first; find the one at this line's price.
    const price = rail === 'first' ? drawing.anchors[0]!.price : drawing.anchors[2]!.price;
    segment = segments.find((candidate) => Math.abs(candidate.start.y - yForPrice(price)) < 1e-6)!;
  }
  const at = x(bar);
  const left = Math.min(segment.start.x, segment.end.x);
  const right = Math.max(segment.start.x, segment.end.x);
  if (at < left - 1e-6 || at > right + 1e-6 || Math.abs(segment.end.x - segment.start.x) < 1e-9) {
    return undefined;
  }
  const t = (at - segment.start.x) / (segment.end.x - segment.start.x);
  return priceForY(segment.start.y + (segment.end.y - segment.start.y) * t);
};

const above = (value: number, level: number) => value - level > EPSILON;
const below = (value: number, level: number) => level - value > EPSILON;
const atOrAbove = (value: number, level: number) => !below(value, level);
const atOrBelow = (value: number, level: number) => !above(value, level);
const inside = (value: number, lower: number, upper: number) =>
  atOrAbove(value, Math.min(lower, upper)) && atOrBelow(value, Math.max(lower, upper));

type Frame = Readonly<Record<string, number | undefined>>;

const expectedMatch = (condition: ChartAlertCondition, current: Frame, previous: Frame): boolean => {
  const read = (frame: Frame, comparator: ChartAlertComparator) =>
    comparator.kind === 'value'
      ? comparator.value
      : comparator.kind === 'drawing'
        ? frame[`${comparator.drawingId}:${comparator.rail}`]
        : frame[comparator.sourceId];
  const value = current[condition.source.id];
  const last = previous[condition.source.id];
  if (condition.kind === 'comparison') {
    const level = read(current, condition.comparator);
    const lastLevel = read(previous, condition.comparator);
    if (value === undefined || level === undefined) return false;
    if (condition.operator === 'greater-than') return above(value, level);
    if (condition.operator === 'less-than') return below(value, level);
    if (last === undefined || lastLevel === undefined) return false;
    const up = above(value, level) && atOrBelow(last, lastLevel);
    const down = below(value, level) && atOrAbove(last, lastLevel);
    return condition.operator === 'crossing-up' ? up : condition.operator === 'crossing-down' ? down : up || down;
  }
  if (condition.kind === 'channel') {
    const lower = read(current, condition.lower);
    const upper = read(current, condition.upper);
    if (value === undefined || lower === undefined || upper === undefined) return false;
    const now = inside(value, lower, upper);
    if (condition.operator === 'inside-channel') return now;
    if (condition.operator === 'outside-channel') return !now;
    const lastLower = read(previous, condition.lower);
    const lastUpper = read(previous, condition.upper);
    if (last === undefined || lastLower === undefined || lastUpper === undefined) return false;
    const before = inside(last, lastLower, lastUpper);
    return condition.operator === 'entering-channel' ? !before && now : before && !now;
  }
  return false;
};

// --- Building the scenarios ------------------------------------------------------------------------

interface Scenario {
  readonly key: string;
  readonly series: Series;
  readonly symbol: string;
  readonly alert: ChartAlert;
}

interface Market {
  readonly series: Series;
  readonly symbol: string;
  readonly creation: number;
  readonly closes: number[];
  readonly volumes: number[];
  /** Per step, each line's painted price, keyed `drawingId:rail`. */
  readonly lines: Frame[];
}

const drawingFor = (variant: Variant, series: Series, creation: number, id: string): ChartDrawing =>
  ({
    id,
    kind: variant.kind,
    paneIndex: 0,
    symbol: '',
    extend: variant.extend ?? 'none',
    showMidline: variant.showMidline ?? true,
    createdAt: 1,
    anchors: variant.anchors.map(([offset, price]) => ({
      logicalIndex: creation + offset,
      price,
      // Placed as the chart places a click on the bars it has at creation; a click past the last
      // bar gets the measured spacing's time.
      time: getTimeAtVirtualIndex(
        creation + offset,
        series.times.slice(0, creation + 1).map((time) => ({ time })),
        series.intervalMs,
      ),
    })),
  }) as unknown as ChartDrawing;

const alertFor = (
  key: string,
  symbol: string,
  series: Series,
  trigger: ChartAlertTrigger,
  conditions: ChartAlertCondition[],
): ChartAlert => ({
  ...createDefaultChartAlertDraft({
    source: { id: PRICE, label: 'Price', kind: 'price' },
    currentValue: 0,
    symbol,
    exchange: '',
    interval: series.interval,
    currency: '',
    now: Date.UTC(2020, 0, 1),
  }),
  version: CHART_ALERT_STORAGE_VERSION,
  conditions,
  trigger,
  expiration: 'open-ended',
  expiresAt: null,
  schedule: { kind: 'always' },
  notifications: {
    browser: false,
    inApp: true,
    sound: { enabled: false, cadence: 'once' },
    webhookUrl: null,
    email: true,
    alternativeEmail: false,
  },
  name: key.slice(0, 200),
  id: `alert:${key}`.slice(0, 150),
  paused: false,
  createdAt: Date.UTC(2020, 0, 1),
  updatedAt: Date.UTC(2020, 0, 1),
  triggerCount: 0,
});

const priceSource = { id: PRICE, label: 'Price', kind: 'price' } as const;
const volumeSource = { id: VOLUME, label: 'Volume', kind: 'volume' } as const;

const build = () => {
  const scenarios: Scenario[] = [];
  const markets: Market[] = [];
  SERIES.forEach((series) => {
    const creation = series.times.length - STEPS - 1;
    VARIANTS.forEach((variant, variantIndex) => {
      if (variant.cryptoOnly && series.interval !== '1m') return;
      const symbol = series.symbol(variantIndex);
      const drawing = drawingFor(variant, series, creation, `${variant.kind}-${variantIndex}`);
      const options = getDrawingAlertLineOptions(
        [drawing],
        series.times.slice(0, creation + 1).map((time) => ({ time, open: 0, high: 0, low: 0, close: 0, volume: 0 })),
        series.intervalMs,
        (kind) => kind,
      );
      assert.ok(options.length > 0, `${variant.kind} offers its lines`);

      // Each line's painted price at every step, with the bars loaded at that step.
      const lines: Frame[] = [];
      for (let step = 0; step <= STEPS; step += 1) {
        const bar = creation + step;
        const frame: Record<string, number | undefined> = {};
        for (const option of options) {
          frame[`${option.comparator.drawingId}:${option.comparator.rail}`] = paintedPrice(
            drawing,
            option,
            series,
            bar + 1,
            bar,
          );
        }
        lines.push(frame);
      }

      // A price that swings across all of the drawing's lines, never closer than 0.05 to one,
      // except on flat lines, where every ninth step lands exactly on the line.
      const closes: number[] = [];
      const volumes: number[] = [];
      let lastMid = 150;
      let lastAmplitude = 6;
      for (let step = 0; step <= STEPS; step += 1) {
        const levels = Object.values(lines[step]!).filter((value): value is number => value !== undefined);
        if (levels.length > 0) {
          lastMid = (Math.min(...levels) + Math.max(...levels)) / 2;
          lastAmplitude = (Math.max(...levels) - Math.min(...levels)) / 2 + 3;
        }
        let close = lastMid + lastAmplitude * Math.sin(step * 1.3 + variantIndex);
        for (const level of levels) {
          if (Math.abs(close - level) < 0.05) close = level + (close >= level ? 0.1 : -0.1);
        }
        if (variant.flat && levels.length > 0 && step % 9 === 4) close = variant.anchors[0]![1];
        closes.push(close);
        volumes.push(step % 3 === 0 ? 150 : 50);
      }
      const history = series.times.slice(0, creation).map(() => 150);
      markets.push({
        series,
        symbol,
        creation,
        closes: [...history, ...closes],
        volumes: [...history.map(() => 50), ...volumes],
        lines,
      });

      const line = (option: DrawingAlertLineOption): ChartAlertComparator => option.comparator;
      for (const trigger of TRIGGERS) {
        const add = (name: string, conditions: ChartAlertCondition[]) =>
          scenarios.push({
            key: `${series.interval}|${variant.kind}#${variantIndex}|${name}|${trigger}`,
            series,
            symbol,
            alert: alertFor(`${series.interval}-${variantIndex}-${scenarios.length}`, symbol, series, trigger, conditions),
          });
        for (const option of options) {
          for (const operator of COMPARISONS) {
            add(`${option.comparator.rail} ${operator}`, [
              { kind: 'comparison', source: priceSource, operator, comparator: line(option) },
            ]);
          }
        }
        // A line condition ANDed with a volume condition.
        add(`${options[0]!.comparator.rail} crossing AND volume`, [
          { kind: 'comparison', source: priceSource, operator: 'crossing', comparator: line(options[0]!) },
          { kind: 'comparison', source: volumeSource, operator: 'greater-than', comparator: { kind: 'value', value: 100 } },
        ]);
        // Channel operators between two lines of the drawing, and between a value and a line.
        const pairs: Array<[string, ChartAlertComparator, ChartAlertComparator]> = [];
        for (let first = 0; first < options.length; first += 1) {
          for (let second = first + 1; second < options.length; second += 1) {
            pairs.push([`${options[first]!.comparator.rail}..${options[second]!.comparator.rail}`, line(options[first]!), line(options[second]!)]);
          }
        }
        pairs.push([`value..${options[0]!.comparator.rail}`, { kind: 'value', value: 150 }, line(options[0]!)]);
        for (const [name, lower, upper] of pairs) {
          for (const operator of CHANNELS) {
            add(`${name} ${operator}`, [{ kind: 'channel', source: priceSource, operator, lower, upper }]);
          }
        }
      }
    });
  });
  return { scenarios, markets };
};

const { scenarios, markets } = build();
const marketOf = new Map(markets.map((market) => [market.symbol, market]));

/** `firstFiringStep`: the first step that may fire; the service's first pass fires nothing. */
const expectedFires = (scenario: Scenario, firstFiringStep = 0): number[] => {
  const market = marketOf.get(scenario.symbol)!;
  const fires: number[] = [];
  let count = 0;
  let last: number | undefined;
  let previous: Frame | undefined;
  for (let step = 0; step <= STEPS; step += 1) {
    const bar = market.creation + step;
    const now = market.series.times[bar]! + 1_000;
    if (scenario.alert.trigger === 'once' && count > 0) break;
    const current: Frame = {
      ...market.lines[step],
      [PRICE]: market.closes[bar],
      [VOLUME]: market.volumes[bar],
    };
    const matches = scenario.alert.conditions.every((condition) =>
      expectedMatch(condition, current, previous ?? current),
    );
    previous = current;
    if (!matches || step < firstFiringStep) continue;
    if (scenario.alert.trigger === 'every-time' && last !== undefined && now - last < 60_000) continue;
    fires.push(step);
    count += 1;
    last = now;
  }
  return fires;
};

// --- The chart --------------------------------------------------------------------------------

const browserFires = (scenario: Scenario): number[] => {
  const market = marketOf.get(scenario.symbol)!;
  const fires: number[] = [];
  let alert = scenario.alert;
  let prior: ChartAlertSourceValues | undefined;
  for (let step = 0; step <= STEPS; step += 1) {
    const bar = market.creation + step;
    const now = market.series.times[bar]! + 1_000;
    // The runtime stops evaluating a fired Once alert.
    if (alert.trigger === 'once' && alert.triggerCount > 0) break;
    const resolved = resolveChartAlertRuntimeSnapshot(alert, {
      symbol: scenario.symbol,
      interval: market.series.interval,
      current: { [PRICE]: market.closes[bar], [VOLUME]: market.volumes[bar] },
      previous: { [PRICE]: market.closes[bar - 1], [VOLUME]: market.volumes[bar - 1] },
      bars: market.series.times.slice(0, bar + 1).map((time) => ({ time })),
      intervalMs: market.series.intervalMs,
    });
    assert.ok(resolved, `${scenario.key}: the chart can evaluate it`);
    const current = { ...resolved.current };
    const frame = createLiveChartAlertEvaluationFrame(current, prior);
    prior = current;
    if (!shouldTriggerChartAlert(alert, evaluateChartAlert(alert, frame), now)) continue;
    fires.push(step);
    alert = { ...alert, triggerCount: alert.triggerCount + 1, lastTriggeredAt: now };
  }
  return fires;
};

// --- The server -------------------------------------------------------------------------------

const serverFires = async (): Promise<Map<string, number[]>> => {
  let step = 0;
  const rows = new Map<string, AlertRow & { key: string }>();
  scenarios.forEach((scenario, index) => {
    const row = toChartAlertRow(scenario.alert, 'user-1', 'UTC');
    rows.set(`server-${index}`, {
      key: scenario.key,
      id: `server-${index}`,
      client_id: row.client_id,
      definition: row.definition,
      time_zone: 'UTC',
      paused: false,
      client_updated_at: new Date(scenario.alert.updatedAt),
      trigger_count: 0,
      last_triggered_at: null,
    });
  });
  const fires = new Map<string, number[]>(scenarios.map((scenario) => [scenario.key, []]));
  const pageRequests = { count: 0 };

  const routeSymbolOf = (symbol: string) => symbol.replace(/^STOCK:/, '');
  const markets = new Map([...marketOf.values()].map((market) => [routeSymbolOf(market.symbol), market]));
  const fetchImpl = async (url: string) => {
    const query = new URL(url).searchParams;
    const market = markets.get(query.get('symbol')!);
    assert.ok(market, url);
    const served = market.creation + step + 1;
    const endTime = query.get('endTime');
    if (endTime !== null) pageRequests.count += 1;
    const times = market.series.times.slice(0, served).filter((time) => endTime === null || time <= Number(endTime));
    const page = times.slice(Math.max(0, times.length - Number(query.get('limit'))));
    // `times` is a prefix of the series, so its last `limit` start at this bar.
    const offset = times.length - page.length;
    return new Response(
      JSON.stringify(
        page.map((time, index) => [time, 1, 1, 1, market.closes[offset + index], market.volumes[offset + index]]),
      ),
      { headers: { 'x-candle-confirmed': 'true' } },
    );
  };
  let now = 0;
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      if (!sql.includes('claim_chart_alert_trigger')) return { rows: [...rows.values()] };
      const row = rows.get(params[0] as string)!;
      // The database function: Once fires once, Every time at most once a minute.
      const lastAt = row.last_triggered_at?.getTime();
      const definition = row.definition as { trigger: ChartAlertTrigger };
      if (definition.trigger === 'once' && Number(row.trigger_count) > 0) return { rows: [{ event_id: null }] };
      if (lastAt !== undefined && now - lastAt < 60_000) return { rows: [{ event_id: null }] };
      rows.set(row.id, { ...row, trigger_count: Number(row.trigger_count) + 1, last_triggered_at: new Date(now) });
      fires.get(row.key)!.push(step);
      return { rows: [{ event_id: `event-${row.id}-${step}` }] };
    },
  };
  const evaluator = new AlertEvaluator({
    db: db as never,
    fetchImpl,
    appUrl: 'http://app',
    maxSeriesPerCycle: 10_000,
    fetchTimeoutMs: 1_000,
    now: () => now,
  });
  for (step = 0; step <= STEPS; step += 1) {
    // Every series moves in step; the clock is one second into the newest bar of the 1m series,
    // and each scenario's own bar for the throttle (all of them are a minute or more apart).
    now = SERIES[2]!.times[SERIES[2]!.times.length - STEPS - 1 + step]! + 1_000;
    const stats = await evaluator.runCycle();
    assert.equal(stats.failed, 0, `pass ${step}: every series was read`);
  }
  assert.ok(pageRequests.count >= 2, `the far line made the server page back (${pageRequests.count} pages)`);
  return fires;
};

test(`${scenarios.length} line-alert combinations: the chart and the server fire on the expected bars`, async () => {
  assert.ok(scenarios.length > 1_000, `${scenarios.length} scenarios`);
  const server = await serverFires();
  const failures: string[] = [];
  let firing = 0;
  for (const scenario of scenarios) {
    const expected = expectedFires(scenario);
    const expectedFromServer = expectedFires(scenario, 1);
    const browser = browserFires(scenario);
    const fromServer = server.get(scenario.key)!;
    if (expected.length > 0) firing += 1;
    if (JSON.stringify(browser) !== JSON.stringify(expected)) {
      failures.push(`chart  ${scenario.key}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(browser)}`);
    }
    if (JSON.stringify(fromServer) !== JSON.stringify(expectedFromServer)) {
      failures.push(
        `server ${scenario.key}: expected ${JSON.stringify(expectedFromServer)}, got ${JSON.stringify(fromServer)}`,
      );
    }
  }
  assert.deepEqual(failures.slice(0, 40), [], `${failures.length} mismatches`);
  // The price path crosses the lines, so most combinations fire; the rest are lines that end
  // before the run starts or channels the path never enters.
  assert.ok(firing > scenarios.length * 0.8, `${firing} of ${scenarios.length} combinations fired`);
});
