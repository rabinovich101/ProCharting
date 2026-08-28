import type { HeaderPanelKey } from '../types/rendering';
import { HeaderIcon } from './header-icon';

interface IndicatorTemplateSummary {
  id: string;
  name: string;
  createdAt: number;
}

interface AuthenticatedChartCommandsProps<Template extends IndicatorTemplateSummary> {
  headerPanel: HeaderPanelKey | null;
  toggleHeaderPanel: (panel: 'templates') => void;
  onCreateAlert: () => void;
  setHeaderPanel: (panel: 'templateSave' | 'templateOpen') => void;
  indicatorTemplates: Template[];
  applyIndicatorTemplate: (template: Template) => void;
  removeIndicatorTemplate: (id: string) => void;
  /** Read only for its active/inactive state; replay data stays private to the workspace. */
  replay: object | null;
  requestCloseReplay: () => void;
  openReplay: () => void;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  undo: () => void;
  redo: () => void;
}

/** Account-only template, alert, replay and history commands in the center of the header. */
export function AuthenticatedChartCommands<Template extends IndicatorTemplateSummary>({
  headerPanel,
  toggleHeaderPanel,
  onCreateAlert,
  setHeaderPanel,
  indicatorTemplates,
  applyIndicatorTemplate,
  removeIndicatorTemplate,
  replay,
  requestCloseReplay,
  openReplay,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  undo,
  redo,
}: AuthenticatedChartCommandsProps<Template>) {
  const undoAccessibleLabel = undoLabel ? `Undo ${undoLabel}` : 'Undo';
  const redoAccessibleLabel = redoLabel ? `Redo ${redoLabel}` : 'Redo';

  return (
    <>
      <div
        className="header-tool-wrapper desktop-header-command"
        data-responsive-panel-open={
          headerPanel === 'templates' || headerPanel === 'templateOpen' ? 'true' : undefined
        }
      >
        <button
          type="button"
          className="tool-toggle icon-tool"
          aria-label="Indicator templates"
          title="Indicator templates"
          data-active={headerPanel === 'templates' || headerPanel === 'templateSave' || headerPanel === 'templateOpen'}
          onClick={() => toggleHeaderPanel('templates')}
        >
          <HeaderIcon name="templates" />
        </button>
        {headerPanel === 'templates' && (
          <div className="header-panel templates-panel" role="menu" aria-label="Indicator templates">
            <strong>Indicator templates</strong>
            <button type="button" className="header-menu-row" role="menuitem" onClick={() => setHeaderPanel('templateSave')}>
              Save indicator template...
            </button>
            <button type="button" className="header-menu-row" role="menuitem" onClick={() => setHeaderPanel('templateOpen')}>
              Open template...
            </button>
          </div>
        )}
        {headerPanel === 'templateOpen' && (
          <div className="header-panel templates-panel" role="menu" aria-label="Open indicator template">
            <strong>Open template...</strong>
            {indicatorTemplates.length === 0 ? (
              <span className="header-panel-empty">No saved templates</span>
            ) : (
              indicatorTemplates.map((template) => (
                <div key={template.id} className="template-menu-row">
                  <button type="button" role="menuitem" onClick={() => applyIndicatorTemplate(template)}>
                    <strong>{template.name}</strong>
                    <small>{new Date(template.createdAt).toLocaleDateString()}</small>
                  </button>
                  <button
                    type="button"
                    className="template-remove"
                    aria-label={`Remove ${template.name}`}
                    onClick={() => removeIndicatorTemplate(template.id)}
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
        className="tool-toggle tv-command-with-text desktop-header-command mobile-alert-command"
        aria-label="Create alert"
        title="Create alert"
        aria-haspopup="dialog"
        onClick={onCreateAlert}
      >
        <HeaderIcon name="alert" />
        <span>Alert</span>
      </button>
      <button
        type="button"
        className="tool-toggle tv-command-with-text desktop-header-command"
        aria-label="Bar replay"
        title="Bar replay"
        data-active={replay !== null}
        data-replay-toggle="true"
        onClick={() => (replay ? requestCloseReplay() : openReplay())}
      >
        <HeaderIcon name="replay" />
        <span>Replay</span>
      </button>
      <div
        className="chart-history-controls desktop-header-command"
        role="group"
        aria-label="Chart history"
      >
        <button
          type="button"
          className="tool-toggle icon-tool chart-history-control"
          aria-label={undoAccessibleLabel}
          aria-keyshortcuts="Control+Z Meta+Z"
          title={canUndo ? `${undoAccessibleLabel} (Ctrl/Cmd+Z)` : undefined}
          tabIndex={canUndo ? undefined : -1}
          disabled={!canUndo}
          onClick={undo}
        >
          <HeaderIcon name="undo" />
        </button>
        <button
          type="button"
          className="tool-toggle icon-tool chart-history-control"
          aria-label={redoAccessibleLabel}
          aria-keyshortcuts="Control+Y Meta+Y Control+Shift+Z Meta+Shift+Z"
          title={canRedo ? `${redoAccessibleLabel} (Ctrl/Cmd+Y)` : undefined}
          tabIndex={canRedo ? undefined : -1}
          disabled={!canRedo}
          onClick={redo}
        >
          <HeaderIcon name="redo" />
        </button>
      </div>
    </>
  );
}
