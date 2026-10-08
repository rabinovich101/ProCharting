import {
  SCANNER_LEGACY_BOUND_KEYS,
  normalizeScannerSort,
  scannerFieldFilterError,
  scannerLegacyBoundError,
  type ScannerFieldFilter,
  type ScannerFilterState,
  type ScannerLegacyBoundKey,
} from '../../../lib/scanner.ts';

/** A saved screen without the conditions the scan refuses, and what was taken out. */
export interface ScannerUnreadableFilterRepair {
  filters: ScannerFilterState;
  droppedFilters: ScannerFieldFilter[];
  clearedBounds: ScannerLegacyBoundKey[];
}

/**
 * Takes out of a saved screen each condition `/api/scanner` refuses with a 400
 * (`scannerFilterStateError`): a filter whose value the scan cannot read, and a legacy min/max
 * bound that is not a number. Kept, any one of them would fail every scan of the screen; the
 * caller names what was dropped so the wider scan is not silent. Storage is left as saved.
 */
export const dropUnreadableScannerFilters = (
  state: ScannerFilterState,
): ScannerUnreadableFilterRepair => {
  const fieldFilters = state.fieldFilters ?? [];
  const droppedFilters = fieldFilters.filter(
    (filter) => scannerFieldFilterError(filter, 'filter') !== null,
  );
  const clearedBounds = SCANNER_LEGACY_BOUND_KEYS.filter(
    (key) => scannerLegacyBoundError(key, state[key]) !== null,
  );
  if (droppedFilters.length === 0 && clearedBounds.length === 0) {
    return { filters: state, droppedFilters, clearedBounds };
  }
  const filters: ScannerFilterState = {
    ...state,
    fieldFilters: fieldFilters.filter((filter) => !droppedFilters.includes(filter)),
  };
  for (const key of clearedBounds) filters[key] = '';
  // A computed sort can belong to a dropped filter.
  return { filters: normalizeScannerSort(filters), droppedFilters, clearedBounds };
};
