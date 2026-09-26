import { useId, useState, type InputHTMLAttributes } from 'react';

import { SettingsInfoTip } from '@/features/chart/components/settings-info-tip';
import { TIMEFRAME_OPTIONS } from '@/features/chart/data/timeframe-options';
import {
  INDICATOR_SOURCE_OPTIONS,
  VWAP_ANCHORS,
  VWAP_ANCHOR_LABELS,
  VWAP_BANDS_MODES,
  VWAP_CHART_TIMEFRAME,
  VWAP_MAX_PLOT_OFFSET,
  getCalculationTimeframeStatus,
  getIndicatorDefinition,
  resolveVwapSettings,
  type ActiveIndicator,
  type IndicatorSettings,
  type IndicatorSource,
  type VwapAnchor,
  type VwapBandsMode,
} from '@/lib/indicators';

/** TradingView's Source labels, in its order. */
const SOURCE_LABELS: Record<IndicatorSource, string> = {
  open: 'Open',
  high: 'High',
  low: 'Low',
  close: 'Close',
  hl2: '(H + L)/2',
  hlc3: '(H + L + C)/3',
  ohlc4: '(O + H + L + C)/4',
  hlcc4: '(H + L + C + C)/4',
};

const BANDS_MODE_LABELS: Record<VwapBandsMode, string> = {
  stdev: 'Standard Deviation',
  percent: 'Percentage',
};

/** TradingView's own tooltip text (CALC_MODE_TOOLTIP in the built-in's Pine source). */
const BANDS_MODE_TOOLTIP =
  "Determines the units used to calculate the distance of the bands. When 'Percentage' is selected, a multiplier of 1 means 1%.";
const TIMEFRAME_TOOLTIP =
  "Calculates on this timeframe's bars and places each value on the chart bar where that bar closes.";

const BAND_SETTING_KEYS = [
  { isEnabled: 'isVwapBand1Enabled', multiplier: 'vwapBand1Multiplier' },
  { isEnabled: 'isVwapBand2Enabled', multiplier: 'vwapBand2Multiplier' },
  { isEnabled: 'isVwapBand3Enabled', multiplier: 'vwapBand3Multiplier' },
] as const;

interface TimeframeChoice {
  value: string;
  label: string;
  /** Why the option cannot be used on this chart; undefined when it can. */
  unavailableReason?: string;
}

/**
 * "Chart", then the chart's own timeframes labelled as TradingView labels them. A timeframe below
 * the chart's, or one whose bars the chart's bars do not fit inside whole, stays listed but
 * disabled with the reason. The chart's own timeframe stays available: it computes the same as
 * Chart.
 */
const getTimeframeChoices = (chartTimeframe: string | undefined): TimeframeChoice[] => {
  const chartLabel =
    TIMEFRAME_OPTIONS.find((option) => option.value === chartTimeframe)?.label ?? chartTimeframe;
  return [
    { value: VWAP_CHART_TIMEFRAME, label: 'Chart' },
    ...TIMEFRAME_OPTIONS.map((option) => {
      const status =
        option.value === chartTimeframe
          ? 'available'
          : getCalculationTimeframeStatus(option.value, chartTimeframe);
      return {
        value: option.value,
        label: option.description,
        unavailableReason:
          status === 'not-above-chart'
            ? `Below the chart's ${chartLabel} timeframe`
            : status === 'not-nesting'
              ? `Not built from whole ${chartLabel} bars`
              : undefined,
      };
    }),
  ];
};

/** Consecutive choices sharing a reason, so each disabled run sits under one visible optgroup label. */
const groupTimeframeChoices = (choices: TimeframeChoice[]) =>
  choices.reduce<Array<{ reason?: string; choices: TimeframeChoice[] }>>((groups, choice) => {
    const last = groups.at(-1);
    if (last && last.reason === choice.unavailableReason) last.choices.push(choice);
    else groups.push({ reason: choice.unavailableReason, choices: [choice] });
    return groups;
  }, []);

interface DraftNumberInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value: number;
  isAccepted: (value: number) => boolean;
  onCommit: (value: number) => void;
}

/**
 * A number field that keeps what is being typed. Every accepted value applies at once; text that
 * is not a value yet (an empty field, a lone minus) or is not accepted stays in the field until
 * blur, which shows the applied value again. Local state holds only that text.
 */
