import type { RefObject } from 'react';
import { LAYOUT_GROUPS, type LayoutSyncKey } from '../lib/chart-layout-options';
import type { HeaderPanelKey } from '../types/rendering';
import { HeaderIcon } from './header-icon';
import { LayoutOptionIcon } from './layout-option-icon';

const LAYOUT_SYNC_LABELS: Record<LayoutSyncKey, string> = {
  symbol: 'Symbol',
  interval: 'Interval',
  crosshair: 'Crosshair',
  time: 'Time',
  dateRange: 'Date range',
};
const LAYOUT_SYNC_HINTS: Record<LayoutSyncKey, string> = {
  symbol: 'Symbol changes on all charts within the layout',
  interval: 'Interval changes on all charts within the layout',
  crosshair: 'Crosshair is synced across all charts within the layout',
  time: 'When a chart is clicked, all charts within the layout display the same point of time',
  dateRange: 'Date range changes on all charts within the layout',
};

const PUBLISH_OPTIONS = [
  {
    label: 'Publish idea',
    description: 'Share your next big trade',
  },
  {
    label: 'Record video idea',
    description: 'Create market-moving videos',
  },
  {
    label: 'Speak your mind',
    description: 'Write public notes about your favorite symbols',
  },
];

interface SavedLayoutSummary {
  id: string;
  name: string;
}

interface ChartAccountControlsProps<Layout extends SavedLayoutSummary> {
  isAuthenticated: boolean;
  headerPanel: HeaderPanelKey | null;
  toggleHeaderPanel: (
    panel: 'layout' | 'manageLayouts' | 'settings' | 'snapshot' | 'trade' | 'publish'
  ) => void;
  selectedLayoutId: string;
  setSelectedLayoutId: (layoutId: string) => void;
  setHeaderPanel: (panel: null) => void;
  layoutSync: Readonly<Record<LayoutSyncKey, boolean>>;
  updateLayoutSync: (key: LayoutSyncKey, checked: boolean) => void;
  openSaveLayoutDialog: (nameOverride?: string, targetLayoutId?: string | null) => void;
  activeSavedLayout: Layout | null;
  savedChartLayouts: Layout[];
  copyCurrentChartLayout: () => void;
  layoutAutosave: boolean;
  setLayoutAutosave: (update: boolean | ((current: boolean) => boolean)) => void;
  layoutSaveStatus: string;
  canImportBrowserLayouts: boolean;
  onBrowserLayoutsImport: () => void;
  canRetryLayoutSync: boolean;
  onLayoutSyncRetry: () => void;
  activeSavedLayoutId: string | null;
  applySavedChartLayout: (layout: Layout) => void;
  formatSavedLayoutMetadata: (layout: Layout) => string;
  removeSavedChartLayout: (layoutId: string) => void;
  openQuickSearch: () => void;
  mobileMoreActionsButtonRef: RefObject<HTMLButtonElement | null>;
  toggleFullscreen: () => void;
  downloadChartSnapshot: () => void;
  copySnapshotImage: () => void;
  copySnapshotLink: () => Promise<void>;
  openSnapshotInNewTab: () => void;
  snapshotStatus: string;
  closeHeaderOverlays: () => void;
  authUserLabel: string;
  handleSignOut: () => Promise<void>;
  openAuthPanel: (mode: 'login' | 'signup') => void;
}

