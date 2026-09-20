import type { Candle } from '../types/market.ts';
import type { ViewRange } from '../types/rendering.ts';
import { STOCK_STREAM_POLL_MS } from '../../../lib/stock-stream.ts';
import { CRYPTO_WEBSOCKET_VENUES } from './crypto-websocket-coordinator.ts';
import { getSymbolVenue, isYahooFinanceVenue, type Venue } from './symbol-venue.ts';
import { DAY_MS, HOUR_MS, getCandleCloseTime, timeframeToMilliseconds } from './timeframes.ts';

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

/*
 * The settled / forming boundary.
 *
 * A chart series is two different kinds of data in one array. Everything up to
 * the settled horizon is history: an authority proved those intervals closed,
 * and they only ever change through an explicit authoritative replacement.
 * Anything after it is display state — most often a single forming bar, a
 * reading of an interval still in progress, whose OHLC moves on every tick.
 *
 * Painters, indicators and drawings want both, which is why the pane keeps one
 * materialized array. Persistence, alert evaluation and repair anchoring must
 * see only the first kind, and every place that had to re-derive the boundary
 * from a nullable sibling field was a place it could be got wrong.
 *
 * `settledThrough` is that boundary as one intrinsic, monotonic fact. It is
 * deliberately not `confirmedThrough`, which answers a different question --
 * "does this feed have authority right now" -- and is therefore cleared the
 * moment a socket drops. Losing authority does not un-close a bar that already
 * closed, so the boundary has to survive a degradation that the authority flag
 * does not; anchoring a reconnect repair on `confirmedThrough ?? lastCandle`
 * otherwise anchors it on the forming bar and under-repairs the gap.
 */

/**
 * Monotonic high-water mark of proven-closed bars.
 *
 * Pass `previous: null` for an authoritative replacement that truncates the
 * series: the incoming authority then defines the horizon outright, rather than
 * an older, higher mark surviving past rows that no longer exist.
 */
export const advanceSettledThrough = (
  previous: number | null,
  observed: number | null,
): number | null => {
  const resolved = Math.max(previous ?? 0, observed ?? 0);
  return resolved > 0 ? resolved : null;
};

/** A horizon can never outrun the rows still present after a truncation. */
export const clampSettledThroughToSeries = (
  settledThrough: number | null,
  candles: readonly Candle[],
): number | null => {
  if (settledThrough === null || candles.length === 0) return null;
  const latest = candles[candles.length - 1]!.time;
  return Math.min(settledThrough, latest);
};

/** `advanceSettledThrough` then `clampSettledThroughToSeries`, as one step. */
export const resolveSettledThrough = (
  previous: number | null,
  observed: number | null,
  candles: readonly Candle[],
): number | null =>
  clampSettledThroughToSeries(advanceSettledThrough(previous, observed), candles);

/**
 * The prefix an authority has proved closed.
 *
 * Returns the input by reference when nothing follows the horizon, so the
 * settled case allocates nothing. A `null` horizon means nothing is proven, so
 * nothing is settled -- callers must not treat "no authority yet" as "all of
 * this is history".
 */
export const selectSettledCandlePrefix = <T extends Candle>(
  candles: readonly T[],
  settledThrough: number | null,
): readonly T[] => {
  if (settledThrough === null) return [];

  let settledLength = candles.length;
  while (settledLength > 0 && candles[settledLength - 1]!.time > settledThrough) {
    settledLength -= 1;
  }
  return settledLength === candles.length ? candles : candles.slice(0, settledLength);
};

/**
 * The interval still in progress, if the series has one.
 *
 * This is the newest row only when it sits beyond the settled horizon. It is
 * the complement of `selectSettledCandlePrefix`: rows between the horizon and
 * the tail are unconfirmed history, not the forming bar.
 */
export const selectFormingCandle = <T extends Candle>(
  candles: readonly T[],
  settledThrough: number | null,
): T | null => {
  const latest = candles[candles.length - 1];
  if (!latest) return null;
  return settledThrough === null || latest.time > settledThrough ? latest : null;
};

