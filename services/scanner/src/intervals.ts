// Duplicated from `services/market-data` on purpose: each service must stay independently
// deployable, which is the same reason the market-data upstream adapters duplicate the app's.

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

export const VENUES = ['stocks', 'indices'] as const;
export type Venue = (typeof VENUES)[number];

export const isVenue = (value: string): value is Venue =>
  (VENUES as readonly string[]).includes(value);

/**
 * Snapshot intervals the lake does not store, each derived from a stored source series.
 *
 * `2h` is a US stock's `1h` series regrouped into bars anchored at the 09:30 New York open (09:30,
 * 11:30, 13:30 and a short 15:30 bar), the grid TradingView draws. The `1h` refresh job writes the
 * `2h` row beside its own, so neither the refresh queue nor the lake ever holds `2h`. Keeping it out
 * of `INTERVALS` keeps it out of every lake read, of `SCANNER_SNAPSHOT_INTERVALS` (which the
 * data-quality service parses as lake intervals too) and of the queue.
 */
export const DERIVED_SNAPSHOT_INTERVALS = {
  '2h': { source: '1h', hours: 2 },
} as const satisfies Record<string, { source: Interval; hours: 2 | 4 }>;
export type DerivedSnapshotInterval = keyof typeof DERIVED_SNAPSHOT_INTERVALS;

/** The interval of a `scanner_metrics` row: a lake interval, or a derived one. */
export type SnapshotInterval = Interval | DerivedSnapshotInterval;

export const isDerivedSnapshotInterval = (value: string): value is DerivedSnapshotInterval =>
  Object.hasOwn(DERIVED_SNAPSHOT_INTERVALS, value);

/** The lake interval a snapshot row's candles are read from. */
export const snapshotSourceInterval = (interval: SnapshotInterval): Interval =>
  isDerivedSnapshotInterval(interval) ? DERIVED_SNAPSHOT_INTERVALS[interval].source : interval;

/**
 * The intervals a scan may read: the maintained lake intervals, plus each derived interval whose
 * source is among them. A derived interval cannot be configured on its own.
 */
export const scannerMaintainedIntervals = (lakeIntervals: readonly string[]): string[] => [
  ...lakeIntervals,
  ...Object.entries(DERIVED_SNAPSHOT_INTERVALS)
    .filter(([interval, { source }]) => lakeIntervals.includes(source) && !lakeIntervals.includes(interval))
    .map(([interval]) => interval),
];

/**
 * The scanner's timeframe vocabulary is TradingView's (`1`, `60`, `1D`); the lake's is its own
 * (`1m`, `1h`, `1d`). `120` reads the derived `2h` row.
 */
export const SCANNER_TIMEFRAME_TO_INTERVAL: Record<string, SnapshotInterval> = {
  '1': '1m',
  '5': '5m',
  '15': '15m',
  '30': '30m',
  '60': '1h',
  '120': '2h',
  '240': '4h',
  '1D': '1d',
  '1W': '1w',
  '1M': '1M',
};
