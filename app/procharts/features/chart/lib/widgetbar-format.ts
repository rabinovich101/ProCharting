/**
 * Number, price and date formatting for the right-hand widget bar — the watchlist rows,
 * the asset-details table, its Performance / Returns tiles and the data window.
 *
 * These are TradingView's cell conventions, not the chart's: prices carry the *symbol's*
 * precision rather than a magnitude guess, changes borrow the precision of the price they
 * sit next to, percents are always two decimals, and volumes go compact with a narrow
 * no-break space ("88.33 M"). Pure functions over their arguments, no component state.
 * `WB_NARROW_SPACE`, `WB_MINUS` and `wbPriceDecimals` have no callers outside this module
 * and stay private.
 */
import { getPriceDecimals } from '@/features/chart/lib/price-format';
import { DEFAULT_CHART_TIMEZONE, getZonedParts } from '@/features/chart/lib/timezones';
import type { AssetDetailFieldDefinition, AssetDetails } from '@/lib/assetDetails';

const WB_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const WB_NARROW_SPACE = ' ';
const WB_MINUS = '−';

/**
 * What a cell prints when it has no value. Exported because the widget bar has to
 * tell "no value" apart from "not fetched yet" — these functions only ever see a
 * non-finite number and cannot make that distinction themselves, so the caller
 * compares against this and swaps in a skeleton when a fetch is still in flight
 * (design/DESIGN.md § States).
 */
export const WB_NO_VALUE = '—';

// `symbol` is what lets a row show the instrument's real precision (XRP 1.0802,
// LINK 8.276) instead of a magnitude guess that flattened them to two decimals and
// made live prices look static. See getPriceDecimals().
export const formatWbPrice = (value: number, symbol?: string) => {
  if (!Number.isFinite(value)) return WB_NO_VALUE;
  const decimals = getPriceDecimals(symbol, value);
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
};

const wbPriceDecimals = (value: number, symbol?: string) => getPriceDecimals(symbol, value);

// Change cells use the precision of the symbol's last price (TV keeps them aligned).
export const formatWbChange = (change: number, referencePrice: number, plus = false, symbol?: string) => {
  if (!Number.isFinite(change)) return WB_NO_VALUE;
  const decimals = wbPriceDecimals(referencePrice, symbol);
  const text = Math.abs(change).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return change < 0 ? `${WB_MINUS}${text}` : `${plus ? '+' : ''}${text}`;
};

// Percent cells are always two decimals on TV.
export const formatWbPercent = (value: number, plus = false) => {
  if (!Number.isFinite(value)) return WB_NO_VALUE;
  const text = `${Math.abs(value).toFixed(2)}%`;
  return value < 0 ? `${WB_MINUS}${text}` : `${plus ? '+' : ''}${text}`;
};

// Compact volume like TV's data window: "88.33 M" with a narrow no-break space.
export const formatWbCompact = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return WB_NO_VALUE;
  const abs = Math.abs(value);
  const sign = value < 0 ? WB_MINUS : '';
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}${WB_NARROW_SPACE}T`;
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}${WB_NARROW_SPACE}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}${WB_NARROW_SPACE}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(2)}${WB_NARROW_SPACE}K`;
  return `${sign}${abs.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
};

export const formatAssetDetailValue = (
  field: AssetDetailFieldDefinition,
  value: number | string | null | undefined,
  details: AssetDetails | null,
) => {
  if (value === null || value === undefined || value === '') return WB_NO_VALUE;
  if (field.format === 'text') return String(value);

  const numericValue = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numericValue)) return WB_NO_VALUE;

  if (field.format === 'compact') {
    const suffix = field.suffix === 'base' && details?.base ? ` ${details.base}` : '';
    return `${formatWbCompact(numericValue)}${suffix}`;
  }
  if (field.format === 'compactCurrency') {
    const suffix = details?.currency ? ` ${details.currency}` : '';
    return `${formatWbCompact(numericValue)}${suffix}`;
  }
  if (field.format === 'priceCurrency') {
    const unit = details?.priceCurrency ?? details?.currency;
    const suffix = unit ? ` ${unit}` : '';
    return `${formatWbPrice(numericValue)}${suffix}`;
  }
  if (field.format === 'percent') {
    const decimals = Math.abs(numericValue) > 0 && Math.abs(numericValue) < 0.01 ? 4 : 2;
    const sign = numericValue < 0 ? WB_MINUS : '';
    return `${sign}${Math.abs(numericValue).toFixed(decimals)}%`;
  }
  if (field.format === 'ratio') {
    return numericValue.toFixed(4);
  }
  if (field.format === 'dateTime') {
    const { month, day, hour, minute } = getZonedParts(numericValue, DEFAULT_CHART_TIMEZONE);
    return `${WB_MONTH_NAMES[month - 1]} ${day}, ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }

  return numericValue.toLocaleString('en-US', { maximumFractionDigits: 2 });
};

