import type { HeaderPanelKey } from '../types/rendering';
import { HeaderIcon } from './header-icon';

interface IndicatorTemplateSummary {
  id: string;
  name: string;
  createdAt: number;
}

interface AuthenticatedChartCommandsProps<Template extends IndicatorTemplateSummary> {
  headerPanel: HeaderPanelKey | null;
  toggleHeaderPanel: (panel: 'templates' | 'alert') => void;
  setHeaderPanel: (panel: 'templateSave' | 'templateOpen') => void;
  indicatorTemplates: Template[];
  applyIndicatorTemplate: (template: Template) => void;
  removeIndicatorTemplate: (id: string) => void;
  /** Read only for its active/inactive state; replay data stays private to the workspace. */
  replay: object | null;
  requestCloseReplay: () => void;
  openReplay: () => void;
}

/** Account-only template, alert, replay and history commands in the center of the header. */
export function AuthenticatedChartCommands<Template extends IndicatorTemplateSummary>({
  headerPanel,
  toggleHeaderPanel,
  setHeaderPanel,
  indicatorTemplates,
  applyIndicatorTemplate,
  removeIndicatorTemplate,
  replay,
  requestCloseReplay,
  openReplay,
}: AuthenticatedChartCommandsProps<Template>) {
  return (
    <>
      <div className="header-tool-wrapper desktop-header-command">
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
        className="tool-toggle tv-command-with-text desktop-header-command"
        aria-label="Create alert"
        title="Create alert"
        data-active={headerPanel === 'alert'}
        onClick={() => toggleHeaderPanel('alert')}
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
      <button
        type="button"
        className="tool-toggle icon-tool desktop-header-command"
        aria-label="Undo"
        title="Undo"
        disabled
      >
        <HeaderIcon name="undo" />
      </button>
      <button
        type="button"
        className="tool-toggle icon-tool desktop-header-command"
        aria-label="Redo"
        title="Redo"
        disabled
      >
        <HeaderIcon name="redo" />
      </button>
    </>
  );
}
