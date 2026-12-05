// What-if candles: freeze the newest bar, redraw it by hand and add hypothetical bars after
// it, so a study can be read against a price path that has not happened.
//
// Like bar replay (lib/replay.ts) this is applied on read, never on write: the live series
// stays whole in state and the scenario is laid over a copy on the way to the renderer. The
// copy keeps every real bar's index, so view ranges and drawing anchors stay valid.

import type { IndicatorComputedSeries, IndicatorFormula } from '../../../lib/indicators.ts';
import { findReplayCursorIndex } from '../../../lib/replay.ts';
import type { TradingHours } from '../../../lib/trading-hours.ts';
import type { Candle } from '../types/market.ts';
import { getTimeAtVirtualIndex } from './drawing-anchors.ts';

export type ScenarioPriceField = 'open' | 'high' | 'low' | 'close';

export const SCENARIO_PRICE_FIELDS: readonly ScenarioPriceField[] = [
  'open',
  'high',
  'low',
  'close',
];

/** The frozen bar plus the bars added after it. */
export const MAX_SCENARIO_BARS = 100;

/**
 * Studies that are recalculated over the scenario's bars. Every other study stops at the frozen
 * bar. A formula belongs here only when it reads nothing but the bars' prices: a hypothetical bar
 * has no volume, session or benchmark behind it.
 */
const SCENARIO_FOLLOWING_FORMULAS: ReadonlySet<IndicatorFormula> = new Set<IndicatorFormula>([
  'bb',
  'sma',
  'ema',
]);

export const followsCandleScenario = (formula: IndicatorFormula): boolean =>
  SCENARIO_FOLLOWING_FORMULAS.has(formula);

