import type { Dispatch, SetStateAction } from 'react';

import type { ChartStyle, StateUpdate } from '@/features/chart/state/chart-workspace-store';
import type { SymbolSearchOption } from '@/features/chart/types/market';
import type {
  ChartSettingsState,
  PriceScaleAppearance,
  PriceScaleAppearanceToggle,
  SettingsTab,
  ThemeName,
} from '@/features/chart/types/rendering';

import type { MenuOption } from './toolbar-dropdown';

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
  chartStyle: ChartStyle;
  setChartStyle: (update: StateUpdate<ChartStyle>) => void;
  /**
   * The style catalog. It keeps a caller in the command bar's `ToolbarDropdown`, so it
   * could not travel with the dialog; the SCREAMING_CASE prop name is what keeps the
   * moved body verbatim.
   */
  CHART_STYLE_OPTIONS: Array<MenuOption<ChartStyle>>;
  theme: ThemeName;
  setTheme: Dispatch<SetStateAction<ThemeName>>;
  activeSymbol: string;
  symbolSearchOptions: SymbolSearchOption[];
  formatSymbol: (symbol: string, options?: readonly SymbolSearchOption[]) => string;
  /** Rendered as text only, so the `FeedStatus` union stays parked in `ChartWorkspace`. */
  activeFeedStatus: string;
  /** Structurally narrowed from `ChartPaneState`: the dialog reads one field off it. */
  activePane: { priceScaleAppearance: PriceScaleAppearance };
  activePaneIndex: number;
  setPriceScaleAppearanceValue: (
    paneIndex: number,
    key: PriceScaleAppearanceToggle,
    checked: boolean,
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
  chartStyle,
  setChartStyle,
  CHART_STYLE_OPTIONS,
  theme,
  setTheme,
  activeSymbol,
  symbolSearchOptions,
  formatSymbol,
  activeFeedStatus,
  activePane,
  activePaneIndex,
  setPriceScaleAppearanceValue,
  closeHeaderOverlays,
}: ChartSettingsDialogProps) {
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
                  <span className="setting-row static-setting">
                    <span>Precision</span>
                    <small>Default</small>
                  </span>
                  <span className="setting-row static-setting">
                    <span>Timezone</span>
                    <small>UTC</small>
                  </span>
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
                <span className="settings-current-symbol">BTC/USDT spot</span>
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
