const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const EPS_FORMATTER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 4,
});
const REVENUE_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 2,
});
const SURPRISE_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'percent',
  signDisplay: 'exceptZero',
  maximumFractionDigits: 2,
});
const EVENT_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

export const EARNINGS_MARKER_SIZE_PX = 22;
export const MAX_EARNINGS_QUERY_YEARS = 10;

export const getEarningsRefreshDelayMs = (
  expiryTimestamps: readonly (number | undefined)[],
  now: number,
  retryDelayMs: number,
): number | null => {
  if (expiryTimestamps.length === 0) return null;

  let nextExpiry = Number.POSITIVE_INFINITY;
  for (const expiresAt of expiryTimestamps) {
    if (expiresAt === undefined || !Number.isFinite(expiresAt) || expiresAt <= now) {
      return Math.max(1, retryDelayMs);
    }
    nextExpiry = Math.min(nextExpiry, expiresAt);
  }

  return Math.max(1, nextExpiry - now);
};

export type EarningsEventHour = 'bmo' | 'amc' | 'dmh' | null;
export type EarningsEventState = 'positive' | 'negative' | 'estimated';

export interface StockEarningsEvent {
  id: string;
  symbol: string;
  date: string;
  hour: EarningsEventHour;
  epsActual: number | null;
  epsEstimate: number | null;
  revenueActual: number | null;
  revenueEstimate: number | null;
  quarter: number | null;
  year: number | null;
}

export interface EarningsQueryDateRange {
  from: string;
  to: string;
}

export interface EarningsCandleLike {
  time: number;
}

export interface EarningsViewRangeLike {
  startIndex: number;
  candlesPerView: number;
  endIndex?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const toNullableFiniteNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const isIsoDate = (value: string): boolean => {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(timestamp)) return false;
  return new Date(timestamp).toISOString().slice(0, 10) === value;
};

const parseEarningsHour = (value: unknown): EarningsEventHour => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized === 'bmo' || normalized === 'amc' || normalized === 'dmh' ? normalized : null;
};

/** TradingView paints earnings badges only while every bar owns at least two CSS pixels. */
export const shouldShowEarningsMarkers = (intervalMs: number, barSpacingPx: number): boolean => {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return false;
  return Number.isFinite(barSpacingPx) && barSpacingPx >= 2;
};

export const getEarningsMarkerX = (
  logicalIndex: number,
  viewRange: Pick<EarningsViewRangeLike, 'startIndex' | 'candlesPerView'>,
  chartArea: { left: number; width: number },
): number =>
  chartArea.left +
  ((logicalIndex - viewRange.startIndex + 0.5) / viewRange.candlesPerView) * chartArea.width;

export const resolveEarningsMarkerLogicalIndex = (
  intervalMs: number,
  exactDateCandleIndex: number | undefined,
  sessionLogicalIndex: number,
): number =>
  Number.isFinite(intervalMs) && intervalMs > 0 && intervalMs < DAY_MS
    ? sessionLogicalIndex
    : (exactDateCandleIndex ?? sessionLogicalIndex);

export const getEarningsEventState = (event: StockEarningsEvent): EarningsEventState => {
  const comparison =
    event.epsActual !== null && event.epsEstimate !== null
      ? event.epsActual - event.epsEstimate
      : event.revenueActual !== null && event.revenueEstimate !== null
        ? event.revenueActual - event.revenueEstimate
        : null;

  if (comparison === null) return 'estimated';
  return comparison >= 0 ? 'positive' : 'negative';
};

export const getEarningsEventTimestamp = (
  event: Pick<StockEarningsEvent, 'date' | 'hour'>,
): number => {
  if (!isIsoDate(event.date)) return Number.NaN;
  const dateStart = Date.parse(`${event.date}T00:00:00Z`);
  const sessionHour = event.hour === 'bmo' ? 13 : event.hour === 'amc' ? 21 : 17;
  return dateStart + sessionHour * HOUR_MS;
};

export const getEarningsSessionLabel = (hour: StockEarningsEvent['hour']): string => {
  if (hour === 'bmo') return 'Before market open';
  if (hour === 'amc') return 'After market close';
  if (hour === 'dmh') return 'During market hours';
  return 'Session not reported';
};

export const formatEarningsMetricValue = (
  value: number | null,
  kind: 'eps' | 'revenue',
): string => {
  if (value === null || !Number.isFinite(value)) return '—';
  return kind === 'eps' ? EPS_FORMATTER.format(value) : REVENUE_FORMATTER.format(value);
};

