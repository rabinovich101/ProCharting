import assert from 'node:assert/strict';
import { test } from 'node:test';

import { contextualFilterPresetSet } from '../features/scanner/lib/scanner-config';
import {
  SCANNER_FILTER_FIELDS,
  isScannerFieldFilter,
  scannerFieldFilterError,
  type ScannerFieldFilter,
} from '../lib/scanner';

test('every built-in filter preset is a condition /api/scanner accepts', () => {
  let checked = 0;
  for (const field of SCANNER_FILTER_FIELDS) {
    for (const preset of contextualFilterPresetSet(field)?.presets ?? []) {
      const filter = { field, ...preset.filter };
      assert.ok(isScannerFieldFilter(filter), `${field}/${preset.id} has an invalid shape`);
      // The route refuses a condition the scan cannot read, so a preset that fails here would
      // answer every scan it starts with a 400.
      assert.equal(scannerFieldFilterError(filter as ScannerFieldFilter, `${field}/${preset.id}`), null);
      checked += 1;
    }
  }
  assert.ok(checked > 200, `only ${checked} presets were checked`);
});
