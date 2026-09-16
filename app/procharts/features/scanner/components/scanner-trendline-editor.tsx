'use client';

import { useId, useState } from 'react';

import {
  SCANNER_INDICATOR_TIMEFRAMES,
  isScannerCrossOperator,
  type ScannerFieldFilter,
  type ScannerTrendlineLevelField,
} from '@/lib/scanner';

import {
  AUTOMATIC_TREND_LINE_INPUT_LIMITS,
  getAutomaticTrendLineMinimumLookbackBars,
  type AutomaticTrendLineOptions,
} from '../../../../../packages/scanner-core/src/indicators';

import { INDICATOR_TIMEFRAME_LABELS } from '../lib/scanner-config';
import {
  TRENDLINE_CONDITIONS,
  TRENDLINE_SETTING_FIELDS,
  TRENDLINE_SIDES,
  hasCustomTrendlineOptions,
  trendlineDraftErrors,
  trendlineDraftFromFilter,
  trendlineFilterFromDraft,
  trendlineOptionDraft,
  type ScannerTrendlineDraft,
  type TrendlineSettingKey,
} from '../lib/scanner-trendline-editor';
import styles from '../scanner.module.css';

type TrendlineValueInputProps = {
  label: string;
  caption: string;
  value: string;
  error?: string;
  errorId: string;
  hintId: string;
  onValueChange: (value: string) => void;
};

function TrendlineValueInput({
  label,
  caption,
  value,
  error,
  errorId,
  hintId,
  onValueChange,
}: TrendlineValueInputProps) {
  return (
    <label className={styles.editorField} data-invalid={Boolean(error) || undefined}>
      <span>{caption}</span>
      <div className={styles.valueInput}>
        <input
          aria-label={label}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={`${hintId}${error ? ` ${errorId}` : ''}`}
          type="text"
          inputMode="decimal"
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
        />
        <span className={styles.valueUnit}>%</span>
      </div>
    </label>
  );
}

type ScannerTrendlineEditorProps = {
  filter: ScannerFieldFilter;
  /**
   * What "Reset defaults" restores. The chart's own geometry when it has an Auto Trend Lines
   * study, so reset returns to the settings the trader chose rather than past them; omitted
   * falls back to the shipped defaults.
   */
  defaultOptions?: Partial<AutomaticTrendLineOptions>;
  /** Keeps the dialog's own title and side-specific copy on the side chosen in here. */
  onFieldChange?: (field: ScannerTrendlineLevelField) => void;
  onApply: (filter: ScannerFieldFilter) => void;
  onRemove?: () => void;
};

