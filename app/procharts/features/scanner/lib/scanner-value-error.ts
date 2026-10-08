import {
  SCANNER_DATE_FILTER_FIELDS,
  isScannerPercentOperator,
  isScannerRangeOperator,
  parseScannerNumber,
  type ScannerFilterField,
  type ScannerFilterOperator,
} from '../../../lib/scanner.ts';

/** Which typed bound the manual editor could not read, and the line that says so. */
export type ScannerValueError = {
  bound: 'value' | 'valueTo';
  message: string;
};

/** Conditions whose value is a word or nothing at all, never a typed number. */
const NON_NUMERIC_OPERATORS: ReadonlySet<ScannerFilterOperator> = new Set([
  'is',
  'isNot',
  'contains',
  'missing',
]);

/** A date comes from the browser's own picker, so there is no typed number to read. */
const DATE_FIELDS: ReadonlySet<ScannerFilterField> = new Set(SCANNER_DATE_FILTER_FIELDS);

/**
 * Reads the manual editor's typed bounds with the scan's own grammar. A bound that is present
 * but unreadable would otherwise be applied and then ignored by the scan, or, as a Between's
 * To, match no row at all. An empty bound is left to the editor's required checks. Callers pass
 * only conditions that carry a typed value.
 */
export const scannerValueError = (
  field: ScannerFilterField,
  operator: ScannerFilterOperator,
  value: string,
  valueTo: string,
): ScannerValueError | null => {
  if (NON_NUMERIC_OPERATORS.has(operator) || DATE_FIELDS.has(field)) return null;
  const percent = isScannerPercentOperator(operator);
  const twoBounds = percent || isScannerRangeOperator(operator);
  // The captions the editor prints above each field.
  const unit = percent ? ' %' : '';
  if (value.trim() && parseScannerNumber(value) === null) {
    return { bound: 'value', message: `${twoBounds ? 'From' : 'Value'}${unit} must be a number.` };
  }
  if (twoBounds && valueTo.trim() && parseScannerNumber(valueTo) === null) {
    return { bound: 'valueTo', message: `To${unit} must be a number.` };
  }
  return null;
};