export interface ScenarioBar {
  /** Stable while other bars are added or removed, so a row keeps its fields. */
  id: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** The series a scenario was started on. A pane showing anything else does not carry it. */
export interface CandleScenarioTarget {
  paneIndex: number;
  symbol: string;
  timeframe: string;
  tradingHours: TradingHours;
}

export interface CandleScenario extends CandleScenarioTarget {
  /** The newest bar as the feed had drawn it when the scenario started. Reset returns to it. */
  frozenCandle: Candle;
  /** `bars[0]` redraws the frozen bar; each later bar takes the next slot to its right. */
  bars: ScenarioBar[];
  nextBarId: number;
}

export const isCandleScenarioTarget = (
  scenario: CandleScenario,
  target: CandleScenarioTarget,
): boolean =>
  scenario.paneIndex === target.paneIndex &&
  scenario.symbol === target.symbol &&
  scenario.timeframe === target.timeframe &&
  scenario.tradingHours === target.tradingHours;

/** Freezes the newest bar of `candles`. Null while the series is empty. */
export const createCandleScenario = (
  target: CandleScenarioTarget,
  candles: readonly Candle[],
): CandleScenario | null => {
  const newest = candles[candles.length - 1];
  if (!newest) return null;

  return {
    ...target,
    frozenCandle: { ...newest },
    bars: [{ id: 0, open: newest.open, high: newest.high, low: newest.low, close: newest.close }],
    nextBarId: 1,
  };
};

/**
 * The bar as it is drawn: its high and low always contain its open and close. Kept apart from the
 * stored values so a half-typed open or close ("1" on the way to "105") cannot leave a wick behind.
 */
export const resolveScenarioBar = (bar: ScenarioBar): ScenarioBar => ({
  ...bar,
  high: Math.max(bar.high, bar.open, bar.close),
  low: Math.min(bar.low, bar.open, bar.close),
});

/**
 * Whether a typed price can be applied. A zero or negative price is refused unless the series
 * itself trades there, because a log scale cannot place it.
 */
export const isScenarioPriceAccepted = (scenario: CandleScenario, price: number): boolean =>
  Number.isFinite(price) && (price > 0 || scenario.frozenCandle.low <= 0);

const replaceScenarioBar = (
  scenario: CandleScenario,
  barId: number,
  replace: (bar: ScenarioBar) => ScenarioBar,
): CandleScenario => {
  const index = scenario.bars.findIndex((bar) => bar.id === barId);
  const bar = scenario.bars[index];
  if (!bar) return scenario;

  const replaced = replace(bar);
  // An edit that changes nothing keeps the scenario's identity, so nothing is redrawn for it.
  if (SCENARIO_PRICE_FIELDS.every((field) => replaced[field] === bar[field])) return scenario;

  const bars = scenario.bars.slice();
  bars[index] = replaced;
  return { ...scenario, bars };
};

/** Stores one typed price as it is; `resolveScenarioBar` decides how the bar is drawn. */
export const updateScenarioBar = (
  scenario: CandleScenario,
  barId: number,
  field: ScenarioPriceField,
  price: number,
): CandleScenario =>
  isScenarioPriceAccepted(scenario, price)
    ? replaceScenarioBar(scenario, barId, (bar) => ({ ...bar, [field]: price }))
    : scenario;

/** Ends an edit: the stored bar becomes the drawn one, so no out-of-range value is kept. */
export const settleScenarioBar = (scenario: CandleScenario, barId: number): CandleScenario =>
  replaceScenarioBar(scenario, barId, resolveScenarioBar);

export const canAppendScenarioBar = (scenario: CandleScenario): boolean =>
  scenario.bars.length < MAX_SCENARIO_BARS;

/** Adds a flat bar at the previous bar's close, the price the next bar would open at. */
export const appendScenarioBar = (scenario: CandleScenario): CandleScenario => {
  const previous = scenario.bars[scenario.bars.length - 1];
  if (!previous || !canAppendScenarioBar(scenario)) return scenario;

  const { close } = resolveScenarioBar(previous);
  return {
    ...scenario,
    bars: [
      ...scenario.bars,
      { id: scenario.nextBarId, open: close, high: close, low: close, close },
    ],
    nextBarId: scenario.nextBarId + 1,
  };
};

/** Removes an added bar. The frozen bar stays: without it there is no scenario. */
export const removeScenarioBar = (scenario: CandleScenario, barId: number): CandleScenario => {
  const index = scenario.bars.findIndex((bar) => bar.id === barId);
  if (index <= 0) return scenario;

  return { ...scenario, bars: scenario.bars.filter((bar) => bar.id !== barId) };
};

/** Drops every added bar and returns the frozen bar to the prices it was frozen at. */
export const resetCandleScenario = (scenario: CandleScenario): CandleScenario => {
  const { open, high, low, close } = scenario.frozenCandle;
  return {
    ...scenario,
    bars: [{ id: scenario.nextBarId, open, high, low, close }],
    nextBarId: scenario.nextBarId + 1,
  };
};

/** Index of the frozen bar in a series `applyCandleScenario` returned. */
export const getScenarioStartIndex = (displayedLength: number, scenario: CandleScenario): number =>
  Math.max(0, displayedLength - scenario.bars.length);

/**
 * The series the chart draws while a scenario is on: real bars up to the frozen one, the frozen
 * bar redrawn, then the added bars.
 *
 * Bars the feed delivers after the frozen one are left out, so the frozen bar stays the newest
 * real bar on screen. An added bar carries the time the axis already showed for its empty slot
 * (`getTimeAtVirtualIndex` over the real bars), so a drawing anchored there does not move when the
 * bar appears. Added bars have no volume.
 *
 * `candles` is not mutated and every real bar keeps its index.
 */
export const applyCandleScenario = (
  candles: Candle[],
  scenario: CandleScenario,
  intervalMs: number,
): Candle[] => {
  const frozenIndex = findReplayCursorIndex(candles, scenario.frozenCandle.time);
  const [frozenBar, ...addedBars] = scenario.bars.map(resolveScenarioBar);
  if (frozenIndex < 0 || !frozenBar) return candles;

  const displayed = candles.slice(0, frozenIndex + 1);
  // Read before the first push: the slot times come from the real bars alone.
  const addedTimes = addedBars.map((_bar, offset) =>
    Math.round(getTimeAtVirtualIndex(frozenIndex + 1 + offset, displayed, intervalMs)),
  );

  displayed[frozenIndex] = {
    ...scenario.frozenCandle,
    time: displayed[frozenIndex]!.time,
    open: frozenBar.open,
    high: frozenBar.high,
    low: frozenBar.low,
    close: frozenBar.close,
  };
  addedBars.forEach((bar, offset) => {
    displayed.push({
      time: addedTimes[offset]!,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: 0,
    });
  });

  return displayed;
};

const padValues = <T>(values: T[], length: number, filler: T): T[] =>
  values.length >= length
    ? values
    : [...values, ...Array.from({ length: length - values.length }, () => filler)];

/**
 * Extends a series computed over fewer bars to `length` with empty values, so a study that stops
 * at the frozen bar reads as "no value" on the bars after it instead of `undefined`.
 */
export const padIndicatorSeries = (
  series: IndicatorComputedSeries,
  length: number,
): IndicatorComputedSeries => {
  const padded: IndicatorComputedSeries = {
    ...series,
    lines: series.lines.map((line) => {
      const paddedLine = { ...line, values: padValues(line.values, length, null) };
      if (line.colors) paddedLine.colors = padValues(line.colors, length, null);
      if (line.breakBefore) paddedLine.breakBefore = padValues(line.breakBefore, length, false);
      return paddedLine;
    }),
  };
  if (series.histogram) padded.histogram = padValues(series.histogram, length, null);
  if (series.histogramColors) {
    padded.histogramColors = padValues(series.histogramColors, length, null);
  }
  return padded;
};
