import type { Candle } from '../types/market.ts';
import type { ViewRange } from '../types/rendering.ts';

/** Hard ceiling for every in-memory and persisted chart series. */
export const MAX_CANDLE_SERIES_LENGTH = 50_000;

export interface CandleSeriesInsertion {
  /** Index in the retained output, after maximum-length trimming. */
  index: number;
  count: number;
}

export interface CandleSeriesGap {
  /** Index of `currentTime` in the retained output. */
  index: number;
  previousTime: number;
  currentTime: number;
  missingBars: number;
}

export interface CandleSeriesMergeMetadata {
  insertions: CandleSeriesInsertion[];
  replacedCount: number;
  deduplicatedCount: number;
  /** Oldest rows removed to keep the latest bounded window. */
  droppedFromStart: number;
  gaps: CandleSeriesGap[];
}

export interface CandleSeriesMergeResult<T extends Candle> {
  candles: T[];
  metadata: CandleSeriesMergeMetadata;
}

export interface CandleSeriesMergeOptions {
  maximumLength?: number;
  /** Omit for stock/session-aware series where calendar gaps are expected. */
  expectedIntervalMs?: number;
}

export interface CandleSeriesAuthorityTracker {
  advance(seriesKey: string): number;
  capture(seriesKey: string): number;
  isCurrent(seriesKey: string, generation: number): boolean;
}

/** Invalidates asynchronous series work that started before a newer transport authority commit. */
export const createCandleSeriesAuthorityTracker = (): CandleSeriesAuthorityTracker => {
  const generations = new Map<string, number>();
  const capture = (seriesKey: string) => generations.get(seriesKey) ?? 0;

  return {
    advance: (seriesKey) => {
      const generation = capture(seriesKey) + 1;
      generations.set(seriesKey, generation);
      return generation;
    },
    capture,
    isCurrent: (seriesKey, generation) => capture(seriesKey) === generation,
  };
};

export type CandleTailUpdateKind =
  | 'initialize'
  | 'append'
  | 'replace'
  | 'duplicate'
  | 'out-of-order';

export interface CandleTailUpdatePlan {
  kind: CandleTailUpdateKind;
  gap: Omit<CandleSeriesGap, 'index'> | null;
}

/** Cached/unreconciled series must never participate in alert evaluation. */
export const canEvaluateCandleAlerts = (confirmed: boolean, candleCount: number): boolean =>
  confirmed === true && Number.isSafeInteger(candleCount) && candleCount >= 2;

/** Preserve a time-axis viewport while replacing one authoritative window with another. */
export const preserveCandleViewRangeOnReplacement = (
  existing: readonly Candle[],
  replacement: readonly Candle[],
  viewRange: ViewRange,
  followLatest: boolean,
): ViewRange => {
  if (existing.length === 0 || replacement.length === 0) return viewRange;

  if (followLatest) {
    const futureBars = Math.max(0, viewRange.endIndex - existing.length);
    const startIndex = replacement.length + futureBars - viewRange.candlesPerView;
    return {
      ...viewRange,
      startIndex,
      endIndex: startIndex + viewRange.candlesPerView,
    };
  }

  const anchorIndex = Math.max(0, Math.min(existing.length - 1, Math.floor(viewRange.startIndex)));
  const anchorTime = existing[anchorIndex]!.time;
  let low = 0;
  let high = replacement.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (replacement[middle]!.time < anchorTime) low = middle + 1;
    else high = middle;
  }
  const replacementAnchorIndex = Math.min(low, replacement.length - 1);
  const fractionalOffset = viewRange.startIndex - anchorIndex;
  const startIndex = Math.max(0, replacementAnchorIndex + fractionalOffset);
  if (startIndex === viewRange.startIndex) return viewRange;
  return {
    ...viewRange,
    startIndex,
    endIndex: startIndex + viewRange.candlesPerView,
  };
};

interface CandleRun<T extends Candle> {
  candle: T;
  nextIndex: number;
  duplicateCount: number;
}

const assertCandleTime = (time: number): void => {
  if (!Number.isSafeInteger(time) || time <= 0) {
    throw new RangeError('Candle timestamps must be positive safe integers.');
  }
};

const resolveMaximumLength = (maximumLength: number | undefined): number => {
  const resolved = maximumLength ?? MAX_CANDLE_SERIES_LENGTH;
  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new RangeError('maximumLength must be a positive safe integer.');
  }
  return Math.min(resolved, MAX_CANDLE_SERIES_LENGTH);
};

