import type { ActiveIndicator } from '@/lib/indicators';
import { isSessionVolumeProfileTimeframe } from '@/lib/sessionVolumeProfile';
import type { SharedProScriptIndicator } from '@/lib/sharedIndicators';

import { CHART_STYLE_OPTIONS } from '../data/chart-style-options';
import { stripExchangePrefix } from '../lib/symbol-venue';
import type { ChartStyle } from '../state/chart-workspace-store';
import type { SymbolSearchOption } from '../types/market';
import type { HeaderPanelKey } from '../types/rendering';
import { HeaderIcon } from './header-icon';
import { IndicatorsDropdown } from './indicators-dropdown';
import { SymbolLogo } from './symbol-logo';
import { ToolbarDropdown, type MenuKey, type MenuOption } from './toolbar-dropdown';

interface ChartPrimaryControlsProps {
  headerPanel: HeaderPanelKey | null;
  openSymbolSearch: () => void;
  selectedSymbolOption: SymbolSearchOption;
  activeSymbol: string;
  activeFeedStatus: string;
  timeframeOptions: Array<MenuOption<string>>;
  activeTimeframe: string;
  openMenu: MenuKey | null;
  setOpenMenu: (menu: MenuKey | null) => void;
  updateActiveTimeframe: (timeframe: string) => void;
  openAuthPanel: (mode: 'signup', actionLabel: string) => void;
  chartStyle: ChartStyle;
  setChartStyle: (style: ChartStyle) => void;
  indicatorCount: number;
  isAuthenticated: boolean;
  activeIndicators: ActiveIndicator[];
  addIndicator: (definitionId: string) => void;
  favoriteIndicatorIds: string[];
  toggleIndicatorFavorite: (definitionId: string) => void;
  savedProScriptIndicators: SharedProScriptIndicator[];
  sharedIndicatorCatalogStatus: 'loading' | 'ready' | 'error';
  openIndicatorEditor: () => void;
  addSavedProScriptIndicator: (script: SharedProScriptIndicator) => void;
  editProScriptIndicator: (script: SharedProScriptIndicator) => void;
  deleteProScriptIndicator: (script: SharedProScriptIndicator) => void;
  refreshSharedProScriptIndicators: () => Promise<void>;
}

/**
 * The always-mounted left half of the command bar. State remains in `ChartWorkspace`; this
 * component only binds the existing controls to their parent-owned values and handlers.
 */
export function ChartPrimaryControls({
  headerPanel,
  openSymbolSearch,
  selectedSymbolOption,
  activeSymbol,
  activeFeedStatus,
  timeframeOptions,
  activeTimeframe,
  openMenu,
  setOpenMenu,
  updateActiveTimeframe,
  openAuthPanel,
  chartStyle,
  setChartStyle,
  indicatorCount,
  isAuthenticated,
  activeIndicators,
  addIndicator,
  favoriteIndicatorIds,
  toggleIndicatorFavorite,
  savedProScriptIndicators,
  sharedIndicatorCatalogStatus,
  openIndicatorEditor,
  addSavedProScriptIndicator,
  editProScriptIndicator,
  deleteProScriptIndicator,
  refreshSharedProScriptIndicators,
}: ChartPrimaryControlsProps) {
  return (
    <>
      <div className="toolbar-dropdown symbol-dropdown">
        <button
          type="button"
          className="toolbar-trigger symbol-search-trigger"
          aria-label="Symbol search"
          aria-haspopup="dialog"
          aria-expanded={headerPanel === 'symbolSearch'}
          onClick={openSymbolSearch}
        >
          <SymbolLogo option={selectedSymbolOption} className="symbol-badge" />
          <span className="symbol-trigger-copy">
            <span className="trigger-label">{stripExchangePrefix(activeSymbol)}</span>
            <small>{selectedSymbolOption.exchange}</small>
          </span>
          <span className="symbol-data-switch" aria-hidden="true">
            <HeaderIcon name="caret" />
          </span>
        </button>
      </div>
      <span className={`feed-dot ${activeFeedStatus}`} aria-label={`Feed ${activeFeedStatus}`} role="status" />

      <span className="command-divider" aria-hidden="true" />

      <ToolbarDropdown
        menuKey="timeframe"
        label="Timeframe"
        className="timeframe-dropdown"
        options={timeframeOptions}
        value={activeTimeframe}
        openMenu={openMenu}
        setOpenMenu={setOpenMenu}
        onChange={updateActiveTimeframe}
        onLockedSelect={() => openAuthPanel('signup', 'other timeframes')}
      />

      <ToolbarDropdown
        menuKey="chartStyle"
        label="Chart type"
        align="right"
        className="chart-style-dropdown"
        options={CHART_STYLE_OPTIONS}
        value={chartStyle}
        openMenu={openMenu}
        setOpenMenu={setOpenMenu}
        onChange={setChartStyle}
        getUnavailableReason={(optionValue) =>
          optionValue === 'session-volume-profile' && !isSessionVolumeProfileTimeframe(activeTimeframe)
            ? 'Not available above 1D — a bar spans several sessions'
            : null
        }
        renderIcon={(optionValue) => <span className={`chart-type-glyph ${optionValue}`} aria-hidden="true" />}
      />

      <IndicatorsDropdown
        count={indicatorCount}
        openMenu={openMenu}
        setOpenMenu={setOpenMenu}
        locked={!isAuthenticated}
        onLocked={() => openAuthPanel('signup', 'indicators')}
        activeIndicators={activeIndicators}
        onAddIndicator={addIndicator}
        favoriteIndicatorIds={favoriteIndicatorIds}
        onToggleFavorite={toggleIndicatorFavorite}
        savedProScriptIndicators={savedProScriptIndicators}
        sharedCatalogStatus={sharedIndicatorCatalogStatus}
        onCreateIndicator={openIndicatorEditor}
        onAddProScriptIndicator={addSavedProScriptIndicator}
        onEditProScriptIndicator={editProScriptIndicator}
        onDeleteProScriptIndicator={deleteProScriptIndicator}
        onRefreshProScriptIndicators={() => {
          void refreshSharedProScriptIndicators();
        }}
      />
    </>
  );
}
