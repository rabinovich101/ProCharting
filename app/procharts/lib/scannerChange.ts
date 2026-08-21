import {
  scannerChangeColumn,
  type ScannerChangeRequest,
  type ScannerFilterOperator,
} from './scanner.ts';

const matchesChange = (
  changePercent: number,
  operator: ScannerFilterOperator,
  value: number,
  valueTo?: number,
): boolean => {
  if (operator === 'gt') return changePercent > value;
  if (operator === 'gte') return changePercent >= value;
  if (operator === 'lt') return changePercent < value;
  if (operator === 'lte') return changePercent <= value;
  if (operator === 'eq') return changePercent === value;
  if (operator === 'between' || operator === 'outside') {
    if (valueTo === undefined) return false;
    const inside =
      changePercent >= Math.min(value, valueTo) && changePercent <= Math.max(value, valueTo);
    return operator === 'between' ? inside : !inside;
  }
  return false;
};

/** One previous close is needed to measure each bar in the requested window. */
export const requiredChangeBars = (requests: readonly ScannerChangeRequest[]): number =>
  requests.reduce((bars, request) => Math.max(bars, request.lookback + 1), 0);

/**
 * Tests a complete close-to-close window. Partial or malformed history fails closed so a row never
 * claims that one of the last N bars matched when fewer than N changes were actually checked.
 */
export const matchesScannerBarChange = (
  closes: readonly number[],
  request: ScannerChangeRequest,
): boolean => {
  if (closes.length < request.lookback + 1) return false;

  let matched = false;
  const firstCloseIndex = closes.length - request.lookback;
  for (let index = firstCloseIndex; index < closes.length; index += 1) {
    const previous = closes[index - 1]!;
    const current = closes[index]!;
    if (!Number.isFinite(previous) || previous === 0 || !Number.isFinite(current)) return false;
    const changePercent = ((current - previous) / Math.abs(previous)) * 100;
    if (matchesChange(changePercent, request.operator, request.value, request.valueTo)) {
      matched = true;
    }
  }
  return matched;
};

/** Stores the request-specific verdict under a synthetic scanner technical key. */
export const scannerChangeValues = (
  closes: readonly number[],
  request: ScannerChangeRequest,
): Record<string, number> => ({
  [scannerChangeColumn(request)]: matchesScannerBarChange(closes, request) ? 1 : 0,
});
