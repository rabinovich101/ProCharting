import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import { WbIcon } from '@/features/chart/components/widgetbar-icon';
import { PHONE_WINDOW_MAX_WIDTH } from '@/features/financials/hooks/use-phone-window';
import { useDismissLayer } from '@/lib/useDismissLayer';
import type { MetricsEntry } from '../types';
import { FinancialsIcon, type FinancialsIconName } from './financials-icons';

interface MetricsMenuRow {
  label: string;
  icon: FinancialsIconName;
  /** The view a live row opens; `null` for a row that is not built yet (the unavailable grammar). */
  opens: MetricsEntry | null;
}

interface MetricsMenuSection {
  eyebrow: string;
  rows: readonly MetricsMenuRow[];
}

const unavailable = (label: string, icon: FinancialsIconName): MetricsMenuRow => ({
  label,
  icon,
  opens: null,
});

/** TradingView's menu for a stock or a depositary receipt (financials-view.html § entry). */
const COMPANY_SECTIONS: readonly MetricsMenuSection[] = [
  {
    eyebrow: 'Fundamentals',
    rows: [
      { label: 'Financials', icon: 'financials', opens: 'financials' },
      unavailable('Filings', 'documents'),
    ],
  },
  {
    eyebrow: 'Analysis',
    rows: [
      unavailable('Technicals', 'technicals'),
      unavailable('Seasonals', 'seasonals'),
      unavailable('News', 'news'),
      unavailable('Forecast', 'forecast'),
      unavailable('Community', 'community'),
    ],
  },
  {
    eyebrow: 'Assets',
    rows: [
      unavailable('Options', 'options'),
      unavailable('Bonds', 'bonds'),
      unavailable('ETFs', 'etfs'),
    ],
  },
];

/** An ETF or a fund: Profile instead of Financials, no Forecast, Options only. */
const FUND_SECTIONS: readonly MetricsMenuSection[] = [
  {
    eyebrow: 'Fundamentals',
    rows: [{ label: 'Profile', icon: 'profile', opens: 'profile' }],
  },
  {
    eyebrow: 'Analysis',
    rows: [
      unavailable('Technicals', 'technicals'),
      unavailable('Seasonals', 'seasonals'),
      unavailable('News', 'news'),
      unavailable('Community', 'community'),
    ],
  },
  {
    eyebrow: 'Assets',
    rows: [unavailable('Options', 'options')],
  },
];

const SECTIONS_BY_ENTRY: Record<MetricsEntry, readonly MetricsMenuSection[]> = {
  financials: COMPANY_SECTIONS,
  profile: FUND_SECTIONS,
};

const NO_METRICS_TOOLTIP = 'There are currently no metrics for this symbol';
/** The menu keeps 8px off the viewport's bottom edge. On a desktop window it opens flush under the
 * button, as TradingView's does; at phone width (the widget drawer) it sits 6px under it. */
const PHONE_MENU_OFFSET_PX = 6;
const VIEWPORT_INSET_PX = 8;

export interface MetricsMenuProps {
  /** What the charted symbol offers; `null` disables the button (crypto, forex, indices...). */
  entry: MetricsEntry | null;
  /** The kind of the Financials/Profile view while it is open, else `null`. Its row is committed. */
  openViewKind: MetricsEntry | null;
  signedIn: boolean;
  onOpenView: (entry: MetricsEntry) => void;
  /** Opens the sign-in dialog: the view is account-only. */
  onRequestSignIn: () => void;
}

/**
 * The symbol-details header's Metrics button and its menu (design/DESIGN.md § Financials view →
 * Entry and mount). Remount it per symbol (`key`) so a menu left open never outlives its symbol.
 */