function DraftNumberInput({ value, isAccepted, onCommit, ...inputProps }: DraftNumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      {...inputProps}
      type="number"
      value={draft ?? String(value)}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const next = Number(text);
        if (text.trim() !== '' && Number.isFinite(next) && isAccepted(next)) onCommit(next);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

interface VwapSettingsInputsProps {
  indicator: ActiveIndicator;
  chartTimeframe?: string;
  updateIndicatorSettings: (indicatorId: string, settings: IndicatorSettings) => void;
}

/**
 * VWAP's Inputs tab in TradingView's sections, order and wording (DESIGN.md
 * `indicator-settings-section`, `indicator-settings-inputs-row`): VWAP Settings, Bands Settings,
 * Calculation. Every row keeps a trailing info cell so all controls share one left edge; a band
 * row is paired, its multiplier 9px left of that edge as TradingView draws it.
 */
export function VwapSettingsInputs({
  indicator,
  chartTimeframe,
  updateIndicatorSettings,
}: VwapSettingsInputsProps) {
  const idPrefix = useId();
  const definition = getIndicatorDefinition(indicator.definitionId);
  const resolved = resolveVwapSettings(indicator.settings, definition.defaults);
  const update = (settings: IndicatorSettings) => updateIndicatorSettings(indicator.id, settings);
  const fieldId = (name: string) => `${idPrefix}-${name}`;
  const timeframeGroups = groupTimeframeChoices(getTimeframeChoices(chartTimeframe));

  return (
    <>
      <div className="indicator-settings-section indicator-settings-section--inputs">
        <span className="indicator-settings-section-title">VWAP Settings</span>
        <label className="indicator-settings-checkbox-row">
          <input
            type="checkbox"
            checked={resolved.isHiddenOnDailyPlus}
            onChange={(event) => update({ isHiddenOnDailyPlus: event.target.checked })}
          />
          <span>Hide VWAP on 1D or Above</span>
        </label>
        <div className="indicator-settings-row">
          <label htmlFor={fieldId('anchor')}>Anchor Period</label>
          <select
            id={fieldId('anchor')}
            value={resolved.anchor}
            onChange={(event) => update({ vwapAnchor: event.target.value as VwapAnchor })}
          >
            {VWAP_ANCHORS.map((anchor) => (
              <option key={anchor} value={anchor}>
                {VWAP_ANCHOR_LABELS[anchor]}
              </option>
            ))}
          </select>
        </div>
        <div className="indicator-settings-row">
          <label htmlFor={fieldId('source')}>Source</label>
          <select
            id={fieldId('source')}
            value={resolved.source}
            onChange={(event) => update({ source: event.target.value as IndicatorSource })}
          >
            {INDICATOR_SOURCE_OPTIONS.map((source) => (
              <option key={source} value={source}>
                {SOURCE_LABELS[source]}
              </option>
            ))}
          </select>
        </div>
        <div className="indicator-settings-row">
          <label htmlFor={fieldId('offset')}>Offset</label>
          <DraftNumberInput
            id={fieldId('offset')}
            min={-VWAP_MAX_PLOT_OFFSET}
            max={VWAP_MAX_PLOT_OFFSET}
            step={1}
            value={resolved.plotOffset}
            isAccepted={(value) =>
              Number.isInteger(value) && Math.abs(value) <= VWAP_MAX_PLOT_OFFSET
            }
            onCommit={(plotOffset) => update({ plotOffset })}
          />
        </div>
      </div>
      <div className="indicator-settings-section indicator-settings-section--inputs">
        <span className="indicator-settings-section-title">Bands Settings</span>
        <div className="indicator-settings-row">
          <label htmlFor={fieldId('bands-mode')}>Bands Calculation Mode</label>
          <select
            id={fieldId('bands-mode')}
            aria-describedby={fieldId('bands-mode-tip')}
            value={resolved.bandsMode}
            onChange={(event) => update({ vwapBandsMode: event.target.value as VwapBandsMode })}
          >
            {VWAP_BANDS_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {BANDS_MODE_LABELS[mode]}
              </option>
            ))}
          </select>
          <SettingsInfoTip
            tooltipId={fieldId('bands-mode-tip')}
            controlLabel="Bands Calculation Mode"
            text={BANDS_MODE_TOOLTIP}
          />
        </div>
        {resolved.bands.map((band, bandIndex) => {
          const keys = BAND_SETTING_KEYS[bandIndex];
          const label = `Bands Multiplier #${bandIndex + 1}`;
          const noteId = fieldId(`band-${bandIndex + 1}-note`);
          return (
            <div
              className="indicator-settings-row indicator-settings-row--paired"
              key={keys.multiplier}
            >
              <label className="indicator-settings-checkbox-row">
                <input
                  type="checkbox"
                  checked={band.isEnabled}
                  onChange={(event) => update({ [keys.isEnabled]: event.target.checked })}
                />
                <span>{label}</span>
              </label>
              <DraftNumberInput
                aria-label={`${label} value`}
                aria-describedby={band.isEnabled ? undefined : noteId}
                min={0}
                step={0.5}
                value={band.multiplier}
                disabled={!band.isEnabled}
                // Any finite value from 0: 0.5 is only the stepper's increment.
                isAccepted={(value) => value >= 0}
                onCommit={(multiplier) => update({ [keys.multiplier]: multiplier })}
              />
              <span className="sr-only" id={noteId}>
                Turn on {label} to edit this value.
              </span>
            </div>
          );
        })}
      </div>
      <div className="indicator-settings-section indicator-settings-section--inputs">
        <span className="indicator-settings-section-title">Calculation</span>
        <div className="indicator-settings-row">
          <label htmlFor={fieldId('timeframe')}>Timeframe</label>
          <select
            id={fieldId('timeframe')}
            aria-describedby={fieldId('timeframe-tip')}
            value={resolved.calculationTimeframe}
            onChange={(event) => update({ calculationTimeframe: event.target.value })}
          >
            {timeframeGroups.map((group) =>
              group.reason ? (
                <optgroup key={group.choices[0].value} label={group.reason} disabled>
                  {group.choices.map((choice) => (
                    <option key={choice.value} value={choice.value} disabled>
                      {choice.label}
                    </option>
                  ))}
                </optgroup>
              ) : (
                group.choices.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))
              ),
            )}
          </select>
          <SettingsInfoTip
            tooltipId={fieldId('timeframe-tip')}
            controlLabel="Timeframe"
            text={TIMEFRAME_TOOLTIP}
            icon="question"
          />
        </div>
        <label className="indicator-settings-checkbox-row">
          <input
            type="checkbox"
            checked={resolved.shouldWaitForTimeframeCloses}
            onChange={(event) => update({ shouldWaitForTimeframeCloses: event.target.checked })}
          />
          <span>Wait for timeframe closes</span>
        </label>
      </div>
    </>
  );
}
