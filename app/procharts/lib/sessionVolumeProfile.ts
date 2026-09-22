/**
 * Session Volume Profile: one volume-by-price histogram per trading session, the shape
 * TradingView's chart type of the same name draws.
 *
 * Two things differ from `volumeFootprint.ts`, which buckets a single candle:
 * - a profile spans a whole session, so its source bars are usually a lower timeframe than
 *   the pane's (one 1d pane bar cannot resolve 24 rows on its own);
 * - the up/down split is TradingView's documented rule — the WHOLE of a source bar's volume
 *   goes up when it closed at or above its open, down otherwise. Deliberately not the
 *   footprint's taker-buy calibration, which would diverge from TradingView and would make
 *   Binance behave differently from every venue that cannot report aggressor volume.
 */

export interface SessionVolumeProfileBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SessionVolumeProfileRow {
  priceLow: number;
  priceHigh: number;
  upVolume: number;
  downVolume: number;
  totalVolume: number;
}

export interface SessionVolumeProfile {
  /** Exchange-local calendar day, `YYYY-MM-DD`. Joins a profile to the pane bars that share it. */
  key: string;
  startTime: number;
  endTime: number;
  high: number;
  low: number;
  rowSize: number;
  /** Ascending by price: `rows[0]` is the session low. */
  rows: SessionVolumeProfileRow[];
  pocIndex: number;
  valueAreaLowIndex: number;
  valueAreaHighIndex: number;
  totalVolume: number;
  upVolume: number;
  downVolume: number;
  maxRowVolume: number;
}

export interface SessionVolumeProfileOptions {
  rowCount?: number;
  valueAreaPercent?: number;
}

/** TradingView's `rows` default for the Session Volume Profile chart type. */
export const SESSION_VOLUME_PROFILE_ROW_COUNT = 24;
export const SESSION_VOLUME_PROFILE_VALUE_AREA_PERCENT = 70;

/**
 * The interval a pane above 1h borrows its volume distribution from. TradingView's own table
 * (support/solutions/43000703072) sends every chart resolution of 241 minutes and up to
 * 60-minute source bars, which is why a 1d pane still resolves 24 rows from a single bar.
 */
export const SESSION_VOLUME_PROFILE_SOURCE_TIMEFRAME = '1h';

/**
 * The budget on how far back profiles are built. TradingView caps the whole chart at just
 * under 6,000 histogram rows; at 24 rows a profile that is the same 250 sessions.
 */
export const SESSION_VOLUME_PROFILE_MAX_SESSIONS = 250;

/**
 * TradingView's factory colours for this chart type, read from its own chart model
 * (`mainSeries().properties().state().svpStyle.volumeProfile`): Material Cyan 400 for up
 * volume and Material Pink 400 for down. Literal rather than palette entries for the same
 * reason the bull/bear pair is literal: a canvas cannot read CSS tokens, and these two hues
 * carry meaning in both themes. Shared with the legend, which reports the hovered row in the
 * colours of its two segments.
 */
export const SESSION_VOLUME_PROFILE_UP_COLOR = '#26c6da';
export const SESSION_VOLUME_PROFILE_DOWN_COLOR = '#ec407a';

/**
 * Also TradingView's: rows inside the value area are the same two hues at 0.75, rows outside
 * at 0.5, and the session box is the up hue at 0.05. A mild step rather than a dramatic one —
 * the value area reads as a band, not as a different colour.
 */
export const SESSION_VOLUME_PROFILE_VALUE_AREA_ALPHA = 0.75;
export const SESSION_VOLUME_PROFILE_OUTSIDE_ALPHA = 0.5;
export const SESSION_VOLUME_PROFILE_BOX_ALPHA = 0.05;

/** Panes whose own bars already resolve a session finely enough to profile directly. */
const PANE_SOURCE_TIMEFRAMES: ReadonlySet<string> = new Set(['1m', '5m', '15m', '30m', '1h']);
/** Panes that need `SESSION_VOLUME_PROFILE_SOURCE_TIMEFRAME` bars underneath them. */
const BORROWED_SOURCE_TIMEFRAMES: ReadonlySet<string> = new Set(['4h', '8h', '12h', '1d']);

/**
 * A bar longer than a day straddles sessions, so there is nothing for a per-session profile to
 * attach to. That is the structural reason TradingView's chart type stops working above 1D,
 * and here it means every timeframe except `1w` and `1M`.
 */
