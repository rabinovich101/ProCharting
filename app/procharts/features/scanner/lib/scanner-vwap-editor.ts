import {
  VWAP_ANCHOR_LABELS,
  type VwapBandsMode,
} from '../../../../../packages/scanner-core/src/vwap.ts';
import {
  SCANNER_VWAP_ANCHORS,
  type ScannerVwapAnchor,
} from '../../../../../packages/scanner-core/src/vwap-snapshot.ts';

import {
  SCANNER_VWAP_DEFAULT_OPTIONS,
  isScannerVwapBandLine,
  type ScannerFieldFilter,
  type ScannerVwapOptions,
} from '../../../lib/scanner.ts';

/** The three plots a VWAP filter can screen, named as the chart dialog's Style tab names them. */
export const VWAP_PLOT_LABELS: Record<string, string> = {
  vwap: 'VWAP',
  upper: 'Upper Band',
  lower: 'Lower Band',
};

/** TradingView's Bands Calculation Mode labels. */
export const VWAP_BANDS_MODE_LABELS: Record<VwapBandsMode, string> = {
  stdev: 'Standard Deviation',
  percent: 'Percentage',
};

/** The calendar anchors, in the chart dialog's order; Earnings is listed separately. */
export const VWAP_CALENDAR_ANCHORS = SCANNER_VWAP_ANCHORS.filter((anchor) => anchor !== 'earnings');

export { VWAP_ANCHOR_LABELS };

/** What "from the first bar of ..." refers to in the plot explanation. */
const VWAP_ANCHOR_PERIODS: Record<ScannerVwapAnchor, string> = {
  session: 'each session',
  week: 'each week',
  month: 'each month',
  quarter: 'each quarter',
  year: 'each year',
  decade: 'each decade',
  century: 'each century',
  earnings: 'each earnings report',
};

export const VWAP_BANDS_NOTE =
  'Bands Calculation Mode and Bands Multiplier apply to the Upper Band and Lower Band plots.';
export const VWAP_ANCHOR_NOTE =
  'Dividends and Splits need dividend and split history, which the scanner does not keep. Earnings is for stocks only.';
export const VWAP_MULTIPLIER_ERROR = 'Bands Multiplier: enter 0 or more.';

/**
 * One-tap conditions, worded from the price's side. Each stores the comparison every average's
 * chip stores, the VWAP plot against price, so "Price above VWAP" is the VWAP below price, and
 * "Price crosses up VWAP" is the VWAP crossing down through it: `ta.crossover(close, vwap)`.
 * Structurally a `FilterPreset` from scanner-config.ts.
 */
export const VWAP_PRESETS = [
  {
    id: 'price-above-vwap',
    title: 'Price above VWAP',
    description: 'Bullish bias',
    filter: { line: 'vwap', operator: 'lt', value: '', target: 'price' },
  },
  {
    id: 'price-below-vwap',
    title: 'Price below VWAP',
    description: 'Bearish bias',
    filter: { line: 'vwap', operator: 'gt', value: '', target: 'price' },
  },
  {
    id: 'price-crosses-up-vwap',
    title: 'Price crosses up VWAP',
    description: 'Bullish crossover',
    filter: { line: 'vwap', operator: 'crossesDown', value: '', target: 'price' },
  },
  {
    id: 'price-crosses-down-vwap',
    title: 'Price crosses down VWAP',
    description: 'Bearish crossover',
    filter: { line: 'vwap', operator: 'crossesUp', value: '', target: 'price' },
  },
  {
    id: 'price-above-upper-band',
    title: 'Price above Upper Band',
    description: 'Stretched above the band',
    filter: { line: 'upper', operator: 'lt', value: '', target: 'price' },
  },
  {
    id: 'price-below-lower-band',
    title: 'Price below Lower Band',
    description: 'Stretched below the band',
    filter: { line: 'lower', operator: 'gt', value: '', target: 'price' },
  },
  {
    id: 'price-crosses-up-upper-band',
    title: 'Price crosses up Upper Band',
    description: 'Upside breakout',
    filter: { line: 'upper', operator: 'crossesDown', value: '', target: 'price' },
  },
  {
    id: 'price-crosses-down-lower-band',
    title: 'Price crosses down Lower Band',
    description: 'Downside breakdown',
    filter: { line: 'lower', operator: 'crossesUp', value: '', target: 'price' },
  },
] as const satisfies ReadonlyArray<{
  id: string;
  title: string;
  description: string;
  filter: Pick<ScannerFieldFilter, 'line' | 'operator' | 'value' | 'target'>;
}>;

/**
 * A saved chip from before VWAP had plots carries no `line`; it screens the average, so it matches
 * the presets that name the average and reopens on the one it came from.
 */
export const vwapPresetMatchingFilter = (filter: ScannerFieldFilter): ScannerFieldFilter => ({
  ...filter,
  line: filter.line ?? 'vwap',
});

/** The settings panel's text. The multiplier stays text so a half-typed number is not rewritten. */
export interface VwapOptionDraft {
  anchor: ScannerVwapAnchor;
  bandsMode: VwapBandsMode;
  bandMultiplier: string;
}

