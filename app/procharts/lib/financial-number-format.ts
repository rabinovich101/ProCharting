/**
 * TradingView's figure conventions, shared by the widget bar (watchlist rows, asset details,
 * data window) and the Financials view: compact magnitudes with a narrow no-break space
 * ("88.33 M"), U+2212 for minus, and an em dash for a missing value.
 *
 * The two surfaces differ only in how a figure under 1,000 prints. The widget bar trims it
 * ("12.5", "0"); a statement cell keeps two decimals ("0.00", "990.00 K", "0.69"), because a
 * column of reported figures reads as one precision. Head counts (employees, shareholders) drop
 * trailing zeros ("166 K"). Pure functions, no locale beyond en-US.
 */

/** U+202F, the gap between a figure and its magnitude suffix. */
export const NARROW_NO_BREAK_SPACE = ' ';

/** U+2212. A hyphen-minus is narrower than a digit and misaligns a tabular column. */
export const MINUS_SIGN = '−';

/** What a cell prints when it has no value. Zero is a reported figure and prints as one. */
export const NO_VALUE = '—';

const COMPACT_SCALES: ReadonlyArray<readonly [number, string]> = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

const isFiniteNumber = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * A non-negative figure rounded to `fractionDigits`, half up on the shortest decimal that prints
 * it: 1.125 → 1.13, 2.675 → 2.68 (the double sits below the tie, the decimal does not), 0.2465 →
 * 0.247. V8's Intl rounds this way. Hermes's Intl (the native app) rounds a tie to even and
 * ignores `roundingMode`, so figures round here and Intl only groups the thousands.
 */
const roundHalfUp = (magnitude: number, fractionDigits: number): number => {
  const [mantissa = '', exponent = '0'] = String(magnitude).split('e');
  const [whole = '', fraction = ''] = mantissa.split('.');
  const digits = `${whole}${fraction}`;
  const keptDigitCount = whole.length + Number(exponent) + fractionDigits;
  if (keptDigitCount >= digits.length) return magnitude;
  if (keptDigitCount < 0) return 0;
  const carry = digits.charAt(keptDigitCount) >= '5' ? 1 : 0;
  return Number(`${Number(digits.slice(0, keptDigitCount)) + carry}e-${fractionDigits}`);
};

/**
 * A non-negative figure at exactly `fractionDigits`, rounded half up (`roundHalfUp`) with the
 * thousands grouped: 1234.5 → "1,234.50". The chart axes use it too.
 */
export const formatFixed = (magnitude: number, fractionDigits: number): string =>
  roundHalfUp(magnitude, fractionDigits).toLocaleString('en-US', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });

export interface CompactFigureOptions {
  /**
   * Print a figure under 1,000 with exactly two decimals ("0.00", "12.50") instead of trimming
   * it to at most two ("0", "12.5"). Statement tables set it; the widget bar does not.
   */
  fixedSmallFigures?: boolean;
}

/**
 * A compact figure: "189.90 M", "−375.00 K", "1.25 T". Missing or non-finite values print
 * {@link NO_VALUE}.
 */