/**
 * The newest bar's close, but only while that bar's interval is still open.
 *
 * Answers "is this a price now" for anything outside the chart -- the watchlist
 * row, the symbol header, the document title -- which needs to know whether a
 * series' tail can stand in for a live quote.
 *
 * Deliberately clock-based rather than horizon-based, which is what separates it
 * from `selectFormingCandle`. A pane painted from `candleSnapshotCache`, or from
 * an unconfirmed `x-candle-cache: stale` response, has no settled horizon at all: to
 * `selectFormingCandle` its last row therefore looks like the forming bar, when
 * in fact it is a bar that closed hours or days ago. Asking the calendar instead
 * cannot be fooled that way -- a closed interval is closed no matter which
 * authority, or none, delivered the row.
 */
export const selectOpenBarClose = (
  candles: readonly Candle[],
  timeframe: string,
  now = Date.now(),
): number | null => {
  const latest = candles[candles.length - 1];
  if (!latest || !Number.isFinite(latest.close)) return null;
  return getCandleCloseTime(latest.time, timeframe) > now ? latest.close : null;
};

/**
 * How far behind the pane's tail may fall before it is called delayed.
 *
 * Three relay polls. Stock bars reach the browser through the `/api/stocks/stream`
 * poll, so a bar that opens now is delivered on the next tick at the earliest, and a
 * lake write that just missed a tick waits for the one after -- two polls of ordinary
 * delay, plus one of headroom. It lands on the same 30s the server independently calls
 * "no longer immediate" (`SNAPSHOT_IMMEDIATE_MAX_AGE_MS`), which is the right order of
 * magnitude from the other side of the same pipe. Crypto sockets push within a second
 * or two and are nowhere near it.
 */
export const PANE_STALE_GRACE_MS = 3 * STOCK_STREAM_POLL_MS;

/**
 * Timeframes the lake builds by aggregating hourly source rows.
 *
 * Mirrors `HOURLY_AGGREGATED_INTERVALS` in `services/market-data/src/backtests.ts`,
 * which applies the same one-hour lag for the same reason.
 */
const HOURLY_AGGREGATED_TIMEFRAMES: ReadonlySet<string> = new Set(['4h', '8h', '12h']);

/**
 * Extra allowance for a bucket whose last source row can close after its nominal end.
 *
 * The lake derives 4h/8h/12h Yahoo-venue candles from hourly bars inside *epoch-aligned*
 * buckets, while the hourly rows themselves are anchored to the session open -- 13:30,
 * 14:30, 15:30 UTC for a US equity. So the 12:00 bucket's last constituent is the 15:30
 * row, which does not close until 16:30, and the 16:00 bucket cannot exist until that row
 * lands. Judged on the nominal 16:00 close, a perfectly healthy pane reads as delayed for
 * the half hour in between -- every trading day, with a second window in winter. The
 * market-data service already compensates for exactly this offset in three places
 * (`backtests.ts`, `candle-batch-settlement.ts`, the completion lookahead in `_lib.ts`);
 * `getCandleCloseTime` does not, so the allowance belongs here.
 *
 * Crypto is unaffected: its buckets are epoch-aligned all the way down, so a 4h key is a
 * real 4h of source data.
 */
const getAggregationLagMs = (venue: ReturnType<typeof getSymbolVenue>, timeframe: string) =>
  isYahooFinanceVenue(venue) && HOURLY_AGGREGATED_TIMEFRAMES.has(timeframe) ? HOUR_MS : 0;

/**
 * Venues that genuinely never close, and so need no session report to be judged.
 *
 * Deliberately an allow-list rather than "not a Yahoo venue". A symbol *expression*
 * (`AAPL/MSFT`) is neither: it is never subscribed to the relay, so it has no session to
 * report, but its legs keep equity hours. Treating it as continuously traded lit the chip
 * every night and all weekend on every ratio chart.
 *
 * Derived from `CRYPTO_WEBSOCKET_VENUES` rather than restated, and typed `Venue` rather
 * than `string`, so a seventh crypto venue joins it automatically and a typo fails the
 * typecheck. A hand-copied list stayed correct only by luck: dropping five of its six
 * members left the whole suite green, because the tests only ever chart BTCUSDT.
 */
