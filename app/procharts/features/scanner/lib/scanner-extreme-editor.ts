import {
  SCANNER_DEFAULT_EXTREME_PERIOD,
  SCANNER_EXTREME_PERIOD_LIMITS,
  isScannerFieldFilterActive,
  parseScannerExtremePeriod,
  parseScannerNumber,
  type ScannerExtremeDistanceField,
  type ScannerExtremePeriodUnit,
  type ScannerFieldFilter,
  type ScannerFilterOperator,
} from '../../../lib/scanner.ts';

export const EXTREME_CONDITIONS = [
  { value: 'lt', label: 'Less than', symbol: '<' },
  { value: 'lte', label: 'At most', symbol: '≤' },
  { value: 'eq', label: 'Equal to', symbol: '=' },
  { value: 'gte', label: 'At least', symbol: '≥' },
  { value: 'gt', label: 'Greater than', symbol: '>' },
  { value: 'between', label: 'Between', symbol: '' },
] as const;

export const EXTREME_UNITS = [
  { value: 'D', label: 'Days', singular: 'day' },
  { value: 'W', label: 'Weeks', singular: 'week' },
  { value: 'M', label: 'Months', singular: 'month' },
  { value: 'Y', label: 'Years', singular: 'year' },
] as const;

export type ScannerExtremeDraft = {
  field: ScannerExtremeDistanceField;
  periodCount: string;
  periodUnit: ScannerExtremePeriodUnit | 'All';
  operator: ScannerFilterOperator;
  value: string;
  valueTo: string;
};

export const extremeSide = (field: ScannerExtremeDistanceField): 'high' | 'low' =>
  ['percentOffHigh', 'percentAboveHigh', 'percentOfHigh'].includes(field) ? 'high' : 'low';

export const isAcrossExtreme = (field: ScannerExtremeDistanceField) =>
  field === 'percentOfHigh' || field === 'percentOfLow';

export const isBelowExtreme = (field: ScannerExtremeDistanceField) =>
  field === 'percentOffHigh' || field === 'percentBelowLow';

/** The current candle is part of the level, so price cannot extend beyond that side. */
export const isUnavailableExtremeDirection = (field: ScannerExtremeDistanceField): boolean =>
  field === 'percentAboveHigh' || field === 'percentBelowLow';

export const extremePeriodText = (period: string | undefined): string => {
  if (period === 'All') return 'All Time';
  const parsed = parseScannerExtremePeriod(period ?? SCANNER_DEFAULT_EXTREME_PERIOD);
  if (!parsed) return '52 weeks';
  const unit = EXTREME_UNITS.find((option) => option.value === parsed.unit);
  return `${parsed.count} ${unit?.singular ?? 'week'}${parsed.count === 1 ? '' : 's'}`;
};

const percentageText = (value: number) => String(Number(value.toFixed(10)));
const reverseCondition = (operator: ScannerFilterOperator): ScannerFilterOperator => {
  if (operator === 'lt') return 'gt';
  if (operator === 'lte') return 'gte';
  if (operator === 'gt') return 'lt';
  if (operator === 'gte') return 'lte';
  return operator;
};

/** A zero offset has the same boundary from either side when its comparison is reversed. */
const preserveZeroExtremeDraft = (draft: ScannerExtremeDraft): ScannerExtremeDraft => {
  if (
    !isUnavailableExtremeDirection(draft.field) ||
    parseScannerNumber(draft.value) !== 0 ||
    (draft.operator === 'between' && parseScannerNumber(draft.valueTo) !== 0)
  ) {
    return draft;
  }
  return {
    ...draft,
    field: draft.field === 'percentAboveHigh' ? 'percentOffHigh' : 'percentAboveLow',
    operator: reverseCondition(draft.operator),
  };
};