const resolveExpectedInterval = (expectedIntervalMs: number | undefined): number | undefined => {
  if (expectedIntervalMs === undefined) return undefined;
  if (!Number.isSafeInteger(expectedIntervalMs) || expectedIntervalMs <= 0) {
    throw new RangeError('expectedIntervalMs must be a positive safe integer.');
  }
  return expectedIntervalMs;
};

const readRun = <T extends Candle>(candles: readonly T[], startIndex: number): CandleRun<T> => {
  const first = candles[startIndex];
  if (!first) throw new RangeError('Cannot read a candle past the end of a series.');
  assertCandleTime(first.time);

  let nextIndex = startIndex + 1;
  let candle = first;
  while (nextIndex < candles.length) {
    const next = candles[nextIndex]!;
    assertCandleTime(next.time);
    if (next.time < first.time) {
      throw new RangeError('Candle inputs must be ordered by ascending timestamp.');
    }
    if (next.time !== first.time) break;
    // Within one input, the last revision for a timestamp wins.
    candle = next;
    nextIndex += 1;
  }

  return {
    candle,
    nextIndex,
    duplicateCount: nextIndex - startIndex - 1,
  };
};

const candleValuesEqual = (left: Candle, right: Candle): boolean =>
  left.time === right.time &&
  left.open === right.open &&
  left.high === right.high &&
  left.low === right.low &&
  left.close === right.close &&
  left.volume === right.volume &&
  left.takerBuyVolume === right.takerBuyVolume;

const toGap = (
  previousTime: number,
  currentTime: number,
  expectedIntervalMs: number | undefined,
): Omit<CandleSeriesGap, 'index'> | null => {
  if (expectedIntervalMs === undefined || currentTime - previousTime <= expectedIntervalMs) {
    return null;
  }
  return {
    previousTime,
    currentTime,
    missingBars: Math.max(1, Math.ceil((currentTime - previousTime) / expectedIntervalMs) - 1),
  };
};

const retainInsertionRanges = (
  insertions: readonly CandleSeriesInsertion[],
  droppedFromStart: number,
  retainedLength: number,
): CandleSeriesInsertion[] => {
  const retainedEnd = droppedFromStart + retainedLength;
  const retained: CandleSeriesInsertion[] = [];
  for (const insertion of insertions) {
    const start = Math.max(insertion.index, droppedFromStart);
    const end = Math.min(insertion.index + insertion.count, retainedEnd);
    if (start >= end) continue;
    retained.push({ index: start - droppedFromStart, count: end - start });
  }
  return retained;
};

/**
 * Merges two ascending series in O(n + m), deduplicating both inputs without
 * sorting or mutating either one. The last incoming row wins every timestamp
 * collision, which makes a reconciled canonical response authoritative.
 */
export const mergeOrderedCandleSeries = <T extends Candle>(
  existing: readonly T[],
  incoming: readonly T[],
  options: CandleSeriesMergeOptions = {},
): CandleSeriesMergeResult<T> => {
  const maximumLength = resolveMaximumLength(options.maximumLength);
  const expectedIntervalMs = resolveExpectedInterval(options.expectedIntervalMs);
  const merged: T[] = [];
  const insertions: CandleSeriesInsertion[] = [];
  const gaps: CandleSeriesGap[] = [];
  let existingIndex = 0;
  let incomingIndex = 0;
  let existingRun: CandleRun<T> | undefined;
  let incomingRun: CandleRun<T> | undefined;
  let replacedCount = 0;
  let deduplicatedCount = 0;

  const append = (candle: T, inserted: boolean) => {
    const previous = merged[merged.length - 1];
    const gap = previous ? toGap(previous.time, candle.time, expectedIntervalMs) : null;
    if (gap) gaps.push({ ...gap, index: merged.length });
    merged.push(candle);

    if (!inserted) return;
    const previousInsertion = insertions[insertions.length - 1];
    if (
      previousInsertion &&
      previousInsertion.index + previousInsertion.count === merged.length - 1
    ) {
      previousInsertion.count += 1;
    } else {
      insertions.push({ index: merged.length - 1, count: 1 });
    }
  };

  while (existingIndex < existing.length || incomingIndex < incoming.length) {
    if (!existingRun && existingIndex < existing.length) {
      existingRun = readRun(existing, existingIndex);
      deduplicatedCount += existingRun.duplicateCount;
    }
    if (!incomingRun && incomingIndex < incoming.length) {
      incomingRun = readRun(incoming, incomingIndex);
      deduplicatedCount += incomingRun.duplicateCount;
    }

    if (!incomingRun || (existingRun && existingRun.candle.time < incomingRun.candle.time)) {
      append(existingRun!.candle, false);
      existingIndex = existingRun!.nextIndex;
      existingRun = undefined;
      continue;
    }
    if (!existingRun || incomingRun.candle.time < existingRun.candle.time) {
      append(incomingRun.candle, true);
      incomingIndex = incomingRun.nextIndex;
      incomingRun = undefined;
      continue;
    }

    append(incomingRun.candle, false);
    replacedCount += 1;
    existingIndex = existingRun.nextIndex;
    incomingIndex = incomingRun.nextIndex;
    existingRun = undefined;
    incomingRun = undefined;
  }

  const droppedFromStart = Math.max(0, merged.length - maximumLength);
  const candles = droppedFromStart === 0 ? merged : merged.slice(droppedFromStart);
  return {
    candles,
    metadata: {
      insertions: retainInsertionRanges(insertions, droppedFromStart, candles.length),
      replacedCount,
      deduplicatedCount,
      droppedFromStart,
      gaps: gaps
        .filter((gap) => gap.index > droppedFromStart)
        .map((gap) => ({ ...gap, index: gap.index - droppedFromStart })),
    },
  };
};