const CONTINUOUS_VENUES: ReadonlySet<Venue> = new Set<Venue>(CRYPTO_WEBSOCKET_VENUES);

/**
 * The pane's feed transport state, as `ChartWorkspace` maintains it.
 *
 * Declared here rather than beside the pane state because the freshness fold below has
 * to name it, and this module cannot import a component.
 */
export type PaneFeedStatus = 'connecting' | 'live' | 'degraded' | 'offline';

/**
 * Since when the feed has stopped vouching for a series, tagged with the series it
 * describes -- the same self-invalidating shape as `SettledHorizon`, for the same reason.
 * A pane keeps its previous candles while a new symbol loads, so an untagged instant would
 * let one instrument's lapse light the chip on another instrument's first paint.
 */
export interface FeedUnconfirmedSince {
  seriesKey: string;
  since: number;
}

/**
 * Folds one feed transition into the lapse stamp: the single rule behind the stale chip's
 * positive-evidence gate, kept pure so each of its failure modes is a unit test.
 *
 *   - `live` over a verified tail clears it. If it did not, the relay's 14-minute stream
 *     deadline -- which drops every stock pane to `offline` for a second or two, roughly a
 *     hundred times a night -- would accumulate into a false positive by morning.
 *   - `connecting` carries it. A repair in flight is not evidence either way: a fresh load,
 *     a symbol switch, a tab waking. If it cleared the stamp, a flapping outage whose every
 *     retry passes through `connecting` would never reach one grace.
 *   - `degraded`, `offline`, and `live` over an unverified tail start it, once. The instant
 *     is the FIRST tick the feed stopped vouching, never the latest, so a persisting fault
 *     ages and a transient one does not.
 *
 * Returns `previous` by reference when nothing moved, so the fold cannot by itself churn
 * React.
 */
export const reconcileFeedUnconfirmedSince = (
  previous: FeedUnconfirmedSince | null,
  seriesKey: string,
  feedStatus: PaneFeedStatus,
  tailUnverified: boolean,
  now: number,
): FeedUnconfirmedSince | null => {
  // Optional chaining, like `reconcileSettledHorizon`: a pane restored from an older
  // persisted shape reaches this fold without the field, and the fold must not throw
  // inside the one state updater every transport shares.
  const carried = previous?.seriesKey === seriesKey ? previous : null;
  if (feedStatus === 'connecting') return carried;
  if (feedStatus === 'live' && !tailUnverified) return null;
  return carried ?? { seriesKey, since: now };
};

/**
 * How long ago a tail may have closed and still be called stale rather than ended.
 *
 * A feed that stops answering for a live symbol leaves a tail minutes to days behind. A
 * symbol that has stopped trading -- delisted, or halted past Yahoo's seven-day intraday
 * retention -- answers "no bars" for ever, and its chart is correct: the series ended. The
 * two are byte-identical on the wire, so the tail's own age is what separates them, and a
 * chip that stayed lit for months on a correct chart would be the overclaim this feature
 * was born from. `isPaneTailStale` floors this at two intervals so a monthly pane whose
 * forming bar is missing -- a tail that closed up to a month ago -- is still judged.
 */
export const PANE_STALE_MAX_TAIL_AGE_MS = 7 * DAY_MS;

export interface PaneFreshnessInput {
  candles: readonly Candle[];
  timeframe: string;
  /** Venue-prefixed, as the pane holds it -- the venue decides who is judged and the lag. */
  symbol: string;
  /**
   * Since when the feed has stopped vouching for this series, or null while it does.
   * Maintained by `reconcileFeedUnconfirmedSince` in the pane fold; never set by a writer.
   */
  feedUnconfirmedSince: FeedUnconfirmedSince | null;
  /**
   * Has bar replay cut this series short? A truncated tail is closed by construction.
   * `isReplayTruncating` is the one place that answers this -- an armed picker is not
   * truncating anything, and a live pane under it must still be judged.
   */
  replayTruncated?: boolean;
  now?: number;
}

