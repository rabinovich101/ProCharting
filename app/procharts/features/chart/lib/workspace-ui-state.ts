import type { WidgetbarPageId } from '../state/chart-workspace-store';

export const WORKSPACE_UI_STORAGE_KEY = 'procharting:workspace-ui:v1';

export interface WorkspaceUiState {
  widgetbarPage: WidgetbarPageId | null;
}

const isWidgetbarPageId = (value: unknown): value is WidgetbarPageId =>
  value === 'watchlist' ||
  value === 'alerts' ||
  value === 'objectTree' ||
  value === 'calendars' ||
  value === 'community' ||
  value === 'notifications' ||
  value === 'products';

export const parseWorkspaceUiState = (value: unknown): WorkspaceUiState | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;

  const widgetbarPage = (value as Record<string, unknown>).widgetbarPage;
  if (widgetbarPage !== null && !isWidgetbarPageId(widgetbarPage)) return null;

  return { widgetbarPage };
};

export const readWorkspaceUiState = (): WorkspaceUiState | null => {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(WORKSPACE_UI_STORAGE_KEY);
    return raw === null ? null : parseWorkspaceUiState(JSON.parse(raw));
  } catch {
    return null;
  }
};

export const persistWorkspaceUiState = (state: WorkspaceUiState): void => {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(WORKSPACE_UI_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage can be unavailable in private browsing or after quota exhaustion.
  }
};
