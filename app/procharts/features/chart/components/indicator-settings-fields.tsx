import type { Dispatch, SetStateAction } from 'react';
import { Minus } from 'lucide-react';
import { IndicatorPlotStyleMenu } from '@/features/chart/components/indicator-plot-style-menu';
import { VwapSettingsInputs } from '@/features/chart/components/vwap-settings-inputs';

import {
  AUTOMATIC_TREND_LINE_INPUT_LIMITS,
  INDICATOR_MA_TYPE_OPTIONS,
  INDICATOR_SMOOTHING_OPTIONS,
  INDICATOR_SOURCE_OPTIONS,
  automaticTrendLineOptionsFromSettings,
  getAutomaticTrendLineMinimumLookbackBars,
  getIndicatorColorLabel,
  getIndicatorDefinition,
  getIndicatorSettingLabel,
  getVwapPlotColor,
  normalizeAutomaticTrendLineOptions,
  resolveVwapSettings,
  sanitizePeriod,
  VWAP_FILLS,
  VWAP_PLOTS,
  type ActiveIndicator,
  type IndicatorMaType,
  type IndicatorSettings,
  type IndicatorSmoothingType,
  type IndicatorSource,
} from '@/lib/indicators';
import { clamp } from '@/features/chart/lib/math';
import { colorToInputValue, hexToRgba } from '@/features/chart/lib/color';
import type {
  AutomaticTrendLineInputField,
  IndicatorSettingsTab,
  IndicatorStyleDialogOptions,
  IndicatorVisibilityControls,
  IndicatorVisibilityRangeKey,
} from '@/features/chart/types/indicator-settings';

interface PlotColorControlProps {
  label: string;
  /** The `#rrggbb` value the native colour input edits. */
  value: string;
  /** The stored colour with its opacity; without one the bare colour well renders. */
  swatchColor?: string;
  isFill: boolean;
  disabled: boolean;
  onChange: (color: string) => void;
}

/**
 * A plot's colour control on the Style tab. With a swatch colour it is VWAP's TradingView
 * control (DESIGN.md `indicator-style-row`): a line's button shows a colour square and a solid
 * 1px line sample, a fill's shows a checkerboard under the colour at its stored opacity. The
 * native colour input lies over the control, transparent, so a click still opens the platform
 * picker and the input keeps the accessible name.
 */
function PlotColorControl({
  label,
  value,
  swatchColor,
  isFill,
  disabled,
  onChange,
}: PlotColorControlProps) {
  const input = (
    <input
      aria-label={`${label} color`}
      type="color"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  );
  if (swatchColor === undefined) return input;
  if (isFill) {
    return (
      <span className="indicator-style-fill-swatch">
        <span className="indicator-style-fill-swatch-checker" aria-hidden="true">
          <span
            className="indicator-style-fill-swatch-color"
            style={{ backgroundColor: swatchColor }}
          />
        </span>
        {input}
      </span>
    );
  }
  return (
    <span className="indicator-style-color">
      <span
        className="indicator-style-color-swatch"
        aria-hidden="true"
        style={{ backgroundColor: swatchColor }}
      />
      <span
        className="indicator-style-color-line"
        aria-hidden="true"
        style={{ borderTopColor: swatchColor }}
      />
      {input}
    </span>
  );
}

interface IndicatorSettingsFieldsProps {
  indicator: ActiveIndicator;
  tab: IndicatorSettingsTab;
  automaticTrendLineInputDrafts: Partial<Record<AutomaticTrendLineInputField, string>>;
  setAutomaticTrendLineInputDrafts: Dispatch<
    SetStateAction<Partial<Record<AutomaticTrendLineInputField, string>>>
  >;
  indicatorVisibilityControls: IndicatorVisibilityControls;
  setIndicatorVisibilityControls: Dispatch<SetStateAction<IndicatorVisibilityControls>>;
  indicatorStyleDialogOptions: IndicatorStyleDialogOptions;
  setIndicatorStyleDialogOptions: Dispatch<SetStateAction<IndicatorStyleDialogOptions>>;
  indicatorStyleRowsEnabled: Record<string, boolean>;
  setIndicatorStyleRowsEnabled: Dispatch<SetStateAction<Record<string, boolean>>>;
  updateIndicatorSettings: (indicatorId: string, settings: IndicatorSettings) => void;
  /** The timeframe of the pane the indicator's settings were opened from. */
  chartTimeframe?: string;
}

/**
 * The body of the indicator settings dialog (opened from the legend gear button): the
 * Inputs, Style and Visibility tabs. A pure function of the indicator plus its definition
 * — edits live-apply through `updateIndicatorSettings`.
 *
 * It calls four setters but **owns no state of its own**, which is the invariant the
 * chart's dirty gate depends on: `chart-workspace.tsx` marks the chart dirty on every
 * render of *itself*, so a child that updated its own state would re-render alone and the
 * chart would silently not repaint. Every setter here belongs to the workspace and is
 * passed down.
 */