/** Layout, snapshot, publishing, and account actions on the right side of the command bar. */
export function ChartAccountControls<Layout extends SavedLayoutSummary>({
  isAuthenticated,
  headerPanel,
  toggleHeaderPanel,
  selectedLayoutId,
  setSelectedLayoutId,
  setHeaderPanel,
  layoutSync,
  updateLayoutSync,
  openSaveLayoutDialog,
  activeSavedLayout,
  savedChartLayouts,
  copyCurrentChartLayout,
  layoutAutosave,
  setLayoutAutosave,
  layoutSaveStatus,
  canImportBrowserLayouts,
  onBrowserLayoutsImport,
  canRetryLayoutSync,
  onLayoutSyncRetry,
  activeSavedLayoutId,
  applySavedChartLayout,
  formatSavedLayoutMetadata,
  removeSavedChartLayout,
  openQuickSearch,
  mobileMoreActionsButtonRef,
  toggleFullscreen,
  downloadChartSnapshot,
  copySnapshotImage,
  copySnapshotLink,
  openSnapshotInNewTab,
  snapshotStatus,
  closeHeaderOverlays,
  authUserLabel,
  handleSignOut,
  openAuthPanel,
}: ChartAccountControlsProps<Layout>) {
  return (
    <>
      {isAuthenticated ? (
        <div className="header-right-cluster" aria-label="TradingView desktop header controls">
        <button
          ref={mobileMoreActionsButtonRef}
          type="button"
          className="tool-toggle icon-tool mobile-more-command"
          aria-label="More chart actions"
          title="More chart actions"
          data-active={headerPanel === 'quickSearch'}
          onClick={openQuickSearch}
        >
          <span className="more-actions-glyph" aria-hidden="true">•••</span>
        </button>
        <div
          className="header-tool-wrapper"
          data-responsive-panel-open={headerPanel === 'layout' ? 'true' : undefined}
        >
          <button
            type="button"
            className="tool-toggle icon-tool"
            aria-label="Layout setup"
            title="Layout setup"
            data-active={headerPanel === 'layout'}
            onClick={() => toggleHeaderPanel('layout')}
          >
            <HeaderIcon name="layout" />
          </button>
          {headerPanel === 'layout' && (
            <div className="header-panel layout-panel" role="menu" aria-label="Layout setup">
              <div className="layout-matrix" aria-label="Layout variants">
                {LAYOUT_GROUPS.map((group) => (
                  <div key={group.count} className="layout-option-row">
                    <span className="layout-option-count">{group.count}</span>
                    <div className="layout-option-list">
                      {group.options.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          className="layout-option-button"
                          role="menuitemradio"
                          aria-label={option.label}
                          aria-checked={selectedLayoutId === option.id}
                          data-active={selectedLayoutId === option.id}
                          onClick={() => {
                            setSelectedLayoutId(option.id);
                            setHeaderPanel(null);
                          }}
                        >
                          <LayoutOptionIcon option={option} />
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <span className="header-panel-label layout-sync-heading">Sync in layout</span>
              {Object.entries(LAYOUT_SYNC_LABELS).map(([key, label]) => (
                <label key={key} className="layout-sync-row" title={LAYOUT_SYNC_HINTS[key as LayoutSyncKey]}>
                  <span className="layout-sync-name">
                    {label}
                    <svg className="layout-sync-info" viewBox="0 0 18 18" width={15} height={15} aria-hidden="true">
                      <path
                        fill="currentColor"
                        d="M9 17A8 8 0 1 0 9 1a8 8 0 0 0 0 16Zm1-12a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM8.5 9.5H7V8h3v6H8.5V9.5Z"
                      />
                    </svg>
                  </span>
                  <input
                    className="layout-sync-input"
                    type="checkbox"
                    checked={layoutSync[key as LayoutSyncKey]}
                    onChange={(event) => updateLayoutSync(key as LayoutSyncKey, event.target.checked)}
                  />
                  <span className="layout-sync-switch" aria-hidden="true" />
                </label>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          className="tool-toggle tv-save-button"
          aria-label="Save all charts for all symbols and intervals on your layout"
          title="Save all charts for all symbols and intervals on your layout"
          data-active={headerPanel === 'save'}
          onClick={() => openSaveLayoutDialog()}
        >
          <span>Save</span>
        </button>
        <div
          className="header-tool-wrapper"
          data-responsive-panel-open={headerPanel === 'manageLayouts' ? 'true' : undefined}
        >
          <button
            type="button"
            className="tool-toggle tv-save-menu-button"
            aria-label="Manage layouts"
            title="Manage layouts"
            data-active={headerPanel === 'manageLayouts'}
            onClick={() => toggleHeaderPanel('manageLayouts')}
          >
            <HeaderIcon name="caret" />
          </button>
          {headerPanel === 'manageLayouts' && (
            <div className="header-panel manage-layouts-panel" role="menu" aria-label="Manage layouts">
              <strong>Manage layouts</strong>
              <button type="button" className="header-menu-row stacked" role="menuitem" onClick={() => openSaveLayoutDialog()}>
                <span>Save all charts...</span>
                <small>{activeSavedLayout ? activeSavedLayout.name : 'Create a saved layout snapshot'}</small>
              </button>
              <button
                type="button"
                className="header-menu-row stacked"
                role="menuitem"
                onClick={() => openSaveLayoutDialog(`Chart layout ${savedChartLayouts.length + 1}`, null)}
              >
                <span>Create new layout...</span>
                <small>Save current panes as a separate layout</small>
              </button>
              <button type="button" className="header-menu-row" role="menuitem" onClick={copyCurrentChartLayout}>
                <span>Make a copy...</span>
                <small>Duplicate current setup</small>
              </button>
              <button type="button" className="header-menu-row" role="menuitem" onClick={() => openSaveLayoutDialog()}>
                Rename...
              </button>
              <button
                type="button"
                className="header-menu-row"
                role="menuitemcheckbox"
                aria-checked={layoutAutosave}
                onClick={() => setLayoutAutosave((current) => !current)}
              >
                <span>Auto-save</span>
                <small>{layoutAutosave ? 'On' : 'Off'}</small>
              </button>
              {layoutSaveStatus && <span className="header-panel-status">{layoutSaveStatus}</span>}
              {canRetryLayoutSync && (
                <button
                  type="button"
                  className="header-menu-row"
                  role="menuitem"
                  onClick={onLayoutSyncRetry}
                >
                  Retry sync
                </button>
              )}
              {canImportBrowserLayouts && (
                <button
                  type="button"
                  className="header-menu-row stacked"
                  role="menuitem"
                  onClick={onBrowserLayoutsImport}
                >
                  <span>Import browser layouts</span>
                  <small>Copy layouts saved in this browser to this account</small>
                </button>
              )}
              <span className="header-panel-label saved-layouts-heading">RECENTLY USED</span>
              {savedChartLayouts.length === 0 ? (
                <span className="header-panel-empty">No saved layouts</span>
              ) : (
                savedChartLayouts.map((layout) => (
                  <div key={layout.id} className="template-menu-row saved-layout-row" data-active={layout.id === activeSavedLayoutId}>
                    <button type="button" role="menuitem" onClick={() => applySavedChartLayout(layout)}>
                      <strong>{layout.name}</strong>
                      <small>{formatSavedLayoutMetadata(layout)}</small>
                    </button>
                    <button
                      type="button"
                      className="template-remove"
                      aria-label={`Remove ${layout.name}`}
                      onClick={() => removeSavedChartLayout(layout.id)}
                    >
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className="tool-toggle icon-tool"
          aria-label="Quick search"
          title="Quick search"
          data-active={headerPanel === 'quickSearch'}
          onClick={openQuickSearch}
        >
          <HeaderIcon name="search" />
        </button>
        <button
          type="button"
          className="tool-toggle icon-tool"
          aria-label="Settings"
          title="Settings"
          data-active={headerPanel === 'settings'}
          onClick={() => toggleHeaderPanel('settings')}
        >
          <HeaderIcon name="settings" />
        </button>
        <button
          type="button"
          className="tool-toggle icon-tool"
          aria-label="Fullscreen mode"
          title="Fullscreen mode"
          onClick={toggleFullscreen}
        >
          <HeaderIcon name="fullscreen" />
        </button>
        <div
          className="header-tool-wrapper"
          data-responsive-panel-open={headerPanel === 'snapshot' ? 'true' : undefined}
        >
          <button
            type="button"
            className="tool-toggle icon-tool"
            aria-label="Take a snapshot"
            title="Take a snapshot"
            data-active={headerPanel === 'snapshot'}
            onClick={() => toggleHeaderPanel('snapshot')}
          >
            <HeaderIcon name="snapshot" />
          </button>
          {headerPanel === 'snapshot' && (
            <div className="header-panel snapshot-panel" role="menu" aria-label="Chart snapshot">
              <strong>Chart snapshot</strong>
              <button type="button" className="header-menu-row" role="menuitem" onClick={downloadChartSnapshot}>
                <span>Download image</span>
                <small>⌥ ⌘ S</small>
              </button>
              <button type="button" className="header-menu-row" role="menuitem" onClick={copySnapshotImage}>
                <span>Copy image</span>
                <small>⇧ ⌘ S</small>
              </button>
              <button type="button" className="header-menu-row" role="menuitem" onClick={() => void copySnapshotLink()}>
                <span>Copy link</span>
                <small>⌥ S</small>
              </button>
              <button type="button" className="header-menu-row" role="menuitem" onClick={openSnapshotInNewTab}>
                Open in new tab
              </button>
              <button type="button" className="header-menu-row" role="menuitem" onClick={() => void copySnapshotLink()}>
                Tweet image
              </button>
              {snapshotStatus && <span className="header-panel-status">{snapshotStatus}</span>}
            </div>
          )}
        </div>
        <button
          type="button"
          className="tool-toggle tv-trade-button"
          aria-label="Trade"
          title="Trade"
          data-active={headerPanel === 'trade'}
          onClick={() => toggleHeaderPanel('trade')}
        >
          <span>Trade</span>
        </button>
        <div
          className="header-tool-wrapper"
          data-responsive-panel-open={headerPanel === 'publish' ? 'true' : undefined}
        >
          <button
            type="button"
            className="tool-toggle tv-publish-button"
            aria-label="Share your idea with the trade community"
            title="Share your idea with the trade community"
            data-active={headerPanel === 'publish'}
            onClick={() => toggleHeaderPanel('publish')}
          >
            <span>Publish</span>
          </button>
          {headerPanel === 'publish' && (
            <div className="header-panel publish-panel" role="menu" aria-label="Share your idea with the trade community">
              {PUBLISH_OPTIONS.map((option) => (
                <button key={option.label} type="button" className="header-menu-row stacked" role="menuitem" onClick={closeHeaderOverlays}>
                  <span>{option.label}</span>
                  <small>{option.description}</small>
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          className="tool-toggle tv-account-button"
          aria-label={`Signed in as ${authUserLabel}. Sign out`}
          title="Sign out"
          onClick={() => void handleSignOut()}
        >
          <span>{authUserLabel}</span>
        </button>
      </div>
      ) : (
        <div className="header-right-cluster signed-out-auth-cluster" aria-label="Account actions">
          <button
            type="button"
            className="tool-toggle auth-entry-button"
            aria-label="Log in"
            onClick={() => openAuthPanel('login')}
          >
            <span>Log in</span>
          </button>
          <button
            type="button"
            className="tool-toggle auth-entry-button primary"
            aria-label="Sign up"
            onClick={() => openAuthPanel('signup')}
          >
            <span>Sign up</span>
          </button>
        </div>
      )}
    </>
  );
}
