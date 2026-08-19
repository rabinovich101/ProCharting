import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { ChevronDown, X } from 'lucide-react';

import type { ActiveIndicator } from '@/lib/indicators';
import {
  DEFAULT_INDICATOR_STYLE_DIALOG_OPTIONS,
  createDefaultIndicatorVisibilityControls,
} from '@/features/chart/lib/indicator-settings-defaults';
import type {
  IndicatorSettingsTab,
  IndicatorStyleDialogOptions,
  IndicatorVisibilityControls,
} from '@/features/chart/types/indicator-settings';

interface IndicatorSettingsDialogProps {
  /** Non-null by construction: the call site keeps the `settingsTargetIndicator &&` guard. */
  settingsTargetIndicator: ActiveIndicator;
  settingsTargetIndicatorName: string;
  indicatorSettingsTab: IndicatorSettingsTab;
  setIndicatorSettingsTab: Dispatch<SetStateAction<IndicatorSettingsTab>>;
  /** `true` commits the edits, `false` restores the snapshot taken when the dialog opened. */
  closeIndicatorSettings: (commit: boolean) => void;
  /** The tab body. A render prop so only the showing tab's fields are built. */
  renderIndicatorSettingsFields: (indicator: ActiveIndicator, tab: IndicatorSettingsTab) => ReactNode;
  resetIndicatorSettings: (indicatorId: string) => void;
  setIndicatorVisibilityControls: Dispatch<SetStateAction<IndicatorVisibilityControls>>;
  setIndicatorStyleDialogOptions: Dispatch<SetStateAction<IndicatorStyleDialogOptions>>;
  setIndicatorStyleRowsEnabled: Dispatch<SetStateAction<Record<string, boolean>>>;
}

/**
 * The indicator settings modal: its three tabs, the tab body (a render prop), the Defaults
 * button and the Cancel/Ok footer. State stays in `ChartWorkspace` and the setters arrive as
 * props, so an edit here still re-renders the workspace and the render loop's "any render
 * marks dirty" catch-all keeps firing.
 */
export function IndicatorSettingsDialog({
  settingsTargetIndicator,
  settingsTargetIndicatorName,
  indicatorSettingsTab,
  setIndicatorSettingsTab,
  closeIndicatorSettings,
  renderIndicatorSettingsFields,
  resetIndicatorSettings,
  setIndicatorVisibilityControls,
  setIndicatorStyleDialogOptions,
  setIndicatorStyleRowsEnabled,
}: IndicatorSettingsDialogProps) {
  return (
    <div
      className="header-modal-backdrop indicator-settings-backdrop"
      onMouseDown={() => closeIndicatorSettings(false)}
    >
      <div
        className="header-modal indicator-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="indicator-settings-title"
        data-tab={indicatorSettingsTab}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title indicator-settings-title-row">
          <strong id="indicator-settings-title">{settingsTargetIndicatorName}</strong>
          <button
            type="button"
            aria-label={`Close ${settingsTargetIndicatorName} settings`}
            onClick={() => closeIndicatorSettings(false)}
          >
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="indicator-settings-tabs" role="tablist" aria-label="Indicator settings sections">
          {(['inputs', 'style', 'visibility'] as IndicatorSettingsTab[]).map((tab) => (
            <button
              type="button"
              role="tab"
              id={`indicator-settings-${tab}-tab`}
              aria-controls={`indicator-settings-${tab}-panel`}
              aria-selected={indicatorSettingsTab === tab}
              tabIndex={indicatorSettingsTab === tab ? 0 : -1}
              key={tab}
              onClick={() => setIndicatorSettingsTab(tab)}
            >
              {tab.charAt(0).toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </div>
        <div className="indicator-settings-dialog-body">
          <div
            className="indicator-settings-panel"
            role="tabpanel"
            id={`indicator-settings-${indicatorSettingsTab}-panel`}
            aria-labelledby={`indicator-settings-${indicatorSettingsTab}-tab`}
          >
            {renderIndicatorSettingsFields(settingsTargetIndicator, indicatorSettingsTab)}
          </div>
        </div>
        <div className="settings-footer indicator-settings-footer">
          <button
            type="button"
            className="indicator-defaults-button"
            onClick={() => {
              resetIndicatorSettings(settingsTargetIndicator.id);
              setIndicatorVisibilityControls(createDefaultIndicatorVisibilityControls());
              setIndicatorStyleDialogOptions(DEFAULT_INDICATOR_STYLE_DIALOG_OPTIONS);
              setIndicatorStyleRowsEnabled({});
            }}
          >
            <span>Defaults</span>
            <ChevronDown aria-hidden="true" />
          </button>
          <div className="indicator-settings-footer-actions">
            <button type="button" onClick={() => closeIndicatorSettings(false)}>
              Cancel
            </button>
            <button type="button" className="settings-ok" onClick={() => closeIndicatorSettings(true)}>
              Ok
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
