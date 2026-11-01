import { useEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';

import type { AuthMode } from '@/features/auth/lib/authProviders';
import type { WidgetbarResizeDragOptions } from '@/features/chart/lib/use-widgetbar-resize-controller';
import { getWidgetbarColumnWidth } from '@/features/chart/lib/workspace-ui-state';
import type { WidgetbarPageId } from '@/features/chart/state/chart-workspace-store';
import { WbIcon } from './widgetbar-icon';

type UnavailableWidgetbarPageId = Extract<
  WidgetbarPageId,
  'calendars' | 'community' | 'notifications' | 'products'
>;

const WB_UNAVAILABLE_PAGE_DETAILS = {
  calendars: { icon: 'rail-calendar', label: 'Calendars' },
  community: { icon: 'rail-community', label: 'Community' },
  notifications: { icon: 'rail-notifications', label: 'Notifications' },
  products: { icon: 'rail-products', label: 'Products' },
} satisfies Record<UnavailableWidgetbarPageId, { icon: string; label: string }>;

const WB_PAGE_LABELS = {
  watchlist: 'Watchlist, details, and news',
  alerts: 'Alerts',
  objectTree: 'Object tree and data window',
  calendars: 'Calendars',
  community: 'Community',
  notifications: 'Notifications',
  products: 'Products',
} satisfies Record<WidgetbarPageId, string>;

const isUnavailableWidgetbarPageId = (
  page: WidgetbarPageId,
): page is UnavailableWidgetbarPageId => page in WB_UNAVAILABLE_PAGE_DETAILS;

function WidgetbarUnavailablePage({ page }: { page: UnavailableWidgetbarPageId }) {
  const { icon, label } = WB_UNAVAILABLE_PAGE_DETAILS[page];
  const titleId = `wb-${page}-title`;

  return (
    <section className="wb-page" aria-labelledby={titleId}>
      <div className="wb-empty-state" role="status">
        <span className="wb-empty-icon">
          <WbIcon name={icon} size={44} />
        </span>
        <h2 className="wb-empty-text" id={titleId}>
          {label}
        </h2>
        <p className="wb-empty-text">This page is not available yet.</p>
      </div>
    </section>
  );
}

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
  page?: UnavailableWidgetbarPageId;
}> = [
  { icon: 'rail-screener', label: 'Screeners', authLabel: 'the screener', href: '/scanner' },
  { icon: 'rail-pine', label: 'Strategy tester', authLabel: 'the strategy tester', action: 'strategy' },
  { icon: 'rail-calendar', label: 'Calendars', authLabel: 'calendars', page: 'calendars' },
  { icon: 'rail-community', label: 'Community', authLabel: 'the community', page: 'community' },
  {
    icon: 'rail-notifications',
    label: 'Notifications',
    authLabel: 'notifications',
    page: 'notifications',
  },
  { icon: 'rail-products', label: 'Products', authLabel: 'products', page: 'products' },
];

interface WidgetbarProps {
  widgetbarPage: WidgetbarPageId | null;
  mobileDrawerOpen: boolean;
  mobileDrawerReturnFocusRef: RefObject<HTMLButtonElement | null>;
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
  handleWidgetbarResizeDrag: (
    event: ReactPointerEvent<HTMLDivElement>,
    options: WidgetbarResizeDragOptions
  ) => void;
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
  mobileDrawerOpen,
  mobileDrawerReturnFocusRef,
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
  const mobileDrawerCloseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!mobileDrawerOpen || widgetbarPage === null) return;

    const animationFrame = window.requestAnimationFrame(() => {
      const closeButton = mobileDrawerCloseRef.current;
      if (closeButton && closeButton.getClientRects().length > 0) closeButton.focus();
    });

    return () => window.cancelAnimationFrame(animationFrame);
  }, [mobileDrawerOpen, widgetbarPage]);

  const closeMobileDrawer = () => {
    setWidgetbarPage(null);
    window.requestAnimationFrame(() => mobileDrawerReturnFocusRef.current?.focus());
  };

  // A drag on the closed bar's handle reopens the page that was open last, as TradingView's does.
  const lastWidgetbarPageRef = useRef<WidgetbarPageId>('watchlist');
  useEffect(() => {
    if (widgetbarPage !== null) lastWidgetbarPageRef.current = widgetbarPage;
  }, [widgetbarPage]);
  // Signed out, the rail opens the sign-in panel, so a closed bar has no handle to open it with.
  const hasResizeHandle = widgetbarPage !== null || isAuthenticated;

  return (
    <aside
      className="wb-container"
      aria-label={widgetbarPage ? WB_PAGE_LABELS[widgetbarPage] : 'Widget bar'}
      data-wb-open={widgetbarPage ? 'true' : 'false'}
      data-mobile-drawer-open={mobileDrawerOpen ? 'true' : 'false'}
      style={{ width: `${getWidgetbarColumnWidth(widgetbarPage !== null, widgetbarWidth)}px` }}
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          !mobileDrawerOpen ||
          !mobileDrawerCloseRef.current ||
          mobileDrawerCloseRef.current.getClientRects().length === 0
        ) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        closeMobileDrawer();
      }}
    >
      <div className="wb-abs">
      {widgetbarPage !== null && (
        <div className="wb-mobile-drawer-header">
          <strong>{WB_PAGE_LABELS[widgetbarPage]}</strong>
          <button
            ref={mobileDrawerCloseRef}
            type="button"
            className="wb-mobile-drawer-close"
            aria-label="Close widget panel"
            onClick={closeMobileDrawer}
          >
            ×
          </button>
        </div>
      )}
      <div
        className="wb-resizer"
        onPointerDown={
          hasResizeHandle
            ? (event) =>
                handleWidgetbarResizeDrag(event, {
                  isOpen: widgetbarPage !== null,
                  onOpenChange: (open) => setWidgetbarPage(open ? lastWidgetbarPageRef.current : null),
                })
            : undefined
        }
        data-wb-open={widgetbarPage ? 'true' : 'false'}
        data-wb-handle={hasResizeHandle ? 'true' : 'false'}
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
          {isUnavailableWidgetbarPageId(widgetbarPage) ? (
            <WidgetbarUnavailablePage page={widgetbarPage} />
          ) : null}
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
              data-active={
                entry.page
                  ? widgetbarPage === entry.page
                    ? 'true'
                    : 'false'
                  : entry.action === 'strategy' && strategyLabOpen
                    ? 'true'
                    : 'false'
              }
              aria-label={entry.label}
              aria-pressed={
                entry.page
                  ? widgetbarPage === entry.page
                  : entry.action === 'strategy'
                    ? strategyLabOpen
                    : undefined
              }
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
                const page = entry.page;
                if (page) {
                  setWidgetbarPage((current) => (current === page ? null : page));
                  return;
                }
                if (entry.href) window.location.assign(entry.href);
              }}
            >
              <WbIcon name={entry.icon} size={44} />
            </button>
          ))}
          <span className="wb-rail-separator" aria-hidden="true" />
          <a className="wb-rail-button" href="/docs" aria-label="Help" title="Help">
            <WbIcon name="rail-help" size={44} />
          </a>
        </div>
      </div>
      </div>
    </aside>
  );
}