export const isSessionVolumeProfileTimeframe = (timeframe: string) =>
  PANE_SOURCE_TIMEFRAMES.has(timeframe) || BORROWED_SOURCE_TIMEFRAMES.has(timeframe);

/** The interval to build profiles from, or null when the pane's own bars are fine enough. */
export const getSessionVolumeProfileSourceTimeframe = (timeframe: string): string | null =>
  BORROWED_SOURCE_TIMEFRAMES.has(timeframe) ? SESSION_VOLUME_PROFILE_SOURCE_TIMEFRAME : null;

const EPSILON = 1e-9;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const isFiniteBar = (bar: SessionVolumeProfileBar) =>
  [bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite);

/**
 * Every IANA zone offset is a whole multiple of 15 minutes, so local midnight always lands on a
 * 15-minute boundary and no bucket of that size can straddle two calendar days. Caching one
 * `Intl.format` per bucket instead of per bar is what keeps a minute pane affordable: formatting
 * dominated the profile cost at 26ms of 40ms over 50,000 bars, and buckets cut it by 15x.
 */
const SESSION_KEY_BUCKET_MS = 900_000;

/**
 * `YYYY-MM-DD` in the exchange's own time zone. TradingView cuts sessions at exchange
 * midnight, not at the viewer's display time zone, so this takes the venue zone rather than
 * the chart's. One `Intl.DateTimeFormat` is reused across every bar because building one per
 * call dominates the profile cost on a pane holding thousands of source bars.
 */
export const createSessionKeyResolver = (timeZone: string) => {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    // An unknown zone must not take the chart down; UTC days still group correctly for crypto.
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Etc/UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }

  const cache = new Map<number, string>();

  return (time: number) => {
    const bucket = Math.floor(time / SESSION_KEY_BUCKET_MS);
    const cached = cache.get(bucket);
    if (cached !== undefined) return cached;

    const key = formatter.format(new Date(time));
    cache.set(bucket, key);
    return key;
  };
};

const createRows = (low: number, high: number, rowCount: number) => {
  const span = high - low;
  const rowSize = span > EPSILON ? span / rowCount : Math.max(Math.abs(high) * 1e-6, EPSILON);
  const rows: SessionVolumeProfileRow[] = Array.from({ length: rowCount }, (_, index) => ({
    priceLow: low + rowSize * index,
    priceHigh: low + rowSize * (index + 1),
    upVolume: 0,
    downVolume: 0,
    totalVolume: 0,
  }));

  return { rows, rowSize };
};

/**
 * TradingView documents only that it "analyzes the price levels where they were traded", so a
 * source bar's volume is spread across the rows its high-low touches in proportion to the
 * overlap. A bar that printed at one price lands wholly in the row holding that price.
 */
const distributeBarVolume = (
  rows: SessionVolumeProfileRow[],
  rowSize: number,
  bar: SessionVolumeProfileBar
) => {
  const isUp = bar.close >= bar.open;
  const addToRow = (row: SessionVolumeProfileRow, volume: number) => {
    if (isUp) row.upVolume += volume;
    else row.downVolume += volume;
  };

  const barSpan = bar.high - bar.low;
  if (barSpan <= EPSILON) {
    const index = clamp(Math.floor((bar.close - rows[0]!.priceLow) / rowSize), 0, rows.length - 1);
    addToRow(rows[index]!, bar.volume);
    return;
  }

  rows.forEach((row) => {
    const overlap = Math.min(row.priceHigh, bar.high) - Math.max(row.priceLow, bar.low);
    if (overlap <= 0) return;
    addToRow(row, bar.volume * (overlap / barSpan));
  });
};

/**
 * TradingView's documented expansion (support/solutions/43000502040): one row at a time from
 * the POC, always taking the larger of the two candidates, and stopping when the next row
 * WOULD carry the running total past the target rather than after it already has. That is why
 * a finished value area covers slightly under its percentage, never over.
 */
