import type { Dispatch, SetStateAction } from 'react';

import type { HeaderPanelKey } from '@/features/chart/types/rendering';

/**
 * `getLayoutOptionById`'s return, narrowed structurally: the layout summary reads only the
 * label off it, and the full option type lives in `@/features/chart/lib/chart-layout-options`.
 */
interface LayoutSummaryOption {
  label: string;
}

interface TemplateSaveDialogProps {
  templateName: string;
  setTemplateName: Dispatch<SetStateAction<string>>;
  setHeaderPanel: Dispatch<SetStateAction<HeaderPanelKey | null>>;
  confirmIndicatorTemplateSave: () => void;
  closeHeaderOverlays: () => void;
}

interface LayoutSaveDialogProps {
  layoutName: string;
  setLayoutName: Dispatch<SetStateAction<string>>;
  selectedLayout: LayoutSummaryOption;
  paneCount: number;
  /** Only `.length` is read, so the element type stays parked in `ChartWorkspace`. */
  activeIndicators: readonly unknown[];
  activeSymbol: string;
  activeTimeframe: string;
  formatTimeframeLabel: (timeframe: string) => string;
  confirmChartLayoutSave: () => void;
  closeHeaderOverlays: () => void;
}

/**
 * "Save indicator template" — names the current indicator set and hands it to
 * `confirmIndicatorTemplateSave`. Cancel goes back to the templates list rather than closing,
 * which is why it takes `setHeaderPanel` as well as `closeHeaderOverlays`.
 */
export function TemplateSaveDialog({
  templateName,
  setTemplateName,
  setHeaderPanel,
  confirmIndicatorTemplateSave,
  closeHeaderOverlays,
}: TemplateSaveDialogProps) {
  return (
    <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
      <div
        className="header-modal template-save-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Save indicator template"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          <strong>Save indicator template</strong>
          <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
            ×
          </button>
        </div>
        <div className="template-save-body">
          <label className="header-panel-field">
            <span>Template name</span>
            <input autoFocus value={templateName} onChange={(event) => setTemplateName(event.target.value)} />
          </label>
        </div>
        <div className="settings-footer">
          <button type="button" onClick={() => setHeaderPanel('templates')}>
            Cancel
          </button>
          <button type="button" className="settings-ok" onClick={confirmIndicatorTemplateSave}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * "Save chart layout" — names the current workspace and summarises what the snapshot will
 * carry (grid, pane count, indicator count, active symbol and timeframe) before saving it.
 */
export function LayoutSaveDialog({
  layoutName,
  setLayoutName,
  selectedLayout,
  paneCount,
  activeIndicators,
  activeSymbol,
  activeTimeframe,
  formatTimeframeLabel,
  confirmChartLayoutSave,
  closeHeaderOverlays,
}: LayoutSaveDialogProps) {
  return (
    <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
      <div
        className="header-modal template-save-dialog layout-save-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Save chart layout"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          <strong>Save chart layout</strong>
          <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
            ×
          </button>
        </div>
        <div className="template-save-body layout-save-body">
          <label className="header-panel-field">
            <span>Layout name</span>
            <input autoFocus value={layoutName} onChange={(event) => setLayoutName(event.target.value)} />
          </label>
          <div className="layout-save-summary" aria-label="Saved layout contents">
            <span>
              <strong>{selectedLayout.label}</strong>
              <small>{paneCount} chart panes</small>
            </span>
            <span>
              <strong>{activeIndicators.length}</strong>
              <small>Indicators</small>
            </span>
            <span>
              <strong>{activeSymbol}</strong>
              <small>{formatTimeframeLabel(activeTimeframe)} active pane</small>
            </span>
          </div>
          <span className="header-panel-status">
            Saves symbols, intervals, layout grid, indicators, settings, and current view ranges.
          </span>
        </div>
        <div className="settings-footer">
          <button type="button" onClick={closeHeaderOverlays}>
            Cancel
          </button>
          <button type="button" className="settings-ok" onClick={confirmChartLayoutSave}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