/**
 * Is this pane painting a bar whose interval already closed, while its feed has stopped
 * vouching for it?
 *
 * The second fact the instrument legend had no way to tell. `session-glyph` reports the
 * *market* session, so a pane still holding the previous session's bar showed a green
 * "Market open" dot beside a stale price with nothing to say otherwise -- the user-visible
 * shape of the opening-bell report.
 *
 * Two facts, both required, and the order matters. **Positive evidence first**: the feed
 * has reported that it is not vouching for this series -- the relay said `degraded`, the
 * transport went `offline`, or the lake's tail refresh came back `fresh-unverified` -- and
 * has said so for at least one delivery grace. Nothing on a healthy feed reaches past that
 * gate, which is what retires the three ways the first cut lit on a correct pane, with no
 * calendar anywhere: a thin symbol with no print this minute, a commodity future inside the
 * CME halt that Yahoo's 24-hour session window does not model, and every weekend. All three
 * score `fresh` in the lake, because its tail window is anchored to the stored newest bar
 * and always returns it. **Then the clock**: the newest bar's interval closed more than one
 * grace ago, so there is something to be behind on -- a feed hiccup over a bar still forming
 * is not yet visible and is not reported.
 *
 * Deliberately not the market session. The session report comes from the same Yahoo
 * request whose failure this exists to report, so gating on it kept the chip dark through
 * exactly the outage it was built for, and lit it for an hour a day on futures because
 * Yahoo's session window has no halt in it. The glyph keeps the session; this reads the
 * feed. Nor is it `pane.candlesConfirmed`: that flag is authority -- cleared the moment a
 * socket drops, restored on reconnect, and already spoken for as the alert gate -- while
 * this needs a lapse that persists and ages.
 *
 * What it cannot see, and says so: a lake whose upstream keeps answering with rows that
 * are simply old. That vouches every tick, and no feed-side value can tell it from a quiet
 * symbol. Catching it needs an independent price, which is a different affordance.
 *
 * Everything else is a guard against lighting when nothing is wrong, because a badge that
 * lights routinely is read as decoration within a day: **replay** truncates the series at
 * the user's cursor, so its tail is closed by construction; **only a pane with a transport
 * that can vouch is judged** -- a symbol expression has none, so "nothing vouched" is true
 * of it by construction and says nothing about its legs; **an empty pane is loading**,
 * which is the skeleton's job; **the grace and the aggregation lag** cover the delivery a
 * poll-based feed owes before absence means anything; and **a tail that closed more than
 * `PANE_STALE_MAX_TAIL_AGE_MS` ago is a series that ended**, not one that is late.
 *
 * Clock-dependent, so callers derive it at render and never store it on the pane: a stored
 * copy of this would itself go stale, which is the failure it exists to report.
 */
export const isPaneTailStale = ({
  candles,
  timeframe,
  symbol,
  feedUnconfirmedSince,
  replayTruncated = false,
  now = Date.now(),
}: PaneFreshnessInput): boolean => {
  const tail = candles[candles.length - 1];
  if (replayTruncated || !tail) return false;

  const venue = getSymbolVenue(symbol);
  if (!isYahooFinanceVenue(venue) && !CONTINUOUS_VENUES.has(venue)) return false;

  // 1. The feed has stopped vouching, and has for at least one grace. A lapse younger than
  //    that is the relay's stream deadline or a single missed poll, not an outage.
  if (feedUnconfirmedSince === null || feedUnconfirmedSince.since > now - PANE_STALE_GRACE_MS) {
    return false;
  }

  // 2. ...and the bar on screen is actually behind. Ask the same primitive a weaker
  //    question -- "was the tail still open one delivery ago" -- by shifting the clock
  //    rather than loosening the comparison, so `selectOpenBarClose`'s boundary semantics
  //    stay exactly as they are.
  const lag = getAggregationLagMs(venue, timeframe);
  if (selectOpenBarClose(candles, timeframe, now - PANE_STALE_GRACE_MS - lag) !== null) {
    return false;
  }

  // 3. ...and not by so much that the series has simply ended.
  const tailClose = getCandleCloseTime(tail.time, timeframe) + lag;
  const maxAge = Math.max(PANE_STALE_MAX_TAIL_AGE_MS, 2 * timeframeToMilliseconds(timeframe));
  return tailClose >= now - maxAge;
};
/** Consecutive quiet quote polls before a stream is treated as idle. */
export const QUOTE_FALLBACK_QUIET_POLLS = 2;

