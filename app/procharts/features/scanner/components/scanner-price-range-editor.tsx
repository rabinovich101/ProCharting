'use client';

import { useState } from 'react';

import type { ScannerFieldFilter } from '@/lib/scanner';
import { EXTREME_CONDITIONS } from '../lib/scanner-extreme-editor';
import {
  isPriceRangeDraftPeriodInvalid,
  priceRangeDraftError,
  priceRangeDraftFromFilter,
  priceRangeFilterFromDraft,
  type ScannerPriceRangeDraft,
} from '../lib/scanner-price-range-editor';
import styles from '../scanner.module.css';
import { ExtremePeriodField, PercentageInput } from './scanner-extreme-editor';

type ScannerPriceRangeEditorProps = {
  filter: ScannerFieldFilter;
  onApply: (filter: ScannerFieldFilter) => void;
  onRemove?: () => void;
};

/**
 * The Custom extreme editor without Direction: a band has no side. The draft stays local so
 * typing does not render the scanner result table.
 */
export function ScannerPriceRangeEditor({
  filter,
  onApply,
  onRemove,
}: ScannerPriceRangeEditorProps) {
  const [draft, setDraft] = useState(() => priceRangeDraftFromFilter(filter));
  const [touched, setTouched] = useState(false);
  const update = (patch: Partial<ScannerPriceRangeDraft>) => {
    setTouched(true);
    setDraft((current) => ({ ...current, ...patch }));
  };
  const result = priceRangeFilterFromDraft(draft);
  const error = priceRangeDraftError(draft);
  const periodInvalid = isPriceRangeDraftPeriodInvalid(draft);
  const showError = touched && Boolean(error);
  const isRange = draft.operator === 'between';

  return (
    <div className={`${styles.filterEditor} ${styles.extremeCustom}`}>
      <ExtremePeriodField
        count={draft.periodCount}
        unit={draft.periodUnit}
        invalid={touched && periodInvalid}
        onChange={update}
      />
      <label className={styles.editorField}>
        <span>Condition</span>
        <select
          aria-label="Condition"
          value={draft.operator}
          onChange={(event) => {
            const condition = EXTREME_CONDITIONS.find(
              (option) => option.value === event.target.value,
            );
            if (condition) update({ operator: condition.value });
          }}
        >
          {EXTREME_CONDITIONS.map((condition) => (
            <option key={condition.value} value={condition.value}>
              {condition.label}
            </option>
          ))}
        </select>
      </label>
      <div className={isRange ? styles.extremeRange : undefined}>
        <PercentageInput
          invalid={showError && !periodInvalid}
          label={isRange ? 'From' : 'Percentage'}
          caption={isRange ? 'From' : 'Percentage'}
          value={draft.value}
          onChange={(value) => update({ value })}
        />
        {isRange && (
          <PercentageInput
            invalid={showError && !periodInvalid}
            label="To"
            caption="To"
            value={draft.valueTo}
            onChange={(valueTo) => update({ valueTo })}
          />
        )}
      </div>
      {showError && (
        <p className={`${styles.numericHint} ${styles.extremeError}`} role="alert">
          {error}
        </p>
      )}
      <p className={styles.numericHint}>
        {draft.periodUnit === 'All' ? 'All Time uses the available stored daily history. ' : ''}
        Range is the period’s high minus its low, as a percentage of the low. Highs and lows are
        daily and include the current daily candle.
      </p>
      <div className={styles.editorActions}>
        {onRemove && (
          <button className={styles.removeFilterButton} type="button" onClick={onRemove}>
            Remove
          </button>
        )}
        <button
          className={styles.applyFilterButton}
          type="button"
          disabled={!result}
          onClick={() => {
            if (result) onApply(result);
          }}
        >
          Apply
        </button>
      </div>
    </div>
  );
}
