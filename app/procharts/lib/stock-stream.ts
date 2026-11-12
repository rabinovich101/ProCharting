export interface CanonicalStockCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StockStreamSubscription {
  symbol: string;
  timeframe: string;
  /**
   * Present only for an extended-hours series. Not `session`: SSE `session` events already use
   * that field for the market phase (pre/regular/post/closed), and every event spreads its
   * subscription, so the two would collide on one payload.
   */
  tradingHours?: 'extended';
}

export interface CanonicalStockBarsDelta {
  candles: Array<CanonicalStockCandle & { revision: string }>;
  replaceFrom?: number;
}

export const STOCK_STREAM_POLL_MS = 10_000;

// A regular key stays exactly what it was, so every map keyed by it is unchanged.
export const stockSeriesKey = ({ symbol, timeframe, tradingHours }: StockStreamSubscription): string =>
  tradingHours === 'extended'
    ? `${symbol}\u0000${timeframe}\u0000extended`
    : `${symbol}\u0000${timeframe}`;

/**
 * `SYM|TF`, or `SYM|TF|extended`. A relay that predates extended hours splits a token at its last
 * `|`, so it reads `SYM|TF` as the symbol, which fails its symbol check, and drops the series
 * instead of serving regular bars under an extended pane.
 */
const stockSeriesToken = ({ symbol, timeframe, tradingHours }: StockStreamSubscription): string =>
  tradingHours === 'extended' ? `${symbol}|${timeframe}|extended` : `${symbol}|${timeframe}`;

export const createStockStreamSearchParams = (
  subscriptions: readonly StockStreamSubscription[],
): URLSearchParams => {
  const byKey = new Map(
    subscriptions.map((subscription) => [stockSeriesKey(subscription), subscription]),
  );
  const series = Array.from(byKey.values()).sort((left, right) =>
    stockSeriesKey(left).localeCompare(stockSeriesKey(right)),
  );
  const params = new URLSearchParams();
  for (const subscription of series) {
    params.append('series', stockSeriesToken(subscription));
  }
  params.set(
    'symbols',
    Array.from(new Set(series.map(({ symbol }) => symbol)))
      .sort()
      .join(','),
  );
  return params;
};

export const stockCandleRevision = (candle: CanonicalStockCandle): string =>
  [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume].join(':');

export const createCanonicalStockBarsDelta = (
  previous: Map<number, string>,
  candles: readonly CanonicalStockCandle[],
  authoritative: boolean,
): CanonicalStockBarsDelta | null => {
  const currentTimes = new Set(candles.map(({ time }) => time));
  const missingPreviousTimes = authoritative
    ? Array.from(previous.keys()).filter((time) => !currentTimes.has(time))
    : [];
  const authoritativeStart = candles[0]?.time ?? 1;
  // A timestamp older than the new tail's first row normally just rolled out
  // of the fixed latest-N window. Only an omission inside the returned suffix
  // proves a canonical deletion that clients should apply.
  const removedTimes = missingPreviousTimes.filter((time) => time >= authoritativeStart);
  if (authoritative) {
    for (const time of missingPreviousTimes) previous.delete(time);
  }

  const revisedCandles: CanonicalStockBarsDelta['candles'] = [];
  for (const candle of candles) {
    const revision = stockCandleRevision(candle);
    if (previous.get(candle.time) === revision) continue;
    previous.set(candle.time, revision);
    revisedCandles.push({ ...candle, revision });
  }

  if (removedTimes.length === 0) {
    return revisedCandles.length > 0 ? { candles: revisedCandles } : null;
  }

  return {
    // When the authoritative tail becomes empty, 1 means replace the complete
    // positive-timestamp series. Otherwise rebuild from the earliest affected
    // point with the full current tail, not only the revised subset.
    replaceFrom: candles.length === 0 ? 1 : Math.min(...removedTimes, authoritativeStart),
    candles: candles.map((candle) => ({
      ...candle,
      revision: stockCandleRevision(candle),
    })),
  };
};

