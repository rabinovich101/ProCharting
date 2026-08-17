import type { PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';

import type { AuthMode } from '@/features/auth/lib/authProviders';
import type { WidgetbarPageId } from '@/features/chart/state/chart-workspace-store';
import { WbIcon } from './widgetbar-icon';

// `authLabel` completes "Sign up to use …" when a signed-out visitor clicks the
// rail. The whole widget bar sits outside the free tier.
const WB_RAIL_PAGES: Array<{ id: WidgetbarPageId; icon: string; label: string; authLabel: string }> = [
  { id: 'watchlist', icon: 'rail-watchlist', label: 'Watchlist, details, and news', authLabel: 'watchlists' },
  { id: 'alerts', icon: 'rail-alerts', label: 'Alerts', authLabel: 'alerts' },
  {
    id: 'objectTree',
    icon: 'rail-object-tree',
    label: 'Object tree and data window',
    authLabel: 'the object tree',
  },
];

const WB_RAIL_EXTRAS: Array<{
  icon: string;
  label: string;
  authLabel: string;
  href?: string;
  action?: 'strategy';
}> = [
  { icon: 'rail-screener', label: 'Screeners', authLabel: 'the screener', href: '/scanner' },
  { icon: 'rail-pine', label: 'Strategy tester', authLabel: 'the strategy tester', action: 'strategy' },
  { icon: 'rail-calendar', label: 'Calendars', authLabel: 'calendars' },
  { icon: 'rail-community', label: 'Community', authLabel: 'the community' },
  { icon: 'rail-notifications', label: 'Notifications', authLabel: 'notifications' },
  { icon: 'rail-products', label: 'Products', authLabel: 'products' },
];

interface WidgetbarProps {
  widgetbarPage: WidgetbarPageId | null;
  widgetbarWidth: number;
  widgetbarPagesRef: RefObject<HTMLDivElement | null>;
  isAuthenticated: boolean;
  strategyLabOpen: boolean;
  /**
   * The store setter, not a React dispatch, so it is spelled out rather than borrowed
   * from `Dispatch<SetStateAction<…>>`.
   */
  setWidgetbarPage: (
    update: WidgetbarPageId | null | ((current: WidgetbarPageId | null) => WidgetbarPageId | null)
  ) => void;
  setStrategyLabOpen: (update: boolean | ((current: boolean) => boolean)) => void;
  openAuthPanel: (mode: AuthMode, actionLabel?: string) => void;
  handleWidgetbarResizeDrag: (event: ReactPointerEvent<HTMLDivElement>) => void;
  /** Lazily rendered: only the open page is built, exactly as the closures did. */
  renderWatchlistPage: () => ReactNode;
  renderAlertsPage: () => ReactNode;
  renderObjectTreePage: () => ReactNode;
}

/**
 * The right-hand widget bar: the resizer and collapse toggle, the open page, and the
 * icon rail. Every rail button is account-gated — a signed-out click opens the auth panel
 * with the entry's `authLabel` instead of switching pages.
 *
 * Like the object tree, it drives setters it does not own. `ChartWorkspace` keeps
 * `widgetbarPage` (store), `strategyLabOpen` and `widgetbarWidth`, so a click here
 * re-renders the workspace and the chart's dirty gate still fires.
 */
export function Widgetbar({
  widgetbarPage,
  widgetbarWidth,
  widgetbarPagesRef,
  isAuthenticated,
  strategyLabOpen,
  setWidgetbarPage,
  setStrategyLabOpen,
  openAuthPanel,
  handleWidgetbarResizeDrag,
  renderWatchlistPage,
  renderAlertsPage,
  renderObjectTreePage,
}: WidgetbarProps) {
  return (
    <aside
      className="wb-container"
      data-wb-open={widgetbarPage ? 'true' : 'false'}
      style={{ width: `${4 + (widgetbarPage ? widgetbarWidth : 0) + 45}px` }}
    >
      <div className="wb-abs">
      <div
        className="wb-resizer"
        onPointerDown={widgetbarPage ? handleWidgetbarResizeDrag : undefined}
        data-wb-open={widgetbarPage ? 'true' : 'false'}
      >
        <button
          type="button"
          className="wb-collapse-toggle"
          aria-label={widgetbarPage ? 'Hide widget bar' : 'Show widget bar'}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => {
            if (!isAuthenticated) {
              openAuthPanel('signup', 'watchlists');
              return;
            }

            setWidgetbarPage((current) => (current ? null : 'watchlist'));
          }}
        >
          <svg
            viewBox="0 0 8 8"
            width="8"
            height="8"
            aria-hidden="true"
            data-open={widgetbarPage ? 'true' : 'false'}
            className="wb-collapse-glyph"
          >
            <path fill="currentColor" d="m3.17 0 3.21 4-3.2 4L2 7.06 4.46 4 2 .94z" />
          </svg>
        </button>
      </div>
      {widgetbarPage !== null && (
        <div className="wb-pages" ref={widgetbarPagesRef} style={{ width: `${widgetbarWidth}px` }}>
          {widgetbarPage === 'watchlist' && renderWatchlistPage()}
          {widgetbarPage === 'alerts' && renderAlertsPage()}
          {widgetbarPage === 'objectTree' && renderObjectTreePage()}
        </div>
      )}
      <div className="wb-rail" role="toolbar" aria-label="Widget bar" aria-orientation="vertical">
        <div className="wb-rail-group">
          {WB_RAIL_PAGES.map((entry) => (
            <button
              type="button"
              key={entry.id}
              className="wb-rail-button"
              data-active={widgetbarPage === entry.id ? 'true' : 'false'}
              aria-label={entry.label}
              title={entry.label}
              onClick={() => {
                if (!isAuthenticated) {
                  openAuthPanel('signup', entry.authLabel);
                  return;
                }

                setWidgetbarPage((current) => (current === entry.id ? null : entry.id));
              }}
            >
              <WbIcon name={entry.icon} size={44} />
            </button>
          ))}
        </div>
        <div className="wb-rail-filler" />
        <div className="wb-rail-group">
          {WB_RAIL_EXTRAS.map((entry) => (
            <button
              type="button"
              key={entry.icon}
              className="wb-rail-button"
              data-active={entry.action === 'strategy' && strategyLabOpen ? 'true' : 'false'}
              aria-label={entry.label}
              aria-pressed={entry.action === 'strategy' ? strategyLabOpen : undefined}
              title={entry.label}
              onClick={() => {
                if (!isAuthenticated) {
                  openAuthPanel('signup', entry.authLabel);
                  return;
                }

                if (entry.action === 'strategy') {
                  setStrategyLabOpen((current) => !current);
                  return;
                }
                if (entry.href) window.location.assign(entry.href);
              }}
            >
              <WbIcon name={entry.icon} size={44} />
            </button>
          ))}
          <span className="wb-rail-separator" aria-hidden="true" />
          <button type="button" className="wb-rail-button" aria-label="Help" title="Help">
            <WbIcon name="rail-help" size={44} />
          </button>
        </div>
      </div>
      </div>
    </aside>
  );
}
