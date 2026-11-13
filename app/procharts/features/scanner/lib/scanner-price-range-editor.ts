import {
  SCANNER_EXTREME_PERIOD_LIMITS,
  isScannerFieldFilterActive,
  parseScannerExtremePeriod,
  scannerExtremePeriodOf,
  type ScannerExtremePeriodUnit,
  type ScannerFieldFilter,
  type ScannerFilterOperator,
} from '../../../lib/scanner.ts';
import { EXTREME_CONDITIONS, EXTREME_UNITS, extremePeriodText } from './scanner-extreme-editor.ts';

/** A new Price range chip opens on one month, the span a consolidation is usually read over. */
export const PRICE_RANGE_DEFAULT_PERIOD = '1M';

/** A new Price range chip asks "at most": a consolidation is a band no wider than a limit. */
export const PRICE_RANGE_DEFAULT_OPERATOR: ScannerFilterOperator = 'lte';

export type ScannerPriceRangeDraft = {
  periodCount: string;
  periodUnit: ScannerExtremePeriodUnit | 'All';
  operator: ScannerFilterOperator;
  value: string;
  valueTo: string;
};

const draftPeriod = (draft: ScannerPriceRangeDraft): string =>
  draft.periodUnit === 'All' ? 'All' : `${draft.periodCount.trim()}${draft.periodUnit}`;

/** Opens a chip on the window it is evaluated on, which is 52 weeks when it names none. */
export const priceRangeDraftFromFilter = (filter: ScannerFieldFilter): ScannerPriceRangeDraft => {
  const period = scannerExtremePeriodOf(filter);
  const parsed = parseScannerExtremePeriod(period);
  return {
    periodCount: String(parsed?.count ?? 52),
    periodUnit: period === 'All' ? 'All' : (parsed?.unit ?? 'W'),
    operator: filter.operator,
    value: filter.value,
    valueTo: filter.valueTo ?? '',
  };
};

export const priceRangeFilterFromDraft = (
  draft: ScannerPriceRangeDraft,
): ScannerFieldFilter | null => {
  const filter: ScannerFieldFilter = {
    field: 'priceRangePercent',
    operator: draft.operator,
    value: draft.value.trim(),
    ...(draft.operator === 'between' ? { valueTo: draft.valueTo.trim() } : {}),
    length: draftPeriod(draft),
  };
  return isScannerFieldFilterActive(filter) ? filter : null;
};

export const isPriceRangeDraftPeriodInvalid = (draft: ScannerPriceRangeDraft): boolean =>
  draft.periodUnit !== 'All' && parseScannerExtremePeriod(draftPeriod(draft)) === null;

export const priceRangeDraftError = (draft: ScannerPriceRangeDraft): string => {
  if (draft.periodUnit !== 'All' && isPriceRangeDraftPeriodInvalid(draft)) {
    const unit = EXTREME_UNITS.find((option) => option.value === draft.periodUnit);
    return `Enter a whole period from 1 to ${SCANNER_EXTREME_PERIOD_LIMITS[draft.periodUnit]} ${unit?.label.toLowerCase()}.`;
  }
  if (priceRangeFilterFromDraft(draft)) return '';
  return draft.operator === 'between'
    ? 'Enter nonnegative percentages, with the lower bound first.'
    : 'Enter a nonnegative percentage.';
};

/** `Price range · 30 days · ≤10%`, `Price range · 3 months · 5–15%`. */
export const priceRangeFilterSummary = (filter: ScannerFieldFilter): string => {
  const period = extremePeriodText(scannerExtremePeriodOf(filter));
  const condition = EXTREME_CONDITIONS.find((option) => option.value === filter.operator);
  const percentage =
    filter.operator === 'between'
      ? `${filter.value}–${filter.valueTo ?? ''}`
      : `${condition?.symbol ?? ''}${filter.value}`;
  return `Price range · ${period} · ${percentage}%`;
};