export const vwapOptionDraft = (options: Partial<ScannerVwapOptions> = {}): VwapOptionDraft => ({
  anchor: options.anchor ?? SCANNER_VWAP_DEFAULT_OPTIONS.anchor,
  bandsMode: options.bandsMode ?? SCANNER_VWAP_DEFAULT_OPTIONS.bandsMode,
  bandMultiplier: String(options.bandMultiplier ?? SCANNER_VWAP_DEFAULT_OPTIONS.bandMultiplier),
});

/**
 * Any plain number from 0 up. TradingView's 0.5 is its stepper's increment, not a grid: 0.3 is a
 * band it draws. Exponents and signs other than a leading minus are not a number a person types.
 */
export const parseVwapBandMultiplier = (text: string): number | null => {
  const trimmed = text.trim();
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

/**
 * The correction for the draft, or null when it can be applied. The multiplier only has to be
 * valid for a band: while Plot is VWAP it is disabled and nothing reads it.
 */
export const vwapDraftError = (draft: VwapOptionDraft, line: string | undefined): string | null =>
  isScannerVwapBandLine(line) && parseVwapBandMultiplier(draft.bandMultiplier) === null
    ? VWAP_MULTIPLIER_ERROR
    : null;

/**
 * What a filter stores for the draft: undefined for TradingView's defaults, so a filter on those
 * keeps the bare shape every saved Session chip already has. An unreadable multiplier on the VWAP
 * plot is dropped rather than stored, since that plot never reads it.
 */
export const vwapOptionsFromDraft = (
  draft: VwapOptionDraft,
  line: string | undefined,
): Partial<ScannerVwapOptions> | undefined => {
  const multiplier = parseVwapBandMultiplier(draft.bandMultiplier);
  if (multiplier === null) {
    if (isScannerVwapBandLine(line)) return undefined;
    return draft.anchor === SCANNER_VWAP_DEFAULT_OPTIONS.anchor
      ? undefined
      : { anchor: draft.anchor };
  }
  const options: ScannerVwapOptions = {
    anchor: draft.anchor,
    bandsMode: draft.bandsMode,
    bandMultiplier: multiplier,
  };
  return isDefaultVwapOptions(options) ? undefined : options;
};

export const isDefaultVwapOptions = (options: Partial<ScannerVwapOptions> | undefined): boolean =>
  (options?.anchor ?? SCANNER_VWAP_DEFAULT_OPTIONS.anchor) ===
    SCANNER_VWAP_DEFAULT_OPTIONS.anchor &&
  (options?.bandsMode ?? SCANNER_VWAP_DEFAULT_OPTIONS.bandsMode) ===
    SCANNER_VWAP_DEFAULT_OPTIONS.bandsMode &&
  (options?.bandMultiplier ?? SCANNER_VWAP_DEFAULT_OPTIONS.bandMultiplier) ===
    SCANNER_VWAP_DEFAULT_OPTIONS.bandMultiplier;

/** "Custom" means "not what Reset defaults would restore", which is the chart's own VWAP. */
export const isCustomVwapDraft = (draft: VwapOptionDraft, seed: VwapOptionDraft): boolean =>
  draft.anchor !== seed.anchor ||
  draft.bandsMode !== seed.bandsMode ||
  parseVwapBandMultiplier(draft.bandMultiplier) !== parseVwapBandMultiplier(seed.bandMultiplier);

const formatBandWidth = (bandsMode: VwapBandsMode, multiplier: string): string =>
  bandsMode === 'percent'
    ? `${multiplier}%`
    : `${multiplier} standard deviation${Number(multiplier) === 1 ? '' : 's'}`;

/** The panel title's second line over the one-tap list: which settings a tap applies. */
export const vwapSettingsSubtitle = (draft: VwapOptionDraft): string =>
  `${VWAP_ANCHOR_LABELS[draft.anchor]} anchor · bands at ${formatBandWidth(draft.bandsMode, draft.bandMultiplier)}`;

/** The chosen plot, in words, under the condition. */
export const describeVwapPlot = (line: string | undefined, draft: VwapOptionDraft): string => {
  const period = VWAP_ANCHOR_PERIODS[draft.anchor];
  if (!isScannerVwapBandLine(line)) {
    return `VWAP of (H + L + C)/3, weighted by volume from the first bar of ${period}.`;
  }
  const width =
    draft.bandsMode === 'percent'
      ? `${draft.bandMultiplier}% of VWAP`
      : formatBandWidth(draft.bandsMode, draft.bandMultiplier);
  return `${VWAP_PLOT_LABELS[line]} is VWAP ${line === 'upper' ? 'plus' : 'minus'} ${width}, anchored at the first bar of ${period}.`;
};

/**
 * The chip's VWAP half, before timeframe and condition: `VWAP Year upper ×2`, `VWAP Month lower
 * −1.5%`. The anchor always shows, because a bare VWAP used to mean Session.
 */
export const vwapFilterSubject = (filter: ScannerFieldFilter): string => {
  const options = { ...SCANNER_VWAP_DEFAULT_OPTIONS, ...filter.vwapOptions };
  const anchor = VWAP_ANCHOR_LABELS[options.anchor];
  if (!isScannerVwapBandLine(filter.line)) return `VWAP ${anchor}`;
  const width =
    options.bandsMode === 'percent'
      ? `${filter.line === 'upper' ? '+' : '−'}${options.bandMultiplier}%`
      : `×${options.bandMultiplier}`;
  return `VWAP ${anchor} ${filter.line} ${width}`;
};