const computeValueArea = (
  rows: SessionVolumeProfileRow[],
  pocIndex: number,
  totalVolume: number,
  valueAreaPercent: number
) => {
  const target = totalVolume * clamp(valueAreaPercent / 100, 0.1, 1);
  let lowIndex = pocIndex;
  let highIndex = pocIndex;
  let covered = rows[pocIndex]?.totalVolume ?? 0;

  while (lowIndex > 0 || highIndex < rows.length - 1) {
    const aboveIndex = highIndex < rows.length - 1 ? highIndex + 1 : null;
    const belowIndex = lowIndex > 0 ? lowIndex - 1 : null;
    const aboveVolume = aboveIndex === null ? -1 : rows[aboveIndex]!.totalVolume;
    const belowVolume = belowIndex === null ? -1 : rows[belowIndex]!.totalVolume;

    let takeAbove: boolean;
    if (aboveIndex === null) takeAbove = false;
    else if (belowIndex === null) takeAbove = true;
    else if (aboveVolume !== belowVolume) takeAbove = aboveVolume > belowVolume;
    else {
      // Equal volumes: the row closer to the POC wins, and above wins an equal distance.
      const aboveDistance = aboveIndex - pocIndex;
      const belowDistance = pocIndex - belowIndex;
      takeAbove = aboveDistance <= belowDistance;
    }

    const chosenVolume = takeAbove ? aboveVolume : belowVolume;
    if (covered + chosenVolume > target) break;

    covered += chosenVolume;
    if (takeAbove) highIndex = aboveIndex!;
    else lowIndex = belowIndex!;
  }

  return { valueAreaLowIndex: lowIndex, valueAreaHighIndex: highIndex };
};

const createProfile = (
  key: string,
  bars: readonly SessionVolumeProfileBar[],
  rowCount: number,
  valueAreaPercent: number
): SessionVolumeProfile | null => {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  bars.forEach((bar) => {
    if (bar.low < low) low = bar.low;
    if (bar.high > high) high = bar.high;
  });
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;

  const { rows, rowSize } = createRows(low, high, rowCount);
  bars.forEach((bar) => {
    if (bar.volume > 0) distributeBarVolume(rows, rowSize, bar);
  });

  let totalVolume = 0;
  let upVolume = 0;
  let downVolume = 0;
  let maxRowVolume = 0;
  let pocIndex = 0;

  rows.forEach((row, index) => {
    row.totalVolume = row.upVolume + row.downVolume;
    totalVolume += row.totalVolume;
    upVolume += row.upVolume;
    downVolume += row.downVolume;
    if (row.totalVolume > maxRowVolume) {
      maxRowVolume = row.totalVolume;
      pocIndex = index;
    }
  });

  if (maxRowVolume <= 0) return null;

  const { valueAreaLowIndex, valueAreaHighIndex } = computeValueArea(
    rows,
    pocIndex,
    totalVolume,
    valueAreaPercent
  );

  return {
    key,
    startTime: bars[0]!.time,
    endTime: bars[bars.length - 1]!.time,
    high,
    low,
    rowSize,
    rows,
    pocIndex,
    valueAreaLowIndex,
    valueAreaHighIndex,
    totalVolume,
    upVolume,
    downVolume,
    maxRowVolume,
  };
};

/**
 * Bars must be ascending in time. Sessions are cut wherever `resolveSessionKey` changes, so a
 * gap in the feed splits nothing that the exchange calendar would not have split anyway.
 */
export const computeSessionVolumeProfiles = (
  bars: readonly SessionVolumeProfileBar[],
  resolveSessionKey: (time: number) => string,
  options: SessionVolumeProfileOptions = {}
): SessionVolumeProfile[] => {
  const rowCount = Math.max(1, Math.round(options.rowCount ?? SESSION_VOLUME_PROFILE_ROW_COUNT));
  const valueAreaPercent = options.valueAreaPercent ?? SESSION_VOLUME_PROFILE_VALUE_AREA_PERCENT;
  const groups: Array<{ key: string; bars: SessionVolumeProfileBar[] }> = [];

  bars.forEach((bar) => {
    if (!isFiniteBar(bar)) return;
    const key = resolveSessionKey(bar.time);
    const active = groups[groups.length - 1];
    if (active && active.key === key) {
      active.bars.push(bar);
      return;
    }
    groups.push({ key, bars: [bar] });
  });

  return groups
    .map((group) => createProfile(group.key, group.bars, rowCount, valueAreaPercent))
    .filter((profile): profile is SessionVolumeProfile => profile !== null);
};

/**
 * The row a price falls in, for the legend's `[up, down, total]` readout. Returns null when the
 * price sits outside the session's range.
 */
export const findSessionVolumeProfileRowIndex = (
  profile: SessionVolumeProfile,
  price: number
): number | null => {
  if (!Number.isFinite(price)) return null;
  if (price < profile.rows[0]!.priceLow || price > profile.rows[profile.rows.length - 1]!.priceHigh) {
    return null;
  }
  const index = Math.floor((price - profile.rows[0]!.priceLow) / profile.rowSize);
  return clamp(index, 0, profile.rows.length - 1);
};