/** Rejects an SSE batch atomically so malformed rows can never accompany a replace directive. */
export const parseCanonicalStockCandles = (payload: unknown): CanonicalStockCandle[] | null => {
  if (!Array.isArray(payload)) return null;

  const byTime = new Map<number, CanonicalStockCandle>();
  for (const row of payload) {
    const values = Array.isArray(row)
      ? row
      : row && typeof row === 'object'
        ? [
            (row as Partial<CanonicalStockCandle>).time,
            (row as Partial<CanonicalStockCandle>).open,
            (row as Partial<CanonicalStockCandle>).high,
            (row as Partial<CanonicalStockCandle>).low,
            (row as Partial<CanonicalStockCandle>).close,
            (row as Partial<CanonicalStockCandle>).volume,
          ]
        : null;
    if (!values || values.length < 6) return null;
    const [time, open, high, low, close, volume] = values;
    if (
      !Number.isSafeInteger(time) ||
      (time as number) <= 0 ||
      typeof open !== 'number' ||
      !Number.isFinite(open) ||
      typeof high !== 'number' ||
      !Number.isFinite(high) ||
      typeof low !== 'number' ||
      !Number.isFinite(low) ||
      typeof close !== 'number' ||
      !Number.isFinite(close) ||
      typeof volume !== 'number' ||
      !Number.isFinite(volume) ||
      volume < 0 ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    ) {
      return null;
    }
    byTime.set(time as number, { time: time as number, open, high, low, close, volume });
  }

  return Array.from(byTime.values()).sort((left, right) => left.time - right.time);
};

export const applyCanonicalStockCandle = <Candle extends CanonicalStockCandle>(
  candles: readonly Candle[],
  incoming: Candle,
): { candles: Candle[]; appended: boolean; insertedAt: number | null } => {
  let low = 0;
  let high = candles.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candle = candles[middle]!;
    if (candle.time === incoming.time) {
      if (stockCandleRevision(candle) === stockCandleRevision(incoming)) {
        return { candles: candles as Candle[], appended: false, insertedAt: null };
      }
      const updated = [...candles];
      updated[middle] = incoming;
      return { candles: updated, appended: false, insertedAt: null };
    }
    if (candle.time < incoming.time) low = middle + 1;
    else high = middle - 1;
  }

  const updated = [...candles];
  updated.splice(low, 0, incoming);
  return { candles: updated, appended: low === candles.length, insertedAt: low };
};

/**
 * One-release compatibility for the previous relay, whose `bar` payload is
 * always one minute and has no timeframe. One-minute panes replace the whole
 * row; larger panes roll it forward without counting the bootstrap minute
 * twice until every server is on the canonical per-timeframe protocol.
 */
export const applyLegacyStockMinuteCandle = <Candle extends CanonicalStockCandle>(
  candles: readonly Candle[],
  incoming: Candle,
  intervalMs: number,
  previousMinute?: CanonicalStockCandle,
): { candles: Candle[]; appended: boolean; insertedAt: number | null } => {
  if (!Number.isFinite(intervalMs) || intervalMs <= 60_000) {
    return applyCanonicalStockCandle(candles, incoming);
  }

  const lastCandle = candles[candles.length - 1];
  // Stock intraday bars are anchored at the 09:30 New York session open (for
  // example, 1h starts at 09:30 rather than an epoch-aligned 09:00). Preserve
  // the pane's existing anchor when assigning a legacy minute to its bucket.
  const bucketStart =
    lastCandle && incoming.time >= lastCandle.time
      ? lastCandle.time + Math.floor((incoming.time - lastCandle.time) / intervalMs) * intervalMs
      : Math.floor(incoming.time / intervalMs) * intervalMs;
  if (lastCandle?.time === bucketStart) {
    // The first event overlaps the HTTP bootstrap in normal operation, so its
    // volume is already represented. Later minutes add once; a same-minute
    // reconnect/revision contributes only its volume delta.
    const volumeDelta =
      previousMinute === undefined
        ? 0
        : previousMinute.time === incoming.time
          ? incoming.volume - previousMinute.volume
          : incoming.volume;
    const revised = {
      ...lastCandle,
      high: Math.max(lastCandle.high, incoming.high),
      low: Math.min(lastCandle.low, incoming.low),
      close: incoming.close,
      volume: Math.max(0, lastCandle.volume + volumeDelta),
    } as Candle;
    if (stockCandleRevision(revised) === stockCandleRevision(lastCandle)) {
      return { candles: candles as Candle[], appended: false, insertedAt: null };
    }
    const updated = [...candles];
    updated[updated.length - 1] = revised;
    return { candles: updated, appended: false, insertedAt: null };
  }
  if (lastCandle && bucketStart <= lastCandle.time) {
    return { candles: candles as Candle[], appended: false, insertedAt: null };
  }

  return {
    candles: [...candles, { ...incoming, time: bucketStart }],
    appended: true,
    insertedAt: candles.length,
  };
};

export const preserveCandleWindowAfterInsertion = <
  Range extends { startIndex: number; endIndex: number },
>(
  range: Range,
  insertedAt: number,
): Range =>
  insertedAt <= range.startIndex
    ? { ...range, startIndex: range.startIndex + 1, endIndex: range.endIndex + 1 }
    : range;
