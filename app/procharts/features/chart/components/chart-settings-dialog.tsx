import { useMemo, type Dispatch, type SetStateAction } from 'react';

import type { ChartStyle, StateUpdate } from '@/features/chart/state/chart-workspace-store';
import { symbolHasExtendedTradingHours } from '@/features/chart/lib/extended-hours';
import type { TradingHours } from '@/lib/trading-hours';
import type { SymbolSearchOption } from '@/features/chart/types/market';
import type {
  ChartSettingsState,
  PriceScaleAppearance,
  PriceScaleAppearanceToggle,
  SettingsTab,
  ThemeName,
} from '@/features/chart/types/rendering';

import { buildChartTimezoneOptions } from '../lib/timezones';
import { CHART_STYLE_OPTIONS } from '../data/chart-style-options';
import { LAST_PRICE_LINE_WIDTHS } from '../data/price-scale-options';
import { PALETTES } from '../lib/palettes';

const SESSION_UNAVAILABLE_REASON = 'Extended hours are available for US stocks.';

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'symbol', label: 'Symbol' },
  { id: 'status', label: 'Status line' },
  { id: 'scales', label: 'Scales and lines' },
  { id: 'canvas', label: 'Canvas' },
  { id: 'trading', label: 'Trading' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'events', label: 'Events' },
];

interface ChartSettingsDialogProps {
  settingsTab: SettingsTab;
  setSettingsTab: Dispatch<SetStateAction<SettingsTab>>;
  chartSettings: ChartSettingsState;
  updateChartSetting: (key: keyof ChartSettingsState, checked: boolean) => void;
  /** Display time-zone preference — an IANA id, or the `exchange` sentinel. */
  chartTimezone: string;
  updateChartTimezone: (timezone: string) => void;
  /** The charted symbol's exchange clock, which the `Exchange` row resolves to. */
  exchangeTimeZone: string;
  chartStyle: ChartStyle;
  setChartStyle: (update: StateUpdate<ChartStyle>) => void;
  theme: ThemeName;
  setTheme: Dispatch<SetStateAction<ThemeName>>;
  activeSymbol: string;
  symbolSearchOptions: SymbolSearchOption[];
  formatSymbol: (symbol: string, options?: readonly SymbolSearchOption[]) => string;
  /** Rendered as text only, so the `FeedStatus` union stays parked in `ChartWorkspace`. */
  activeFeedStatus: string;
  /** Structurally narrowed from `ChartPaneState`: the dialog reads these fields off it. */
  activePane: {
    priceScaleAppearance: PriceScaleAppearance;
    symbol: string;
    tradingHours: TradingHours;
  };
  activePaneIndex: number;
  setPaneTradingHours: (paneIndex: number, tradingHours: TradingHours) => void;
  setPriceScaleAppearanceValue: (
    paneIndex: number,
    key: PriceScaleAppearanceToggle,
    checked: boolean,
  ) => void;
  setLastPriceLineStyle: (
    paneIndex: number,
    patch: Partial<Pick<PriceScaleAppearance, 'lastPriceLineColor' | 'lastPriceLineWidth'>>,
  ) => void;
  closeHeaderOverlays: () => void;
}

/**
 * The chart settings modal: its seven tabs and every panel behind them — symbol styling,
 * the status line, scales and lines, canvas theme and the trading/alerts/events toggles.
 * State stays in `ChartWorkspace` and the setters arrive as props, so a toggle here still
 * re-renders the workspace and the render loop's "any render marks dirty" catch-all keeps
 * firing.
 */