/** Replace the proven latest-N suffix while retaining canonical rows before its boundary. */
export const replaceCanonicalCandleSeriesSuffix = <T extends Candle>(
  existing: readonly T[],
  authoritative: readonly T[],
  options: CandleSeriesMergeOptions = {},
): T[] => {
  if (authoritative.length === 0) return [];
  const authoritativeStart = authoritative[0]!.time;
  return mergeOrderedCandleSeries(
    existing.filter((candle) => candle.time < authoritativeStart),
    authoritative,
    options,
  ).candles;
};

/**
 * Constant-time decision for one stream row. Callers can buffer append/replace
 * decisions and run one ordered batch merge per paint instead of cloning the
 * entire chart series for every socket message.
 */
export const planCandleTailUpdate = (
  currentTail: Candle | undefined,
  incoming: Candle,
  expectedIntervalMs?: number,
): CandleTailUpdatePlan => {
  assertCandleTime(incoming.time);
  const interval = resolveExpectedInterval(expectedIntervalMs);
  if (!currentTail) return { kind: 'initialize', gap: null };
  assertCandleTime(currentTail.time);
  if (incoming.time < currentTail.time) return { kind: 'out-of-order', gap: null };
  if (incoming.time === currentTail.time) {
    return { kind: candleValuesEqual(currentTail, incoming) ? 'duplicate' : 'replace', gap: null };
  }
  return {
    kind: 'append',
    gap: toGap(currentTail.time, incoming.time, interval),
  };
};

/**
 * Convenience wrapper for isolated events. It takes the constant-time tail
 * path when possible and falls back to the ordered merge for a late revision.
 * Inputs remain immutable; buffered streams should prefer one batch merge.
 */
export const updateOrderedCandleTail = <T extends Candle>(
  existing: readonly T[],
  incoming: T,
  options: CandleSeriesMergeOptions = {},
): CandleSeriesMergeResult<T> => {
  const maximumLength = resolveMaximumLength(options.maximumLength);
  const plan = planCandleTailUpdate(
    existing[existing.length - 1],
    incoming,
    options.expectedIntervalMs,
  );
  if (plan.kind === 'out-of-order') {
    return mergeOrderedCandleSeries(existing, [incoming], options);
  }

  if (plan.kind === 'replace' || plan.kind === 'duplicate') {
    const droppedFromStart = Math.max(0, existing.length - maximumLength);
    const candles = existing.slice(droppedFromStart);
    if (plan.kind === 'replace') candles[candles.length - 1] = incoming;
    return {
      candles,
      metadata: {
        insertions: [],
        replacedCount: plan.kind === 'replace' ? 1 : 0,
        deduplicatedCount: plan.kind === 'duplicate' ? 1 : 0,
        droppedFromStart,
        gaps: [],
      },
    };
  }

  const droppedFromStart = Math.max(0, existing.length + 1 - maximumLength);
  const candles = [...existing.slice(droppedFromStart), incoming];
  return {
    candles,
    metadata: {
      insertions: [{ index: candles.length - 1, count: 1 }],
      replacedCount: 0,
      deduplicatedCount: 0,
      droppedFromStart,
      gaps: plan.gap ? [{ ...plan.gap, index: candles.length - 1 }] : [],
    },
  };
};