export const formatCompactFigure = (
  value: number | null | undefined,
  options: CompactFigureOptions = {},
): string => {
  if (!isFiniteNumber(value)) return NO_VALUE;
  const magnitude = Math.abs(value);
  const sign = value < 0 ? MINUS_SIGN : '';
  for (const [index, [threshold, suffix]] of COMPACT_SCALES.entries()) {
    if (magnitude < threshold) continue;
    const scaled = (magnitude / threshold).toFixed(2);
    // 999,999 rounds to "1000.00 K": it prints on the next scale up, as "1.00 M".
    const larger = COMPACT_SCALES[index - 1];
    if (scaled === '1000.00' && larger) {
      return `${sign}${(magnitude / larger[0]).toFixed(2)}${NARROW_NO_BREAK_SPACE}${larger[1]}`;
    }
    return `${sign}${scaled}${NARROW_NO_BREAK_SPACE}${suffix}`;
  }
  if (!options.fixedSmallFigures) {
    return `${sign}${roundHalfUp(magnitude, 2).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  }
  const small = formatFixed(magnitude, 2);
  // 999.996 rounds to "1,000.00": the statement prints it as "1.00 K", like any other thousand.
  if (small === '1,000.00') return `${sign}1.00${NARROW_NO_BREAK_SPACE}K`;
  // A statement figure that rounds to zero carries no sign: "−0.00" claims a direction the
  // printed digits cannot show.
  return small === '0.00' ? small : `${sign}${small}`;
};

/**
 * A head count as TradingView prints employees and shareholders: a compact figure with its
 * trailing zeros dropped ("166 K", "108.9 K", "22.43 K", "1 M", "58"). TradingView's fund AUM and
 * Fund Flows charts print their figures the same way ("166.5 B", "802 B"). Other money and share
 * counts keep both decimals ("166.00 K").
 */
export const formatCompactCount = (value: number | null | undefined): string => {
  const figure = formatCompactFigure(value);
  const [digits, suffix] = figure.split(NARROW_NO_BREAK_SPACE);
  // Only a scaled figure has a suffix, and its digits always end in two decimals ("100.00").
  return digits === undefined || suffix === undefined
    ? figure
    : `${digits.replace(/\.?0+$/, '')}${NARROW_NO_BREAK_SPACE}${suffix}`;
};

/** A per-share figure: two decimals with thousands separators ("0.69", "−4.50", "1,250.36"). */
export const formatPerShareFigure = (value: number | null | undefined): string => {
  if (!isFiniteNumber(value)) return NO_VALUE;
  const digits = formatFixed(Math.abs(value), 2);
  return value < 0 && digits !== '0.00' ? `${MINUS_SIGN}${digits}` : digits;
};

/**
 * A signed change in percent, two decimals with thousands separators: "+45.58%", "−2,977.77%".
 * A change that rounds to 0.00% prints unsigned, as TradingView prints it.
 */
export const formatSignedPercent = (value: number | null | undefined): string => {
  if (!isFiniteNumber(value)) return NO_VALUE;
  const digits = formatFixed(Math.abs(value), 2);
  if (digits === '0.00') return '0.00%';
  return `${value < 0 ? MINUS_SIGN : '+'}${digits}%`;
};

/** A ratio with TradingView's "x": two decimals with thousands separators ("16.77x", "−1.25x"). */
export const formatMultiple = (value: number | null | undefined): string => {
  if (!isFiniteNumber(value)) return NO_VALUE;
  const digits = formatFixed(Math.abs(value), 2);
  return `${value < 0 && digits !== '0.00' ? MINUS_SIGN : ''}${digits}x`;
};

const PAYOUT_AMOUNT_FORMAT = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
});

/**
 * A payout amount per share in the Dividends payout history, three decimals ("0.270", "0.980").
 * Float noise goes first (`Number(value.toFixed(6))`): 0.270000011 prints "0.270", and 0.2465
 * rounds half up to "0.247".
 */
export const formatPayoutAmount = (value: number): string => {
  if (!isFiniteNumber(value)) return NO_VALUE;
  const digits = PAYOUT_AMOUNT_FORMAT.format(roundHalfUp(Math.abs(Number(value.toFixed(6))), 3));
  return value < 0 && digits !== '0.000' ? `${MINUS_SIGN}${digits}` : digits;
};

const FISCAL_SUBPERIOD_LABEL = /^(\d{4})-(Q[1-4]|H[12])$/;

/**
 * TradingView's fiscal label as a period name: "2026-Q3" → "Q3 2026", "2026-H1" → "H1 2026".
 * A fiscal year ("2025") and any other label print as they are.
 */
export const formatFiscalPeriodName = (label: string): string => {
  const match = label.match(FISCAL_SUBPERIOD_LABEL);
  return match ? `${match[2]} ${match[1]}` : label;
};

export interface PercentFigureOptions {
  /** Default 2 ("94.85%"); the Performance axis prints none ("−8%"). */
  decimals?: number;
}

/**
 * A share or a margin in percent, unsigned when positive: "94.85%", "−8.39%". A value that rounds
 * to zero prints without a sign ("0.00%").
 */
export const formatPercentFigure = (
  value: number | null | undefined,
  options: PercentFigureOptions = {},
): string => {
  if (!isFiniteNumber(value)) return NO_VALUE;
  const digits = formatFixed(Math.abs(value), options.decimals ?? 2);
  const isZero = Number(digits.replaceAll(',', '')) === 0;
  return `${value < 0 && !isZero ? MINUS_SIGN : ''}${digits}%`;
};

const MONTH_ABBREVIATIONS = [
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
];

const formatDateParts = (year: number, monthIndex: number, day: number): string => {
  const month = MONTH_ABBREVIATIONS[monthIndex];
  return month && Number.isInteger(year) && Number.isInteger(day) && day >= 1 && day <= 31
    ? `${month} ${day}, ${year}`
    : NO_VALUE;
};

/** "Oct 9, 2026" from `2026-10-09`, read from the string so no time zone can move the day. */
export const formatCalendarDate = (isoDate: string): string => {
  const [year = NaN, month = NaN, day = NaN] = isoDate.split('-').map(Number);
  return formatDateParts(year, month - 1, day);
};

/** The UTC calendar date of an epoch-milliseconds instant: "Aug 13, 2026". */
export const formatEpochDate = (epochMs: number): string => {
  if (!Number.isFinite(epochMs)) return NO_VALUE;
  const date = new Date(epochMs);
  return formatDateParts(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
};