export interface QuotePollRevisionOptions {
  /** The pane's venue holds its own exchange socket, so a silent one is possible. */
  streamed: boolean;
  timeframe: string;
  /** The venue quote's last price, if the poll has one. */
  quote: number | undefined;
  /** Consecutive polls in which the newest candle's close did not move. */
  quietPolls: number;
  now?: number;
}

/**
 * The series a silent stream should be repaired to from the venue quote poll, or `null`
 * when the poll has no standing to touch it.
 *
 * A venue's stream host can be unreachable for a whole network or region --
 * `fstream.binance.com` will complete a TLS handshake and then deliver nothing, so the
 * socket looks healthy while the price line silently stops. The quote poll does not share
 * that failure mode, so a newest candle that has not moved for `QUOTE_FALLBACK_QUIET_POLLS`
 * polls while the poll disagrees is taken as an idle stream, and the poll drives the bar. A
 * live stream always wins: its ticks keep changing the close, so this never engages.
 *
 * Two conditions bound it, because a quote is a price *now* while a pane's newest candle
 * is only sometimes the interval that price belongs to:
 *
 *   - `streamed` -- only venues holding their own socket qualify. The Yahoo-served venues
 *     reach the same lake over the SSE relay that already feeds this quote, so a fallback
 *     buys them nothing and can only invent a disagreement with themselves.
 *   - the newest candle's interval must still be open, asked of the clock rather than of a
 *     settled horizon, because a pane painted from a cached snapshot has no horizon at all.
 *     Without it, a daily stock pane at the opening bell -- whose newest bar is yesterday's,
 *     settled and therefore permanently quiet -- had today's live price written into
 *     yesterday's close, high and low every five seconds. That is how a missing current-day
 *     candle came to look like a present one to the legend, indicators, drawings and alerts.
 */
export const reviseFormingCandleFromQuote = <T extends Candle>(
  candles: readonly T[],
  options: QuotePollRevisionOptions,
): T[] | null => {
  const latest = candles[candles.length - 1];
  const { quote } = options;
  if (!options.streamed || !latest || quote === undefined || !Number.isFinite(quote)) return null;
  if (options.quietPolls < QUOTE_FALLBACK_QUIET_POLLS || quote === latest.close) return null;
  if (selectOpenBarClose(candles, options.timeframe, options.now) === null) return null;

  const revised = candles.slice();
  revised[revised.length - 1] = {
    ...latest,
    close: quote,
    high: Math.max(latest.high, quote),
    low: Math.min(latest.low, quote),
  };
  return revised;
};

/**
 * A settled horizon tagged with the series it describes.
 *
 * The tag is what makes the horizon safe to carry on a spread. A pane keeps its
 * previous candles while a new symbol loads, so an untagged number would let one
 * instrument's horizon validate another instrument's rows; binding the two
 * together means a symbol, timeframe or refresh change invalidates it
 * intrinsically, with no reset needed at any call site.
 */
export interface SettledHorizon {
  seriesKey: string;
  through: number;
}

/**
 * Folds one state transition into the horizon: carry it only within the same
 * series, advance it monotonically, and clamp it to rows that still exist.
 *
 * Returns `previous` by reference when nothing moved, so normalizing every
 * transition cannot by itself churn React.
 */
export const reconcileSettledHorizon = (
  previous: SettledHorizon | null,
  seriesKey: string,
  observed: number | null,
  candles: readonly Candle[],
): SettledHorizon | null => {
  const carried = previous?.seriesKey === seriesKey ? previous.through : null;
  const through = resolveSettledThrough(carried, observed, candles);
  if (through === null) return previous === null ? previous : null;
  return previous !== null && previous.seriesKey === seriesKey && previous.through === through
    ? previous
    : { seriesKey, through };
};

/** The horizon's value, or `null` when it describes a different series. */
export const settledHorizonThrough = (
  horizon: SettledHorizon | null,
  seriesKey: string,
): number | null => (horizon !== null && horizon.seriesKey === seriesKey ? horizon.through : null);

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