export function MetricsMenu({
  entry,
  openViewKind,
  signedIn,
  onOpenView,
  onRequestSignIn,
}: MetricsMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuMaxHeight, setMenuMaxHeight] = useState<number | undefined>(undefined);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const menuVisible = menuOpen && entry !== null;

  const closeMenu = (restoreFocus: boolean) => {
    setMenuOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  useDismissLayer({
    active: menuVisible,
    priority: 'popup',
    onEscape: (event) => {
      event.preventDefault();
      closeMenu(true);
    },
    onOutsidePointer: (event) => {
      if (event.target instanceof Node && anchorRef.current?.contains(event.target)) return;
      closeMenu(false);
    },
  });

  // The rows exist only after the open commits, so focus moves here rather than in the handler.
  useEffect(() => {
    if (!menuVisible) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [menuVisible]);

  // Back to chart unmounts the button that had focus, which drops it on <body>: return it to the
  // button that opened the view. Focus already somewhere (the sign-in dialog) stays there.
  const previousViewKindRef = useRef(openViewKind);
  useEffect(() => {
    const viewClosed = previousViewKindRef.current !== null && openViewKind === null;
    previousViewKindRef.current = openViewKind;
    if (!viewClosed) return;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) triggerRef.current?.focus();
  }, [openViewKind]);

  const handleTriggerClick = () => {
    if (entry === null) return;
    if (menuOpen) {
      closeMenu(false);
      return;
    }
    const triggerBounds = triggerRef.current?.getBoundingClientRect();
    const menuOffset = window.innerWidth <= PHONE_WINDOW_MAX_WIDTH ? PHONE_MENU_OFFSET_PX : 0;
    setMenuMaxHeight(
      triggerBounds
        ? Math.max(0, window.innerHeight - triggerBounds.bottom - menuOffset - VIEWPORT_INSET_PX)
        : undefined,
    );
    setMenuOpen(true);
  };

  const handleRowClick = (row: MetricsMenuRow) => {
    // Unavailable rows stay focusable so a keyboard user meets them, but nothing is behind them.
    if (row.opens === null) return;
    // The view already shows this row: nothing opens, so focus goes back to the button.
    if (openViewKind === row.opens) {
      closeMenu(true);
      return;
    }
    // Focus is left to what opens next: the sign-in dialog, or the view's Back to chart (the
    // header takes focus when the focused row unmounts).
    closeMenu(false);
    if (signedIn) onOpenView(row.opens);
    else onRequestSignIn();
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      closeMenu(false);
      return;
    }
    const rows = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    if (rows.length === 0) return;
    const currentIndex = rows.findIndex((row) => row === document.activeElement);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % rows.length;
    else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + rows.length) % rows.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = rows.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    rows[nextIndex]?.focus();
  };

  const disabled = entry === null;

  return (
    <div ref={anchorRef} className="metrics-menu-anchor">
      <button
        ref={triggerRef}
        type="button"
        className="wb-icon-button metrics-menu-trigger"
        aria-label="Metrics"
        title={disabled ? NO_METRICS_TOOLTIP : 'Metrics'}
        aria-disabled={disabled ? true : undefined}
        aria-haspopup={disabled ? undefined : 'menu'}
        aria-expanded={disabled ? undefined : menuVisible}
        aria-controls={menuVisible ? menuId : undefined}
        data-open={menuVisible ? 'true' : undefined}
        onClick={handleTriggerClick}
      >
        <WbIcon name="dt-grid" />
      </button>
      {menuVisible ? (
        <div
          ref={menuRef}
          id={menuId}
          className="toolbar-menu metrics-menu"
          role="menu"
          aria-label="Metrics"
          style={{ maxHeight: menuMaxHeight }}
          onKeyDown={handleMenuKeyDown}
        >
          {SECTIONS_BY_ENTRY[entry].map((section, sectionIndex) => (
            <Fragment key={section.eyebrow}>
              {sectionIndex > 0 ? <div className="toolbar-menu-divider" role="separator" /> : null}
              <div className="metrics-menu-section" role="group" aria-label={section.eyebrow}>
                <div className="replay-menu-eyebrow" aria-hidden="true">
                  {section.eyebrow}
                </div>
                {section.rows.map((row) => {
                  const committed = row.opens !== null && row.opens === openViewKind;
                  return (
                    <button
                      key={row.label}
                      type="button"
                      role="menuitem"
                      className="toolbar-menu-item metrics-menu-item"
                      data-active={committed ? 'true' : undefined}
                      data-unavailable={row.opens === null ? 'true' : undefined}
                      aria-disabled={row.opens === null ? true : undefined}
                      aria-current={committed ? 'page' : undefined}
                      onClick={() => handleRowClick(row)}
                    >
                      <FinancialsIcon name={row.icon} className="metrics-menu-glyph" />
                      <span className="metrics-menu-label">{row.label}</span>
                    </button>
                  );
                })}
              </div>
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  );
}