export function ChartSettingsDialog({
  settingsTab,
  setSettingsTab,
  chartSettings,
  updateChartSetting,
  chartTimezone,
  updateChartTimezone,
  exchangeTimeZone,
  chartStyle,
  setChartStyle,
  theme,
  setTheme,
  activeSymbol,
  symbolSearchOptions,
  formatSymbol,
  activeFeedStatus,
  activePane,
  activePaneIndex,
  setPaneTradingHours,
  setPriceScaleAppearanceValue,
  setLastPriceLineStyle,
  closeHeaderOverlays,
}: ChartSettingsDialogProps) {
  const activePaneHasExtendedHours = symbolHasExtendedTradingHours(activePane.symbol);
  // Offsets are read when the dialog mounts rather than at module load, so a tab left open
  // across a DST changeover relabels its rows the next time Settings is opened.
  const timezoneOptions = useMemo(
    () => buildChartTimezoneOptions(Date.now(), exchangeTimeZone),
    [exchangeTimeZone],
  );

  // The colour and thickness rows hang off the Price line checkbox, which itself hangs off
  // the all-panes master. They disable rather than disappear, and say which switch would
  // bring them back — hiding them would make a toggle look like it deleted a feature.
  const { lastPriceLineColor, showLastPriceLine } = activePane.priceScaleAppearance;
  const priceLineEnabled = chartSettings.showCurrentPriceLine && showLastPriceLine;
  const priceLineNote = !chartSettings.showCurrentPriceLine
    ? 'current-price-display-master-note'
    : !showLastPriceLine
      ? 'price-line-style-note'
      : undefined;
  // `null` means "follow the candle". The well still has to show *a* colour, and the bull
  // green is the one the line wears on an up bar — identical in both themes, so the swatch
  // does not change meaning when the canvas does.
  const resolvedLastPriceLineColor = lastPriceLineColor ?? PALETTES[theme].green;

  return (
    <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
      <div
        className="header-modal settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          <strong>Settings</strong>
          <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
            ×
          </button>
        </div>
        <div className="settings-body">
          <div className="settings-tabs" role="tablist" aria-label="Settings sections">
            {SETTINGS_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={settingsTab === tab.id}
                data-active={settingsTab === tab.id}
                onClick={() => setSettingsTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="settings-content">
            {settingsTab === 'symbol' && (
              <>
                <strong>Symbol</strong>
                <span className="settings-current-symbol">{formatSymbol(activeSymbol, symbolSearchOptions)}</span>
                <div className="settings-segmented settings-segmented--wrap" aria-label="Chart type">
                  {CHART_STYLE_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      data-active={chartStyle === option.value}
                      onClick={() => setChartStyle(option.value)}
                    >
                      {option.shortLabel || option.label}
                    </button>
                  ))}
                </div>
                <div className="settings-static-list" aria-label="Symbol visual settings">
                  <span className="setting-row static-setting">
                    <span>Color bars based on previous close</span>
                    <small>On</small>
                  </span>
                  <span className="setting-row static-setting">
                    <span>Body</span>
                    <small>Up / Down</small>
                  </span>
                  <span className="setting-row static-setting">
                    <span>Borders</span>
                    <small>Visible</small>
                  </span>
                  <span className="setting-row static-setting">
                    <span>Wick</span>
                    <small>Visible</small>
                  </span>
                  <span className="setting-row static-setting">
                    <span>Data modification</span>
                    <small>Off</small>
                  </span>
                  {/* The active pane's session. It stays enabled on 1D and longer, where the
                      choice applies again on an intraday timeframe, and disables only for a
                      symbol that has no extended hours. */}
                  <label
                    className="setting-row static-setting"
                    data-disabled={!activePaneHasExtendedHours}
                    title={activePaneHasExtendedHours ? undefined : SESSION_UNAVAILABLE_REASON}
                  >
                    <span>Session</span>
                    <select
                      className="setting-select"
                      disabled={!activePaneHasExtendedHours}
                      aria-describedby={
                        activePaneHasExtendedHours ? undefined : 'session-unavailable-note'
                      }
                      value={activePaneHasExtendedHours ? activePane.tradingHours : 'regular'}
                      onChange={(event) =>
                        setPaneTradingHours(activePaneIndex, event.target.value as TradingHours)
                      }
                    >
                      <option value="regular">Regular</option>
                      <option value="extended">Extended</option>
                    </select>
                  </label>
                  <span id="session-unavailable-note" className="sr-only">
                    {SESSION_UNAVAILABLE_REASON}
                  </span>
                  <span className="setting-row static-setting">
                    <span>Precision</span>
                    <small>Default</small>
                  </span>
                  <label className="setting-row static-setting">
                    <span>Timezone</span>
                    <select
                      className="setting-select"
                      value={chartTimezone}
                      onChange={(event) => updateChartTimezone(event.target.value)}
                    >
                      {timezoneOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="setting-row static-setting">
                    <span>Template</span>
                    <small>Default</small>
                  </span>
                </div>
              </>
            )}
            {settingsTab === 'status' && (
              <>
                <strong>Status line</strong>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showSymbolTitle}
                    onChange={(event) => updateChartSetting('showSymbolTitle', event.target.checked)}
                  />
                  <span>Symbol title</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showStatusLine}
                    onChange={(event) => updateChartSetting('showStatusLine', event.target.checked)}
                  />
                  <span>Chart values</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showBarChangeValues}
                    onChange={(event) => updateChartSetting('showBarChangeValues', event.target.checked)}
                  />
                  <span>Bar change values</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showVolumeValue}
                    onChange={(event) => updateChartSetting('showVolumeValue', event.target.checked)}
                  />
                  <span>Volume</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showLastDayChange}
                    onChange={(event) => updateChartSetting('showLastDayChange', event.target.checked)}
                  />
                  <span>Last day change values</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showChartLogo}
                    onChange={(event) => updateChartSetting('showChartLogo', event.target.checked)}
                  />
                  <span>Show chart logo</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showIndicatorLegendTitles}
                    onChange={(event) => updateChartSetting('showIndicatorLegendTitles', event.target.checked)}
                  />
                  <span>Indicator titles</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showIndicatorLegendInputs}
                    onChange={(event) => updateChartSetting('showIndicatorLegendInputs', event.target.checked)}
                  />
                  <span>Indicator inputs</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showIndicatorLegend}
                    onChange={(event) => updateChartSetting('showIndicatorLegend', event.target.checked)}
                  />
                  <span>Indicator values</span>
                </label>
              </>
            )}
            {settingsTab === 'scales' && (
              <>
                <strong>Scales and lines</strong>
                <span id="current-price-display-master-note" className="sr-only">
                  Enable Current price display for the active pane's last-price label,
                  price line, and countdown controls.
                </span>
                <span id="current-price-countdown-note" className="sr-only">
                  Enable Symbol last price label to show the countdown.
                </span>
                <span id="price-line-style-note" className="sr-only">
                  Enable Price line to set its color and thickness.
                </span>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showGridLines}
                    onChange={(event) => updateChartSetting('showGridLines', event.target.checked)}
                  />
                  <span>Grid lines</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showCurrentPriceLine}
                    onChange={(event) => updateChartSetting('showCurrentPriceLine', event.target.checked)}
                  />
                  <span>Current price display (all panes)</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={activePane.priceScaleAppearance.showLastPriceLabel}
                    disabled={!chartSettings.showCurrentPriceLine}
                    aria-describedby={
                      !chartSettings.showCurrentPriceLine
                        ? 'current-price-display-master-note'
                        : undefined
                    }
                    onChange={(event) =>
                      setPriceScaleAppearanceValue(
                        activePaneIndex,
                        'showLastPriceLabel',
                        event.target.checked
                      )
                    }
                  />
                  <span>Symbol last price label</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={activePane.priceScaleAppearance.showLastPriceLine}
                    disabled={!chartSettings.showCurrentPriceLine}
                    aria-describedby={
                      !chartSettings.showCurrentPriceLine
                        ? 'current-price-display-master-note'
                        : undefined
                    }
                    onChange={(event) =>
                      setPriceScaleAppearanceValue(
                        activePaneIndex,
                        'showLastPriceLine',
                        event.target.checked
                      )
                    }
                  />
                  <span>Price line</span>
                </label>
                <label className="setting-row static-setting" data-disabled={!priceLineEnabled}>
                  <span>Price line color</span>
                  <span className="setting-inline-controls">
                    <select
                      className="setting-select"
                      aria-label="Price line color mode"
                      disabled={!priceLineEnabled}
                      aria-describedby={priceLineNote}
                      value={lastPriceLineColor === null ? 'auto' : 'custom'}
                      onChange={(event) =>
                        setLastPriceLineStyle(activePaneIndex, {
                          lastPriceLineColor:
                            event.target.value === 'auto' ? null : resolvedLastPriceLineColor,
                        })
                      }
                    >
                      <option value="auto">Follow candle</option>
                      <option value="custom">Custom</option>
                    </select>
                    {/* Never disabled by the mode: picking a colour IS choosing custom, so
                        the well flips the select rather than demanding it first. */}
                    <span className="setting-color-swatch">
                      <input
                        type="color"
                        aria-label="Price line color"
                        disabled={!priceLineEnabled}
                        value={resolvedLastPriceLineColor}
                        onChange={(event) =>
                          setLastPriceLineStyle(activePaneIndex, {
                            lastPriceLineColor: event.target.value,
                          })
                        }
                      />
                      <span
                        style={{ backgroundColor: resolvedLastPriceLineColor }}
                        aria-hidden="true"
                      />
                    </span>
                  </span>
                </label>
                <label className="setting-row static-setting" data-disabled={!priceLineEnabled}>
                  <span>Price line thickness</span>
                  <select
                    className="setting-select"
                    disabled={!priceLineEnabled}
                    aria-describedby={priceLineNote}
                    value={activePane.priceScaleAppearance.lastPriceLineWidth}
                    onChange={(event) =>
                      setLastPriceLineStyle(activePaneIndex, {
                        lastPriceLineWidth: Number(event.target.value),
                      })
                    }
                  >
                    {LAST_PRICE_LINE_WIDTHS.map((width) => (
                      <option key={width} value={width}>
                        {width}px
                      </option>
                    ))}
                  </select>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={activePane.priceScaleAppearance.showCountdown}
                    disabled={
                      !chartSettings.showCurrentPriceLine ||
                      !activePane.priceScaleAppearance.showLastPriceLabel
                    }
                    aria-describedby={
                      !chartSettings.showCurrentPriceLine
                        ? 'current-price-display-master-note'
                        : !activePane.priceScaleAppearance.showLastPriceLabel
                          ? 'current-price-countdown-note'
                          : undefined
                    }
                    onChange={(event) =>
                      setPriceScaleAppearanceValue(
                        activePaneIndex,
                        'showCountdown',
                        event.target.checked
                      )
                    }
                  />
                  <span>Countdown to bar close</span>
                </label>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showCrosshair}
                    onChange={(event) => updateChartSetting('showCrosshair', event.target.checked)}
                  />
                  <span>Crosshair labels</span>
                </label>
              </>
            )}
            {settingsTab === 'canvas' && (
              <>
                <strong>Canvas</strong>
                <div className="settings-segmented" aria-label="Theme">
                  <button type="button" data-active={theme === 'dark'} onClick={() => setTheme('dark')}>
                    Dark
                  </button>
                  <button type="button" data-active={theme === 'light'} onClick={() => setTheme('light')}>
                    Light
                  </button>
                </div>
              </>
            )}
            {settingsTab === 'trading' && (
              <>
                <strong>Trading</strong>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showVolumePane}
                    onChange={(event) => updateChartSetting('showVolumePane', event.target.checked)}
                  />
                  <span>Volume on chart</span>
                </label>
              </>
            )}
            {settingsTab === 'alerts' && (
              <>
                <strong>Alerts</strong>
                <span className="settings-current-symbol">Feed {activeFeedStatus}</span>
              </>
            )}
            {settingsTab === 'events' && (
              <>
                <strong>Events</strong>
                <label className="setting-row">
                  <input
                    type="checkbox"
                    checked={chartSettings.showEarnings}
                    onChange={(event) => updateChartSetting('showEarnings', event.target.checked)}
                  />
                  <span>Earnings</span>
                </label>
              </>
            )}
          </div>
        </div>
        <div className="settings-footer">
          <button type="button" onClick={closeHeaderOverlays}>
            Cancel
          </button>
          <button type="button" className="settings-ok" onClick={closeHeaderOverlays}>
            Ok
          </button>
        </div>
      </div>
    </div>
  );
}