/** Translate saved price ratios into offset controls without changing their comparisons. */
export const extremeDraftFromFilter = (filter: ScannerFieldFilter): ScannerExtremeDraft => {
  const period = filter.length ?? SCANNER_DEFAULT_EXTREME_PERIOD;
  const parsed = parseScannerExtremePeriod(period);
  const draft: ScannerExtremeDraft = {
    field: filter.field as ScannerExtremeDistanceField,
    periodCount: String(parsed?.count ?? 52),
    periodUnit: period === 'All' ? 'All' : (parsed?.unit ?? 'W'),
    operator: filter.operator,
    value: filter.value,
    valueTo: filter.valueTo ?? '',
  };
  if (!isAcrossExtreme(draft.field)) return preserveZeroExtremeDraft(draft);
  const from = parseScannerNumber(filter.value);
  const to = parseScannerNumber(filter.valueTo ?? '');
  if (from === null) return draft;
  const side = extremeSide(draft.field);
  const above = side === 'high' ? 'percentAboveHigh' : 'percentAboveLow';
  const below = side === 'high' ? 'percentOffHigh' : 'percentBelowLow';
  if (filter.operator === 'between' && to !== null && from < 100 && to > 100) {
    return { ...draft, value: percentageText(100 - from), valueTo: percentageText(to - 100) };
  }
  if (from >= 100) {
    return preserveZeroExtremeDraft({
      ...draft,
      field: above,
      value: percentageText(from - 100),
      valueTo: to === null ? '' : percentageText(to - 100),
    });
  }
  return {
    ...draft,
    field: below,
    operator: reverseCondition(draft.operator),
    value: percentageText(100 - (filter.operator === 'between' && to !== null ? to : from)),
    valueTo: to === null ? '' : percentageText(100 - from),
  };
};

export const extremeFilterFromDraft = (draft: ScannerExtremeDraft): ScannerFieldFilter | null => {
  if (isUnavailableExtremeDirection(draft.field)) return null;
  const value = parseScannerNumber(draft.value);
  const valueTo = parseScannerNumber(draft.valueTo);
  if (value === null || value < 0 || (isBelowExtreme(draft.field) && value > 100)) return null;
  if (draft.operator === 'between') {
    if (valueTo === null || valueTo < 0) return null;
    if (isAcrossExtreme(draft.field) ? value > 100 : value > valueTo) return null;
    if (isBelowExtreme(draft.field) && valueTo > 100) return null;
  } else if (isAcrossExtreme(draft.field)) return null;
  const length = draft.periodUnit === 'All' ? 'All' : `${draft.periodCount}${draft.periodUnit}`;
  const filter: ScannerFieldFilter = {
    field: draft.field,
    operator: draft.operator,
    value: isAcrossExtreme(draft.field) ? percentageText(100 - value) : draft.value.trim(),
    ...(draft.operator === 'between' && valueTo !== null
      ? {
          valueTo: isAcrossExtreme(draft.field)
            ? percentageText(100 + valueTo)
            : draft.valueTo.trim(),
        }
      : {}),
    length,
  };
  return isScannerFieldFilterActive(filter) ? filter : null;
};

export const extremeDraftError = (draft: ScannerExtremeDraft): string => {
  if (isUnavailableExtremeDirection(draft.field)) {
    return draft.field === 'percentAboveHigh'
      ? 'Above high is unavailable: the high includes the current daily candle. Choose Below high, or a New high period preset to find stocks reaching that high.'
      : 'Below low is unavailable: the low includes the current daily candle. Choose Above low, or a New low period preset to find stocks reaching that low.';
  }
  if (
    draft.periodUnit !== 'All' &&
    !parseScannerExtremePeriod(`${draft.periodCount}${draft.periodUnit}`)
  ) {
    return `Enter a whole period from 1 to ${SCANNER_EXTREME_PERIOD_LIMITS[draft.periodUnit]} ${EXTREME_UNITS.find((unit) => unit.value === draft.periodUnit)?.label.toLowerCase()}.`;
  }
  if (extremeFilterFromDraft(draft)) return '';
  return isAcrossExtreme(draft.field)
    ? 'Enter 0–100% below and a nonnegative percentage above.'
    : isBelowExtreme(draft.field)
      ? 'Enter percentages from 0 to 100, with the lower bound first.'
      : 'Enter nonnegative percentages, with the lower bound first.';
};

export const extremeFilterSummary = (filter: ScannerFieldFilter): string => {
  const draft = extremeDraftFromFilter(filter);
  const name = extremeSide(draft.field) === 'high' ? 'New high' : 'New low';
  const period = extremePeriodText(filter.length);
  if (isAcrossExtreme(draft.field)) {
    return `${name} · ${period} · ${draft.value}% below–${draft.valueTo}% above`;
  }
  const condition = EXTREME_CONDITIONS.find((option) => option.value === draft.operator);
  const percentage =
    draft.operator === 'between'
      ? `${draft.value}–${draft.valueTo}`
      : `${condition?.symbol ?? ''}${draft.value}`;
  return `${name} · ${period} · ${percentage}% ${isBelowExtreme(draft.field) ? 'below' : 'above'}`;
};
