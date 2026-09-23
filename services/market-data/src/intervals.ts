export const INTERVALS = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '8h',
  '12h',
  '1d',
  '1w',
  '1M',
] as const;
export type Interval = (typeof INTERVALS)[number];

export const isInterval = (value: string): value is Interval =>
  (INTERVALS as readonly string[]).includes(value);

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const INTERVAL_MS: Record<Interval, number> = {
  '1m': MINUTE_MS,
  '5m': 5 * MINUTE_MS,
  '15m': 15 * MINUTE_MS,
  '30m': 30 * MINUTE_MS,
  '1h': 60 * MINUTE_MS,
  '4h': 4 * 60 * MINUTE_MS,
  '8h': 8 * 60 * MINUTE_MS,
  '12h': 12 * 60 * MINUTE_MS,
  '1d': DAY_MS,
  '1w': 7 * DAY_MS,
  // A calendar month is irregular; 31 days is only used to size fetch windows,
  // never to align candle times.
  '1M': 31 * DAY_MS,
};

/**
 * The canonical opening instant of the calendar period a time falls in.
 *
 * Weeks anchor to UTC Monday and months to the UTC first — never to
 * `floor(time / INTERVAL_MS)`, which would anchor weeks to Thursday (epoch 0
 * was a Thursday) and cannot express an irregular calendar month at all.
 *
 * This is a bucket *identity*, not a storage key: settled weekly bars are
 * stored at the exchange's own midnight (04:00 UTC under EDT, 05:00 under
 * EST), so callers group by this value but keep the provider's timestamp.
 */
export const canonicalPeriodOpen = (time: number, timeframe: '1w' | '1M'): number => {
  const date = new Date(time);
  if (timeframe === '1M') return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() - ((date.getUTCDay() + 6) % 7),
  );
};

/** The UTC calendar day a time falls in, used to collapse intra-day restatements. */
export const utcDayStart = (time: number): number => {
  const date = new Date(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
};

const exchangeDayFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The exchange-local calendar day a time falls in, returned as that date's UTC
 * midnight so `canonicalPeriodOpen` can bucket it.
 *
 * Yahoo keys a weekly or monthly bar at the exchange's own midnight: 04:00 UTC
 * for New York under EDT, but Sunday 23:00 UTC for London under BST and Sunday
 * 15:00 UTC for Tokyo. Grouped by the UTC day, an eastern exchange's period
 * anchor falls in the previous UTC week or month and its live row is left alone
 * in the next one. The local date names the period the exchange means.
 */
export const exchangeDayStart = (time: number, timeZone: string): number => {
  if (timeZone === 'UTC') return utcDayStart(time);
  let formatter = exchangeDayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    });
    exchangeDayFormatters.set(timeZone, formatter);
  }
  let year = 0;
  let month = 0;
  let day = 0;
  for (const part of formatter.formatToParts(time)) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
  }
  return Date.UTC(year, month - 1, day);
};