export function IndicatorSettingsFields({
  indicator,
  tab,
  automaticTrendLineInputDrafts,
  setAutomaticTrendLineInputDrafts,
  indicatorVisibilityControls,
  setIndicatorVisibilityControls,
  indicatorStyleDialogOptions,
  setIndicatorStyleDialogOptions,
  indicatorStyleRowsEnabled,
  setIndicatorStyleRowsEnabled,
  updateIndicatorSettings,
  chartTimeframe,
}: IndicatorSettingsFieldsProps) {
  const definition = getIndicatorDefinition(indicator.definitionId);
  const settings = indicator.settings;
  const defaults = definition.defaults;
  const automaticTrendLineOptions =
    definition.formula === 'auto-trendlines'
      ? automaticTrendLineOptionsFromSettings(settings, defaults)
      : null;
  const periodLimits = automaticTrendLineOptions
    ? AUTOMATIC_TREND_LINE_INPUT_LIMITS.pivotBars
    : { min: 1, max: 500 };
  const period2Limits = automaticTrendLineOptions
    ? {
        ...AUTOMATIC_TREND_LINE_INPUT_LIMITS.lookbackBars,
        min: getAutomaticTrendLineMinimumLookbackBars(
          automaticTrendLineOptions.pivotBars,
          automaticTrendLineOptions.minTouches,
        ),
      }
    : { min: 1, max: 500 };
  const period3Limits = automaticTrendLineOptions
    ? AUTOMATIC_TREND_LINE_INPUT_LIMITS.minTouches
    : { min: 1, max: 500 };
  const period4Limits = automaticTrendLineOptions
    ? AUTOMATIC_TREND_LINE_INPUT_LIMITS.maxLinesPerSide
    : { min: 1, max: 500 };
  const multiplierLimits = automaticTrendLineOptions
    ? AUTOMATIC_TREND_LINE_INPUT_LIMITS.atrTolerance
    : { min: 0.1, max: 100000, step: 0.1 };
  const automaticTrendLineValues = automaticTrendLineOptions
    ? {
        period: automaticTrendLineOptions.pivotBars,
        period2: automaticTrendLineOptions.lookbackBars,
        period3: automaticTrendLineOptions.minTouches,
        period4: automaticTrendLineOptions.maxLinesPerSide,
        multiplier: automaticTrendLineOptions.atrTolerance,
        automaticTrendLineMinLength: automaticTrendLineOptions.minLengthBars,
        automaticTrendLineMaxLength: automaticTrendLineOptions.maxLengthBars,
      }
    : null;
  const automaticTrendLineLimits = automaticTrendLineOptions
    ? {
        period: periodLimits,
        period2: period2Limits,
        period3: period3Limits,
        period4: period4Limits,
        multiplier: multiplierLimits,
        automaticTrendLineMinLength: AUTOMATIC_TREND_LINE_INPUT_LIMITS.minLengthBars,
        automaticTrendLineMaxLength: AUTOMATIC_TREND_LINE_INPUT_LIMITS.maxLengthBars,
      }
    : null;
  const updateAutomaticTrendLineInput = (
    field: AutomaticTrendLineInputField,
    rawValue: string,
    commit: boolean,
  ) => {
    if (!automaticTrendLineValues || !automaticTrendLineLimits) return;

    setAutomaticTrendLineInputDrafts((current) => ({ ...current, [field]: rawValue }));
    const numericValue = rawValue.trim() === '' ? Number.NaN : Number(rawValue);
    const limits = automaticTrendLineLimits[field];
    if (
      !commit &&
      (!Number.isFinite(numericValue) || numericValue < limits.min || numericValue > limits.max)
    ) {
      return;
    }

    const nextOptions = normalizeAutomaticTrendLineOptions({
      pivotBars: field === 'period' ? numericValue : settings.period ?? defaults.period,
      lookbackBars: field === 'period2' ? numericValue : settings.period2 ?? defaults.period2,
      minTouches: field === 'period3' ? numericValue : settings.period3 ?? defaults.period3,
      maxLinesPerSide:
        field === 'period4' ? numericValue : settings.period4 ?? defaults.period4,
      atrTolerance:
        field === 'multiplier' ? numericValue : settings.multiplier ?? defaults.multiplier,
      minLengthBars:
        field === 'automaticTrendLineMinLength'
          ? numericValue
          : settings.automaticTrendLineMinLength ?? defaults.automaticTrendLineMinLength,
      maxLengthBars:
        field === 'automaticTrendLineMaxLength'
          ? numericValue
          : settings.automaticTrendLineMaxLength ?? defaults.automaticTrendLineMaxLength,
    });
    const nextSettings = {
      period: nextOptions.pivotBars,
      period2: nextOptions.lookbackBars,
      period3: nextOptions.minTouches,
      period4: nextOptions.maxLinesPerSide,
      multiplier: nextOptions.atrTolerance,
      automaticTrendLineMinLength: nextOptions.minLengthBars,
      automaticTrendLineMaxLength: nextOptions.maxLengthBars,
    };
    updateIndicatorSettings(indicator.id, nextSettings);

    if (commit) {
      setAutomaticTrendLineInputDrafts({
        period: String(nextSettings.period),
        period2: String(nextSettings.period2),
        period3: String(nextSettings.period3),
        period4: String(nextSettings.period4),
        multiplier: String(nextSettings.multiplier),
        automaticTrendLineMinLength: String(nextSettings.automaticTrendLineMinLength),
        automaticTrendLineMaxLength: String(nextSettings.automaticTrendLineMaxLength),
      });
    }
  };
  const isFundamental = definition.formula === 'fundamental';
  const canEditPeriod = !isFundamental && (defaults.period !== undefined || settings.period !== undefined);
  const canEditPeriod2 = defaults.period2 !== undefined;
  const canEditPeriod3 = defaults.period3 !== undefined;
  const canEditPeriod4 = defaults.period4 !== undefined;
  const canEditFast = defaults.fastPeriod !== undefined;
  const canEditSlow = defaults.slowPeriod !== undefined;
  const canEditSource = defaults.source !== undefined || settings.source !== undefined;
  const canEditDeviation = defaults.stdDev !== undefined;
  const canEditMultiplier = defaults.multiplier !== undefined;
  const canEditPercent = defaults.percent !== undefined;
  const canEditOffset = defaults.offset !== undefined;
  const canEditSigma = defaults.sigma !== undefined;
  const canEditPsar = defaults.startValue !== undefined;
  const canEditSmoothingType = defaults.smoothingType !== undefined;
  const canEditShowBreaks = defaults.showBreaks !== undefined;
  const canEditMacd = definition.formula === 'macd' || definition.formula === 'macd-divergence';
  const canEditMaType = defaults.oscillatorMaType !== undefined;
  const canEditSignal = defaults.signalPeriod !== undefined;
  const signalPeriodMax = canEditMacd ? 50 : 200;
  const settingLabel = (field: string) => getIndicatorSettingLabel(definition.formula, field);
  const primaryColorLabel = getIndicatorColorLabel(definition.formula, 'color') ?? 'Color';
  const secondaryColorLabel =
    defaults.secondaryColor !== undefined
      ? getIndicatorColorLabel(definition.formula, 'secondaryColor') ?? 'Color 2'
      : null;
  const tertiaryColorLabel =
    defaults.tertiaryColor !== undefined
      ? getIndicatorColorLabel(definition.formula, 'tertiaryColor') ?? 'Color 3'
      : null;
  const quaternaryColorLabel =
    defaults.quaternaryColor !== undefined
      ? getIndicatorColorLabel(definition.formula, 'quaternaryColor') ?? 'Color 4'
      : null;
  const quinaryColorLabel =
    defaults.quinaryColor !== undefined
      ? getIndicatorColorLabel(definition.formula, 'quinaryColor') ?? 'Color 5'
      : null;
  const canEditFillColor = defaults.fillColor !== undefined;
  const senaryColorLabel =
    defaults.senaryColor !== undefined
      ? getIndicatorColorLabel(definition.formula, 'senaryColor') ?? 'Color 6'
      : null;
  const canEditHistogramColors = defaults.histogramPositiveColor !== undefined;
  const canEditPrimaryColor = !isFundamental && defaults.color !== undefined;
  const isVwap = definition.formula === 'vwap';
  // SNR and VWAP persist each plot's visibility, style and price line in settings; the other
  // indicators' row checkboxes are dialog-local.
  const hasPersistedPlotStyles = definition.formula === 'snr' || isVwap;

  const styleColorRows: Array<{
    key: string;
    label: string;
    value: string;
    update: (color: string) => void;
    fill?: boolean;
    /** The stored plot colour with its opacity, painted on VWAP's colour button or fill swatch. */
    swatchColor?: string;
  }> = [];
  if (isVwap) {
    // TradingView lists only the plots the Inputs produce: VWAP, each switched-on band's upper and
    // lower lines, then their fills. The VWAP line keeps the `color` slot.
    const bands = resolveVwapSettings(settings, defaults).bands;
    for (const plot of VWAP_PLOTS) {
      if (plot.bandIndex !== null && !bands[plot.bandIndex].isEnabled) continue;
      const plotColor = getVwapPlotColor(settings, defaults, plot.key);
      styleColorRows.push({
        key: plot.key,
        label: plot.label,
        value: colorToInputValue(plotColor),
        swatchColor: plotColor,
        update: (color) =>
          updateIndicatorSettings(
            indicator.id,
            plot.bandIndex === null
              ? { color }
              : { plotColors: { ...settings.plotColors, [plot.key]: color } },
          ),
      });
    }
    for (const fill of VWAP_FILLS) {
      if (!bands[fill.bandIndex].isEnabled) continue;
      const fillColor = getVwapPlotColor(settings, defaults, fill.key);
      styleColorRows.push({
        key: fill.key,
        label: fill.label,
        value: colorToInputValue(fillColor),
        swatchColor: fillColor,
        // A new hue keeps TradingView's 95% transparency.
        update: (color) =>
          updateIndicatorSettings(indicator.id, {
            plotColors: { ...settings.plotColors, [fill.key]: hexToRgba(color, 0.05) },
          }),
        fill: true,
      });
    }
  }
  if (canEditPrimaryColor && !isVwap) {
    styleColorRows.push({
      key: 'color',
      label: primaryColorLabel,
      value: colorToInputValue(settings.color ?? defaults.color),
      update: (color) => updateIndicatorSettings(indicator.id, { color }),
    });
  }
  if (secondaryColorLabel) {
    styleColorRows.push({
      key: 'secondaryColor',
      label: secondaryColorLabel,
      value: colorToInputValue(settings.secondaryColor ?? defaults.secondaryColor, '#ff6d00'),
      update: (color) => updateIndicatorSettings(indicator.id, { secondaryColor: color }),
    });
  }
  if (tertiaryColorLabel) {
    styleColorRows.push({
      key: 'tertiaryColor',
      label: tertiaryColorLabel,
      value: colorToInputValue(settings.tertiaryColor ?? defaults.tertiaryColor, '#7c8da6'),
      update: (color) => updateIndicatorSettings(indicator.id, { tertiaryColor: color }),
    });
  }
  if (quaternaryColorLabel) {
    styleColorRows.push({
      key: 'quaternaryColor',
      label: quaternaryColorLabel,
      value: colorToInputValue(settings.quaternaryColor ?? defaults.quaternaryColor, '#43a047'),
      update: (color) => updateIndicatorSettings(indicator.id, { quaternaryColor: color }),
    });
  }
  if (quinaryColorLabel) {
    styleColorRows.push({
      key: 'quinaryColor',
      label: quinaryColorLabel,
      value: colorToInputValue(settings.quinaryColor ?? defaults.quinaryColor, '#f23645'),
      update: (color) => updateIndicatorSettings(indicator.id, { quinaryColor: color }),
    });
  }
  if (senaryColorLabel) {
    styleColorRows.push({
      key: 'senaryColor',
      label: senaryColorLabel,
      value: colorToInputValue(settings.senaryColor ?? defaults.senaryColor),
      update: (color) => updateIndicatorSettings(indicator.id, { senaryColor: color }),
    });
  }
  if (canEditFillColor) {
    styleColorRows.push({
      key: 'fillColor',
      label: 'Background',
      value: colorToInputValue(settings.fillColor ?? defaults.fillColor, '#2962ff'),
      update: (color) => updateIndicatorSettings(indicator.id, { fillColor: hexToRgba(color, 0.08) }),
      fill: true,
    });
  }
  if (canEditHistogramColors) {
    styleColorRows.push(
      {
        key: 'histogramPositiveColor',
        label: 'Histogram positive',
        value: colorToInputValue(
          settings.histogramPositiveColor ?? defaults.histogramPositiveColor,
          '#26a69a'
        ),
        update: (color) => updateIndicatorSettings(indicator.id, { histogramPositiveColor: color }),
      },
      {
        key: 'histogramNegativeColor',
        label: 'Histogram negative',
        value: colorToInputValue(
          settings.histogramNegativeColor ?? defaults.histogramNegativeColor,
          '#ef5350'
        ),
        update: (color) => updateIndicatorSettings(indicator.id, { histogramNegativeColor: color }),
      }
    );
  }

  if (tab === 'style') {
    return (
      <>
        <div
          className={
            isVwap ? 'indicator-style-rows indicator-style-rows--aligned' : 'indicator-style-rows'
          }
        >
          {styleColorRows.map((row) => {
            const enabled = hasPersistedPlotStyles
              ? (settings.lineVisibility?.[row.key] ?? true)
              : (indicatorStyleRowsEnabled[row.key] ?? true);

            return (
              <div className="indicator-style-row" key={row.key}>
                <label className="indicator-style-row-label">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(event) =>
                      hasPersistedPlotStyles
                        ? updateIndicatorSettings(indicator.id, {
                            lineVisibility: {
                              ...settings.lineVisibility,
                              [row.key]: event.target.checked,
                            },
                          })
                        : setIndicatorStyleRowsEnabled((current) => ({
                            ...current,
                            [row.key]: event.target.checked,
                          }))
                    }
                  />
                  <span>{row.label}</span>
                </label>
                <div className="indicator-style-row-controls">
                  <PlotColorControl
                    label={row.label}
                    value={row.value}
                    swatchColor={row.swatchColor}
                    isFill={row.fill === true}
                    disabled={!enabled}
                    onChange={row.update}
                  />
                  {!row.fill && hasPersistedPlotStyles ? (
                    <IndicatorPlotStyleMenu
                      label={row.label}
                      style={settings.lineStyles?.[row.key]}
                      priceLine={settings.linePriceLines?.[row.key] === true}
                      disabled={!enabled}
                      onStyleChange={(style) =>
                        updateIndicatorSettings(indicator.id, {
                          lineStyles: { ...settings.lineStyles, [row.key]: style },
                        })
                      }
                      onPriceLineChange={(visible) =>
                        updateIndicatorSettings(indicator.id, {
                          linePriceLines: { ...settings.linePriceLines, [row.key]: visible },
                        })
                      }
                    />
                  ) : !row.fill ? (
                    <button
                      type="button"
                      className="indicator-line-style-button"
                      aria-label={`${row.label} line style`}
                      title="Line style"
                      disabled={!enabled}
                    >
                      <Minus aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
        <div className="indicator-settings-section">
          <span className="indicator-settings-section-title">Output values</span>
          <label>
            <span>Precision</span>
            <select
              value={indicatorStyleDialogOptions.precision}
              onChange={(event) =>
                setIndicatorStyleDialogOptions((current) => ({
                  ...current,
                  precision: event.target.value as IndicatorStyleDialogOptions['precision'],
                }))
              }
            >
              <option value="default">Default</option>
              <option value="0">0</option>
              <option value="1">1</option>
              <option value="2">2</option>
              <option value="3">3</option>
              <option value="4">4</option>
            </select>
          </label>
          <label className="indicator-settings-checkbox-row">
            <input
              type="checkbox"
              checked={indicatorStyleDialogOptions.labelsOnPriceScale}
              onChange={(event) =>
                setIndicatorStyleDialogOptions((current) => ({
                  ...current,
                  labelsOnPriceScale: event.target.checked,
                }))
              }
            />
            <span>Labels on price scale</span>
          </label>
          <label className="indicator-settings-checkbox-row">
            <input
              type="checkbox"
              checked={indicatorStyleDialogOptions.valuesInStatusLine}
              onChange={(event) =>
                setIndicatorStyleDialogOptions((current) => ({
                  ...current,
                  valuesInStatusLine: event.target.checked,
                }))
              }
            />
            <span>Values in status line</span>
          </label>
        </div>
        <div className="indicator-settings-section indicator-settings-section--compact">
          <span className="indicator-settings-section-title">Input values</span>
          <label className="indicator-settings-checkbox-row">
            <input
              type="checkbox"
              checked={indicatorStyleDialogOptions.inputsInStatusLine}
              onChange={(event) =>
                setIndicatorStyleDialogOptions((current) => ({
                  ...current,
                  inputsInStatusLine: event.target.checked,
                }))
              }
            />
            <span>Inputs in status line</span>
          </label>
        </div>
      </>
    );
  }

  if (tab === 'visibility') {
    const rangeLabels: Record<IndicatorVisibilityRangeKey, string> = {
      seconds: 'Seconds',
      minutes: 'Minutes',
      hours: 'Hours',
      days: 'Days',
      weeks: 'Weeks',
      months: 'Months',
    };

    return (
      <div className="indicator-visibility-settings">
        <label className="indicator-settings-checkbox-row">
          <input
            type="checkbox"
            checked={indicatorVisibilityControls.ticks}
            onChange={(event) =>
              setIndicatorVisibilityControls((current) => ({ ...current, ticks: event.target.checked }))
            }
          />
          <span>Ticks</span>
        </label>
        {(Object.keys(rangeLabels) as IndicatorVisibilityRangeKey[]).map((key) => {
          const range = indicatorVisibilityControls.timeframes[key];

          return (
            <div className="indicator-visibility-row" key={key}>
              <label className="indicator-settings-checkbox-row">
                <input
                  type="checkbox"
                  checked={range.enabled}
                  onChange={(event) =>
                    setIndicatorVisibilityControls((current) => ({
                      ...current,
                      timeframes: {
                        ...current.timeframes,
                        [key]: { ...current.timeframes[key], enabled: event.target.checked },
                      },
                    }))
                  }
                />
                <span>{rangeLabels[key]}</span>
              </label>
              <input
                aria-label={`${rangeLabels[key]} minimum`}
                type="number"
                min="1"
                max={range.max}
                value={range.min}
                disabled={!range.enabled}
                onChange={(event) => {
                  const nextMin = clamp(Number(event.target.value), 1, range.max);
                  setIndicatorVisibilityControls((current) => ({
                    ...current,
                    timeframes: {
                      ...current.timeframes,
                      [key]: { ...current.timeframes[key], min: nextMin },
                    },
                  }));
                }}
              />
              <div className="indicator-visibility-range-control">
                <input
                  aria-label={`${rangeLabels[key]} minimum slider`}
                  type="range"
                  min="1"
                  max={range.limit}
                  value={range.min}
                  disabled={!range.enabled}
                  onChange={(event) => {
                    const nextMin = clamp(Number(event.target.value), 1, range.max);
                    setIndicatorVisibilityControls((current) => ({
                      ...current,
                      timeframes: {
                        ...current.timeframes,
                        [key]: { ...current.timeframes[key], min: nextMin },
                      },
                    }));
                  }}
                />
                <input
                  aria-label={`${rangeLabels[key]} maximum slider`}
                  type="range"
                  min="1"
                  max={range.limit}
                  value={range.max}
                  disabled={!range.enabled}
                  onChange={(event) => {
                    const nextMax = clamp(Number(event.target.value), range.min, range.limit);
                    setIndicatorVisibilityControls((current) => ({
                      ...current,
                      timeframes: {
                        ...current.timeframes,
                        [key]: { ...current.timeframes[key], max: nextMax },
                      },
                    }));
                  }}
                />
              </div>
              <input
                aria-label={`${rangeLabels[key]} maximum`}
                type="number"
                min={range.min}
                max={range.limit}
                value={range.max}
                disabled={!range.enabled}
                onChange={(event) => {
                  const nextMax = clamp(Number(event.target.value), range.min, range.limit);
                  setIndicatorVisibilityControls((current) => ({
                    ...current,
                    timeframes: {
                      ...current.timeframes,
                      [key]: { ...current.timeframes[key], max: nextMax },
                    },
                  }));
                }}
              />
            </div>
          );
        })}
        <label className="indicator-settings-checkbox-row indicator-visibility-ranges-row">
          <input
            type="checkbox"
            checked={indicatorVisibilityControls.ranges}
            onChange={(event) =>
              setIndicatorVisibilityControls((current) => ({ ...current, ranges: event.target.checked }))
            }
          />
          <span>Ranges</span>
        </label>
      </div>
    );
  }

  if (isVwap) {
    return (
      <VwapSettingsInputs
        indicator={indicator}
        chartTimeframe={chartTimeframe}
        updateIndicatorSettings={updateIndicatorSettings}
      />
    );
  }

  return (
    <>
      {canEditShowBreaks && (
        <label className="indicator-settings-checkbox-row">
          <input
            type="checkbox"
            checked={settings.showBreaks ?? defaults.showBreaks ?? true}
            onChange={(event) =>
              updateIndicatorSettings(indicator.id, { showBreaks: event.target.checked })
            }
          />
          <span>{settingLabel('showBreaks')}</span>
        </label>
      )}
      {canEditPeriod && (
        <label>
          <span>{settingLabel('period')}</span>
          <input
            type="number"
            min={definition.formula === 'supertrend' ? 1 : periodLimits.min}
            max={definition.formula === 'supertrend' ? undefined : periodLimits.max}
            value={
              automaticTrendLineValues
                ? automaticTrendLineInputDrafts.period ?? String(automaticTrendLineValues.period)
                : sanitizePeriod(settings.period, defaults.period ?? 20)
            }
            onChange={(event) => {
              if (automaticTrendLineValues) {
                updateAutomaticTrendLineInput('period', event.target.value, false);
              } else {
                updateIndicatorSettings(indicator.id, { period: Number(event.target.value) });
              }
            }}
            onBlur={(event) =>
              automaticTrendLineValues
                ? updateAutomaticTrendLineInput('period', event.target.value, true)
                : undefined
            }
            onKeyDown={(event) => {
              if (automaticTrendLineValues && event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </label>
      )}
      {canEditPeriod2 && (
        <label>
          <span>{settingLabel('period2')}</span>
          <input
            type="number"
            min={period2Limits.min}
            max={period2Limits.max}
            value={
              automaticTrendLineValues
                ? automaticTrendLineInputDrafts.period2 ?? String(automaticTrendLineValues.period2)
                : sanitizePeriod(settings.period2, defaults.period2 ?? 20)
            }
            onChange={(event) => {
              if (automaticTrendLineValues) {
                updateAutomaticTrendLineInput('period2', event.target.value, false);
              } else {
                updateIndicatorSettings(indicator.id, { period2: Number(event.target.value) });
              }
            }}
            onBlur={(event) =>
              automaticTrendLineValues
                ? updateAutomaticTrendLineInput('period2', event.target.value, true)
                : undefined
            }
            onKeyDown={(event) => {
              if (automaticTrendLineValues && event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </label>
      )}
      {canEditPeriod3 && (
        <label>
          <span>{settingLabel('period3')}</span>
          <input
            type="number"
            min={period3Limits.min}
            max={period3Limits.max}
            value={
              automaticTrendLineValues
                ? automaticTrendLineInputDrafts.period3 ?? String(automaticTrendLineValues.period3)
                : sanitizePeriod(settings.period3, defaults.period3 ?? 20)
            }
            onChange={(event) => {
              if (automaticTrendLineValues) {
                updateAutomaticTrendLineInput('period3', event.target.value, false);
              } else {
                updateIndicatorSettings(indicator.id, { period3: Number(event.target.value) });
              }
            }}
            onBlur={(event) =>
              automaticTrendLineValues
                ? updateAutomaticTrendLineInput('period3', event.target.value, true)
                : undefined
            }
            onKeyDown={(event) => {
              if (automaticTrendLineValues && event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </label>
      )}
      {canEditPeriod4 && (
        <label>
          <span>{settingLabel('period4')}</span>
          <input
            type="number"
            min={period4Limits.min}
            max={period4Limits.max}
            value={
              automaticTrendLineValues
                ? automaticTrendLineInputDrafts.period4 ?? String(automaticTrendLineValues.period4)
                : sanitizePeriod(settings.period4, defaults.period4 ?? 20)
            }
            onChange={(event) => {
              if (automaticTrendLineValues) {
                updateAutomaticTrendLineInput('period4', event.target.value, false);
              } else {
                updateIndicatorSettings(indicator.id, { period4: Number(event.target.value) });
              }
            }}
            onBlur={(event) =>
              automaticTrendLineValues
                ? updateAutomaticTrendLineInput('period4', event.target.value, true)
                : undefined
            }
            onKeyDown={(event) => {
              if (automaticTrendLineValues && event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </label>
      )}
      {automaticTrendLineValues && automaticTrendLineLimits && (
        <>
          {(['automaticTrendLineMinLength', 'automaticTrendLineMaxLength'] as const).map((field) => (
            <label key={field}>
              <span>{settingLabel(field)} (bars)</span>
              <input
                aria-label={settingLabel(field)}
                aria-describedby={`automatic-trend-line-length-note-${indicator.id}`}
                type="number"
                min={automaticTrendLineLimits[field].min}
                max={automaticTrendLineLimits[field].max}
                step={automaticTrendLineLimits[field].step}
                value={automaticTrendLineInputDrafts[field] ?? String(automaticTrendLineValues[field])}
                onChange={(event) => updateAutomaticTrendLineInput(field, event.target.value, false)}
                onBlur={(event) => updateAutomaticTrendLineInput(field, event.target.value, true)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
              />
            </label>
          ))}
          <p
            className="indicator-settings-note"
            id={`automatic-trend-line-length-note-${indicator.id}`}
          >
            Filters the span in bars between the first and last confirmed touches. Minimum 0 uses Auto;
            maximum 0 allows any length.
          </p>
        </>
      )}
      {canEditFast && !canEditMacd && (
        <label>
          <span>{settingLabel('fastPeriod')}</span>
          <input
            type="number"
            min="1"
            max="500"
            value={sanitizePeriod(settings.fastPeriod, defaults.fastPeriod ?? 12)}
            onChange={(event) =>
              updateIndicatorSettings(indicator.id, { fastPeriod: Number(event.target.value) })
            }
          />
        </label>
      )}
      {canEditSlow && !canEditMacd && (
        <label>
          <span>{settingLabel('slowPeriod')}</span>
          <input
            type="number"
            min="1"
            max="500"
            value={sanitizePeriod(settings.slowPeriod, defaults.slowPeriod ?? 26)}
            onChange={(event) =>
              updateIndicatorSettings(indicator.id, { slowPeriod: Number(event.target.value) })
            }
          />
        </label>
      )}
      {canEditSource && (
        <label>
          <span>Source</span>
          <select
            value={settings.source ?? defaults.source ?? 'close'}
            onChange={(event) =>
              updateIndicatorSettings(indicator.id, { source: event.target.value as IndicatorSource })
            }
          >
            {INDICATOR_SOURCE_OPTIONS.map((sourceOption) => (
              <option key={sourceOption} value={sourceOption}>
                {/\d/.test(sourceOption)
                  ? sourceOption.toUpperCase()
                  : `${sourceOption.charAt(0).toUpperCase()}${sourceOption.slice(1)}`}
              </option>
            ))}
          </select>
        </label>
      )}
      {canEditDeviation && (
        <label>
          <span>{settingLabel('stdDev')}</span>
          <input
            type="number"
            min="0.1"
            max="10"
            step="0.1"
            value={settings.stdDev ?? defaults.stdDev ?? 2}
            onChange={(event) => updateIndicatorSettings(indicator.id, { stdDev: Number(event.target.value) })}
          />
        </label>
      )}
      {canEditMultiplier && (
        <label>
          <span>{settingLabel('multiplier')}</span>
          <input
            type="number"
            min={definition.formula === 'supertrend' ? 0.01 : multiplierLimits.min}
            max={definition.formula === 'supertrend' ? undefined : multiplierLimits.max}
            step={definition.formula === 'supertrend' ? 0.01 : multiplierLimits.step}
            value={
              automaticTrendLineValues
                ? automaticTrendLineInputDrafts.multiplier ??
                  String(automaticTrendLineValues.multiplier)
                : settings.multiplier ?? defaults.multiplier ?? 2
            }
            onChange={(event) => {
              if (automaticTrendLineValues) {
                updateAutomaticTrendLineInput('multiplier', event.target.value, false);
              } else {
                updateIndicatorSettings(indicator.id, { multiplier: Number(event.target.value) });
              }
            }}
            onBlur={(event) =>
              automaticTrendLineValues
                ? updateAutomaticTrendLineInput('multiplier', event.target.value, true)
                : undefined
            }
            onKeyDown={(event) => {
              if (automaticTrendLineValues && event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </label>
      )}
      {canEditPercent && (
        <label>
          <span>{settingLabel('percent')}</span>
          <input
            type="number"
            min="0.01"
            max="100"
            step="0.1"
            value={settings.percent ?? defaults.percent ?? 10}
            onChange={(event) => updateIndicatorSettings(indicator.id, { percent: Number(event.target.value) })}
          />
        </label>
      )}
      {canEditOffset && (
        <label>
          <span>{settingLabel('offset')}</span>
          <input
            type="number"
            min="-100"
            max="100"
            step="0.05"
            value={settings.offset ?? defaults.offset ?? 0}
            onChange={(event) => updateIndicatorSettings(indicator.id, { offset: Number(event.target.value) })}
          />
        </label>
      )}
      {canEditSigma && (
        <label>
          <span>{settingLabel('sigma')}</span>
          <input
            type="number"
            min="0.1"
            max="100"
            step="0.5"
            value={settings.sigma ?? defaults.sigma ?? 6}
            onChange={(event) => updateIndicatorSettings(indicator.id, { sigma: Number(event.target.value) })}
          />
        </label>
      )}
      {canEditPsar && (
        <>
          <label>
            <span>{settingLabel('startValue')}</span>
            <input
              type="number"
              min="0.001"
              max="1"
              step="0.01"
              value={settings.startValue ?? defaults.startValue ?? 0.02}
              onChange={(event) =>
                updateIndicatorSettings(indicator.id, { startValue: Number(event.target.value) })
              }
            />
          </label>
          <label>
            <span>{settingLabel('increment')}</span>
            <input
              type="number"
              min="0.001"
              max="1"
              step="0.01"
              value={settings.increment ?? defaults.increment ?? 0.02}
              onChange={(event) =>
                updateIndicatorSettings(indicator.id, { increment: Number(event.target.value) })
              }
            />
          </label>
          <label>
            <span>{settingLabel('maxValue')}</span>
            <input
              type="number"
              min="0.01"
              max="1"
              step="0.01"
              value={settings.maxValue ?? defaults.maxValue ?? 0.2}
              onChange={(event) =>
                updateIndicatorSettings(indicator.id, { maxValue: Number(event.target.value) })
              }
            />
          </label>
        </>
      )}
      {canEditSmoothingType && (
        <label>
          <span>{settingLabel('smoothingType')}</span>
          <select
            value={settings.smoothingType ?? defaults.smoothingType ?? 'RMA'}
            onChange={(event) =>
              updateIndicatorSettings(indicator.id, {
                smoothingType: event.target.value as IndicatorSmoothingType,
              })
            }
          >
            {INDICATOR_SMOOTHING_OPTIONS.map((smoothingOption) => (
              <option key={smoothingOption} value={smoothingOption}>
                {smoothingOption}
              </option>
            ))}
          </select>
        </label>
      )}
      {canEditMacd && (
        <>
          <label>
            <span>Fast length</span>
            <input
              type="number"
              min="1"
              max="500"
              value={sanitizePeriod(settings.fastPeriod, defaults.fastPeriod ?? 12)}
              onChange={(event) =>
                updateIndicatorSettings(indicator.id, { fastPeriod: Number(event.target.value) })
              }
            />
          </label>
          <label>
            <span>Slow length</span>
            <input
              type="number"
              min="1"
              max="500"
              value={sanitizePeriod(settings.slowPeriod, defaults.slowPeriod ?? 26)}
              onChange={(event) =>
                updateIndicatorSettings(indicator.id, { slowPeriod: Number(event.target.value) })
              }
            />
          </label>
        </>
      )}
      {canEditMaType && (
        <label>
          <span>{canEditMacd ? 'Oscillator MA type' : 'MA type'}</span>
          <select
            value={settings.oscillatorMaType ?? defaults.oscillatorMaType ?? 'EMA'}
            onChange={(event) =>
              updateIndicatorSettings(indicator.id, {
                oscillatorMaType: event.target.value as IndicatorMaType,
              })
            }
          >
            {INDICATOR_MA_TYPE_OPTIONS.map((maType) => (
              <option key={maType} value={maType}>
                {maType}
              </option>
            ))}
          </select>
        </label>
      )}
      {canEditSignal && (
        <label>
          <span>{canEditMacd ? 'Signal smoothing' : settingLabel('signalPeriod')}</span>
          <input
            type="number"
            min="1"
            max={signalPeriodMax}
            value={sanitizePeriod(settings.signalPeriod, defaults.signalPeriod ?? 9, 1, signalPeriodMax)}
            onChange={(event) =>
              updateIndicatorSettings(indicator.id, { signalPeriod: Number(event.target.value) })
            }
          />
        </label>
      )}
      {canEditMacd && (
        <label>
          <span>Signal line MA type</span>
          <select
            value={settings.signalMaType ?? defaults.signalMaType ?? 'EMA'}
            onChange={(event) =>
              updateIndicatorSettings(indicator.id, { signalMaType: event.target.value as IndicatorMaType })
            }
          >
            {INDICATOR_MA_TYPE_OPTIONS.map((maType) => (
              <option key={maType} value={maType}>
                {maType}
              </option>
            ))}
          </select>
        </label>
      )}
      {isFundamental && (
        <p className="indicator-settings-note">
          Fundamental data is not available for crypto symbols.
        </p>
      )}
    </>
  );
}