export const formatEarningsSurprisePercent = (
  actual: number | null,
  estimate: number | null,
): string => {
  if (
    actual === null ||
    estimate === null ||
    !Number.isFinite(actual) ||
    !Number.isFinite(estimate) ||
    estimate === 0
  ) {
    return '—';
  }

  return SURPRISE_FORMATTER.format((actual - estimate) / Math.abs(estimate));
};

export const formatEarningsEventDate = (
  value: string | Pick<StockEarningsEvent, 'date'>,
): string => {
  const date = typeof value === 'string' ? value : value.date;
  if (!isIsoDate(date)) return '—';
  return EVENT_DATE_FORMATTER.format(Date.parse(`${date}T00:00:00Z`));
};

export const parseStockEarningsPayload = (payload: unknown): StockEarningsEvent[] => {
  const candidates = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.events)
      ? payload.events
      : isRecord(payload) && Array.isArray(payload.earningsCalendar)
        ? payload.earningsCalendar
        : [];
  const events = new Map<string, StockEarningsEvent>();

  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    const symbol =
      typeof candidate.symbol === 'string' ? candidate.symbol.trim().toUpperCase() : '';
    const date = typeof candidate.date === 'string' ? candidate.date.trim() : '';
    if (symbol.length === 0 || !isIsoDate(date)) continue;

    const quarter = toNullableFiniteNumber(candidate.quarter);
    const year = toNullableFiniteNumber(candidate.year);
    const generatedId = `${symbol}:${date}:${year ?? 'unknown'}:${quarter ?? 'unknown'}`;
    const event: StockEarningsEvent = {
      id:
        typeof candidate.id === 'string' && candidate.id.trim().length > 0
          ? candidate.id.trim()
          : generatedId,
      symbol,
      date,
      hour: parseEarningsHour(candidate.hour),
      epsActual: toNullableFiniteNumber(candidate.epsActual),
      epsEstimate: toNullableFiniteNumber(candidate.epsEstimate),
      revenueActual: toNullableFiniteNumber(candidate.revenueActual),
      revenueEstimate: toNullableFiniteNumber(candidate.revenueEstimate),
      quarter,
      year,
    };
    const key = `${event.symbol}\u0000${event.date}\u0000${event.year ?? ''}\u0000${event.quarter ?? ''}`;
    events.set(key, event);
  }

  return Array.from(events.values()).sort(
    (left, right) =>
      getEarningsEventTimestamp(left) - getEarningsEventTimestamp(right) ||
      left.symbol.localeCompare(right.symbol),
  );
};

export const hasOnlyValidStockEarningsCandidates = (candidates: readonly unknown[]): boolean =>
  candidates.every((candidate) => parseStockEarningsPayload([candidate]).length === 1);

export const getEarningsQueryDateRange = (
  candles: readonly EarningsCandleLike[],
  viewRange: EarningsViewRangeLike,
  now = Date.now(),
): EarningsQueryDateRange => {
  const fallbackYear = new Date(Number.isFinite(now) ? now : Date.now()).getUTCFullYear();
  if (candles.length === 0) {
    return { from: `${fallbackYear}-01-01`, to: `${fallbackYear}-12-31` };
  }

  const lastIndex = candles.length - 1;
  const rawStart = Number.isFinite(viewRange.startIndex) ? Math.floor(viewRange.startIndex) : 0;
  const rawEnd = Number.isFinite(viewRange.endIndex)
    ? Math.ceil(viewRange.endIndex as number) - 1
    : rawStart + Math.max(1, Math.ceil(viewRange.candlesPerView)) - 1;
  const lowerIndex = Math.max(0, Math.min(lastIndex, Math.min(rawStart, rawEnd)));
  const upperIndex = Math.max(0, Math.min(lastIndex, Math.max(rawStart, rawEnd)));
  const lowerTime = candles[lowerIndex]?.time;
  const upperTime = candles[upperIndex]?.time;
  const lowerYear = Number.isFinite(lowerTime)
    ? new Date(lowerTime as number).getUTCFullYear()
    : fallbackYear;
  const upperYear = Number.isFinite(upperTime)
    ? new Date(upperTime as number).getUTCFullYear()
    : fallbackYear;
  const requestedFromYear = Math.min(lowerYear, upperYear) - 1;
  const toYear = Math.max(lowerYear, upperYear) + 1;
  const fromYear = Math.max(requestedFromYear, toYear - MAX_EARNINGS_QUERY_YEARS + 1);

  return { from: `${fromYear}-01-01`, to: `${toYear}-12-31` };
};