/** Tint family of a Performance / Returns tile (design/DESIGN.md § Symbol performance). */
export type WbPerformanceTone = 'up' | 'down';

/** Tint strength of a Performance / Returns tile. */
export type WbPerformanceLevel = 'low' | 'medium' | 'high';

export interface WbPerformanceTint {
  tone: WbPerformanceTone;
  level: WbPerformanceLevel;
}

/**
 * What a Performance / Returns tile prints. An empty tile prints the U+2212 dash, which the
 * caller hides from assistive tech and replaces with `srText`, so nothing is read as "minus".
 */
export type WbPerformanceText =
  | { empty: false; text: string }
  | { empty: true; text: string; srText: string };

const isWbPerformanceValue = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * A tile's value the way TradingView's details widget prints it: two decimals rounded, comma
 * thousands (`1,746.78%`), U+2212 for minus, no plus sign.
 *
 * A missing value and an exact zero both print the dash -- TradingView tests the value for
 * truthiness -- but a zero is read out as `0.00%`. The dash is U+2212, not the `WB_NO_VALUE` em
 * dash the stat rows use. A non-zero value that rounds to zero prints `0.00%` with no sign: the
 * TradingView formatter's behaviour there was not observed, and `−0.00%` would claim a direction the
 * printed digits cannot show.
 */
export const formatWbPerformance = (value: number | null | undefined): WbPerformanceText => {
  if (!isWbPerformanceValue(value)) return { empty: true, text: WB_MINUS, srText: 'no data' };
  if (value === 0) return { empty: true, text: WB_MINUS, srText: '0.00%' };
  const digits = Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const sign = value < 0 && digits !== '0.00' ? WB_MINUS : '';
  return { empty: false, text: `${sign}${digits}%` };
};

/**
 * A tile's fill, from the raw value rather than the printed one (9.996 prints `10.00%` on the
 * medium fill): 10 or more high, 5 or more medium, anything else low, in the value's direction.
 * Zero is up/low, as on TradingView; `null` means the none fill.
 */
export const getWbPerformanceTint = (
  value: number | null | undefined,
): WbPerformanceTint | null => {
  if (!isWbPerformanceValue(value)) return null;
  const magnitude = Math.abs(value);
  return {
    tone: value >= 0 ? 'up' : 'down',
    level: magnitude >= 10 ? 'high' : magnitude >= 5 ? 'medium' : 'low',
  };
};

/**
 * The data window's Date and Time rows. Both take the chart's display time zone so the
 * panel reads the same clock as the axis tick and the crosshair badge above it — before,
 * these two used the viewer's machine zone while the badges used UTC, so the same bar was
 * dated differently in two places on screen.
 */
export const formatWbDate = (timestamp: number, timeZone: string = DEFAULT_CHART_TIMEZONE) => {
  const { year, month, day } = getZonedParts(timestamp, timeZone);
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone }).format(
    new Date(timestamp),
  );
  return `${weekday} ${day} ${WB_MONTH_NAMES[month - 1]} '${String(year).slice(-2)}`;
};

export const formatWbTime = (timestamp: number, timeZone: string = DEFAULT_CHART_TIMEZONE) => {
  const { hour, minute } = getZonedParts(timestamp, timeZone);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};

export const WB_INTRADAY_TIMEFRAMES = new Set(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h']);
