'use client';

import { useState } from 'react';

import { parseScannerExtremePeriod, type ScannerFieldFilter } from '@/lib/scanner';
import {
  EXTREME_CONDITIONS,
  EXTREME_UNITS,
  extremeDraftError,
  extremeDraftFromFilter,
  extremeFilterFromDraft,
  extremeSide,
  isAcrossExtreme,
  isUnavailableExtremeDirection,
  type ScannerExtremeDraft,
} from '../lib/scanner-extreme-editor';
import styles from '../scanner.module.css';

type PercentageInputProps = {
  label: string;
  caption: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
};

export function PercentageInput({
  label,
  caption,
  value,
  onChange,
  invalid,
}: PercentageInputProps) {
  return (
    <label className={styles.editorField} data-invalid={invalid || undefined}>
      <span>{caption}</span>
      <div className={styles.valueInput}>
        <input
          aria-label={label}
          aria-invalid={invalid || undefined}
          type="text"
          inputMode="decimal"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <span className={styles.valueUnit}>%</span>
      </div>
    </label>
  );
}

type ExtremePeriodFieldProps = {
  count: string;
  unit: ScannerExtremeDraft['periodUnit'];
  invalid: boolean;
  onChange: (patch: Pick<Partial<ScannerExtremeDraft>, 'periodCount' | 'periodUnit'>) => void;
};

/** The window both price-extreme editors share: a whole count and a calendar unit, or All time. */
export function ExtremePeriodField({ count, unit, invalid, onChange }: ExtremePeriodFieldProps) {
  return (
    <div className={styles.editorField} data-invalid={invalid || undefined}>
      <span>Period</span>
      <div className={unit === 'All' ? undefined : styles.extremePeriod}>
        {unit !== 'All' && (
          <input
            aria-label="Period"
            aria-invalid={invalid || undefined}
            type="text"
            inputMode="numeric"
            value={count}
            onChange={(event) => onChange({ periodCount: event.target.value })}
          />
        )}
        <select
          aria-label="Period unit"
          value={unit}
          onChange={(event) => {
            const nextUnit = event.target.value;
            if (nextUnit === 'All' || EXTREME_UNITS.some((option) => option.value === nextUnit)) {
              onChange({ periodUnit: nextUnit as ScannerExtremeDraft['periodUnit'] });
            }
          }}
        >
          {EXTREME_UNITS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
          <option value="All">All time</option>
        </select>
      </div>
    </div>
  );
}

type ScannerExtremeEditorProps = {
  filter: ScannerFieldFilter;
  onApply: (filter: ScannerFieldFilter) => void;
  onRemove?: () => void;
};

/** Keep the custom draft local so typing does not render the scanner result table. */
export function ScannerExtremeEditor({ filter, onApply, onRemove }: ScannerExtremeEditorProps) {
  const [draft, setDraft] = useState(() => extremeDraftFromFilter(filter));
  const [touched, setTouched] = useState(false);
  const update = (patch: Partial<ScannerExtremeDraft>) => {
    setTouched(true);
    setDraft((current) => ({ ...current, ...patch }));
  };
  const side = extremeSide(draft.field);
  const below = side === 'high' ? 'percentOffHigh' : 'percentBelowLow';
  const above = side === 'high' ? 'percentAboveHigh' : 'percentAboveLow';
  const across = side === 'high' ? 'percentOfHigh' : 'percentOfLow';
  const directions: Array<{ value: ScannerExtremeDraft['field']; label: string }> =
    side === 'high'
      ? [
          { value: below, label: 'Below high' },
          { value: above, label: 'Above high' },
        ]
      : [
          { value: above, label: 'Above low' },
          { value: below, label: 'Below low' },
        ];
  const result = extremeFilterFromDraft(draft);
  const error = extremeDraftError(draft);
  const periodInvalid =
    draft.periodUnit !== 'All' &&
    !parseScannerExtremePeriod(`${draft.periodCount}${draft.periodUnit}`);
  const unavailableDirection = isUnavailableExtremeDirection(draft.field);
  const showError = (touched || unavailableDirection) && Boolean(error);
  const isRange = draft.operator === 'between';
  const isAcross = isAcrossExtreme(draft.field);

  return (
    <div className={`${styles.filterEditor} ${styles.extremeCustom}`}>
      <ExtremePeriodField
        count={draft.periodCount}
        unit={draft.periodUnit}
        invalid={touched && periodInvalid}
        onChange={update}
      />
      <label className={styles.editorField} data-invalid={unavailableDirection || undefined}>
        <span>Direction</span>
        <select
          aria-label="Direction"
          aria-invalid={unavailableDirection || undefined}
          value={draft.field}
          onChange={(event) => {
            if (event.target.value === across && isRange) {
              update({ field: across });
            } else {
              const selected = directions.find((option) => option.value === event.target.value);
              if (selected) update({ field: selected.value });
            }
          }}
        >
          {directions.map((direction) => (
            <option
              key={direction.value}
              value={direction.value}
              disabled={isUnavailableExtremeDirection(direction.value)}
            >
              {direction.label}
            </option>
          ))}
          {isRange && <option value={across}>Across {side}</option>}
        </select>
      </label>
      <label className={styles.editorField}>
        <span>Condition</span>
        <select
          aria-label="Condition"
          value={draft.operator}
          onChange={(event) => {
            const condition = EXTREME_CONDITIONS.find(
              (option) => option.value === event.target.value,
            );
            if (!condition) return;
            update({
              operator: condition.value,
              ...(condition.value !== 'between' && isAcross
                ? { field: side === 'high' ? below : above, value: '', valueTo: '' }
                : {}),
            });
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
          invalid={showError && !periodInvalid && !unavailableDirection}
          label={isRange ? 'From' : 'Percentage'}
          caption={isRange ? (isAcross ? 'From (below)' : 'From') : 'Percentage'}
          value={draft.value}
          onChange={(value) => update({ value })}
        />
        {isRange && (
          <PercentageInput
            invalid={showError && !periodInvalid && !unavailableDirection}
            label="To"
            caption={isAcross ? 'To (above)' : 'To'}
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
        Percentages compare the last price with the period’s {side}, including the current daily
        candle. Price cannot be {side === 'high' ? 'above that high' : 'below that low'}.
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