/** Keep numeric drafts local so editing settings does not rerender the result table. */
export function ScannerTrendlineEditor({
  filter,
  defaultOptions,
  onFieldChange,
  onApply,
  onRemove,
}: ScannerTrendlineEditorProps) {
  const [draft, setDraft] = useState(() => trendlineDraftFromFilter(filter));
  // "Custom" means "different from what Reset defaults would restore", which is the chart's own
  // geometry when it has an Auto Trend Lines study. Comparing against the shipped constant would
  // label a filter that opened on the trader's own settings as custom before they touched it.
  // Whether the panel starts open is a different question -- a filter that carries a geometry at
  // all has numbers worth showing, whether or not they are the ones this screen handed over.
  const openingOptions = trendlineOptionDraft(defaultOptions);
  const [settingsOpen, setSettingsOpen] = useState(() => hasCustomTrendlineOptions(filter));
  const errorId = useId();
  const conditionHintId = `${errorId}-condition`;
  const settingsHintId = `${errorId}-settings`;
  const errors = trendlineDraftErrors(draft);
  const result = trendlineFilterFromDraft(draft);
  const error = Object.values(errors).join(' ');
  const isNear = draft.operator === 'near';
  const isTouch = draft.operator === 'touches';
  const isCross = isScannerCrossOperator(draft.operator);
  const isRange = draft.operator === 'between';
  const side = draft.field === 'trendlineSupportDistance' ? 'support' : 'resistance';
  const custom = TRENDLINE_SETTING_FIELDS.some(
    ({ key }) =>
      draft.options[key].trim() === '' ||
      Number(draft.options[key]) !== Number(openingOptions[key]),
  );
  const handleDraftChange = (patch: Partial<ScannerTrendlineDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const handleSettingChange = (key: TrendlineSettingKey, value: string) =>
    setDraft((current) => ({ ...current, options: { ...current.options, [key]: value } }));
  const minimumLookback = getAutomaticTrendLineMinimumLookbackBars(
    Number(draft.options.pivotBars),
    Number(draft.options.minTouches),
  );

  return (
    <div className={`${styles.filterEditor} ${styles.extremeCustom}`}>
      <label className={styles.editorField} data-invalid={Boolean(errors.field) || undefined}>
        <span>Side</span>
        <select
          aria-label="Side"
          value={draft.field}
          onChange={(event) => {
            const next = event.target.value as ScannerTrendlineLevelField;
            handleDraftChange({ field: next });
            onFieldChange?.(next);
          }}
        >
          {TRENDLINE_SIDES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.editorField} data-invalid={Boolean(errors.operator) || undefined}>
        <span>Condition</span>
        <select
          aria-label="Condition"
          aria-describedby={conditionHintId}
          value={draft.operator}
          onChange={(event) => {
            const condition = TRENDLINE_CONDITIONS.find(
              (option) => option.value === event.target.value,
            );
            if (condition) handleDraftChange({ operator: condition.value });
          }}
        >
          {TRENDLINE_CONDITIONS.map((condition) => (
            <option key={condition.value} value={condition.value}>
              {condition.label}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.editorField} data-invalid={Boolean(errors.timeframe) || undefined}>
        <span>Timeframe</span>
        <select
          aria-label="Timeframe"
          value={draft.timeframe}
          onChange={(event) => handleDraftChange({ timeframe: event.target.value })}
        >
          {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
            <option key={timeframe} value={timeframe}>
              {INDICATOR_TIMEFRAME_LABELS[timeframe]}
            </option>
          ))}
        </select>
      </label>
      {!isTouch && !isCross ? (
        <div className={isRange ? styles.extremeRange : undefined}>
          <TrendlineValueInput
            label={isNear ? 'Tolerance' : 'Value'}
            caption={isNear ? 'Within' : isRange ? 'From' : 'Signed distance'}
            value={draft.value}
            error={errors.value}
            errorId={errorId}
            hintId={conditionHintId}
            onValueChange={(value) => handleDraftChange({ value })}
          />
          {isRange ? (
            <TrendlineValueInput
              label="To"
              caption="To"
              value={draft.valueTo}
              error={errors.valueTo}
              errorId={errorId}
              hintId={conditionHintId}
              onValueChange={(valueTo) => handleDraftChange({ valueTo })}
            />
          ) : null}
        </div>
      ) : null}
      <p className={styles.numericHint} id={conditionHintId}>
        {isNear
          ? `Live price is within your percentage of any retained ${side} line, on either side.`
          : isTouch
            ? `The latest candle on this timeframe touches any retained ${side} line with its high-low range.`
            : isCross
              ? `Price crosses the nearest retained ${side} line on this timeframe.`
              : `Signed distance from live price to the nearest ${side} line. Positive means price is ${side === 'support' ? 'above' : 'below'} the line; negative means ${side === 'support' ? 'below' : 'above'}.`}
      </p>
      <details
        className={styles.trendlineSettings}
        open={settingsOpen}
        onToggle={(event) => setSettingsOpen(event.currentTarget.open)}
      >
        <summary>
          Trend line settings
          <span className={styles.trendlineStatus}>{custom ? 'Custom' : 'Defaults'}</span>
        </summary>
        <div className={styles.trendlineGrid}>
          {TRENDLINE_SETTING_FIELDS.map((field) => {
            const { key, label } = field;
            const limits = AUTOMATIC_TREND_LINE_INPUT_LIMITS[key];
            const minimum =
              key === 'lookbackBars' && Number.isFinite(minimumLookback)
                ? minimumLookback
                : limits.min;
            return (
              <label
                key={key}
                className={styles.editorField}
                data-invalid={Boolean(errors[key]) || undefined}
              >
                <span>{'bars' in field ? `${label} (bars)` : label}</span>
                <input
                  aria-label={label}
                  aria-invalid={Boolean(errors[key]) || undefined}
                  aria-describedby={`${settingsHintId}${errors[key] ? ` ${errorId}` : ''}`}
                  title={`${minimum}–${limits.max}${key === 'atrTolerance' ? ' ATR' : ''}`}
                  type="text"
                  inputMode={key === 'atrTolerance' ? 'decimal' : 'numeric'}
                  value={draft.options[key]}
                  onChange={(event) => handleSettingChange(key, event.target.value)}
                />
              </label>
            );
          })}
        </div>
        <p className={styles.numericHint} id={settingsHintId}>
          0 min length uses automatic sizing. 0 max length means no limit.
        </p>
        <button
          className={styles.trendlineReset}
          type="button"
          onClick={() => handleDraftChange({ options: trendlineOptionDraft(defaultOptions) })}
        >
          Reset defaults
        </button>
      </details>
      {error ? (
        <p className={`${styles.numericHint} ${styles.extremeError}`} role="alert" id={errorId}>
          {error}
        </p>
      ) : null}
      <div className={styles.editorActions}>
        {onRemove ? (
          <button className={styles.removeFilterButton} type="button" onClick={onRemove}>
            Remove
          </button>
        ) : null}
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
