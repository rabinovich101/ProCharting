'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';


import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import type {
  FinancialsTabDefinition,
  FinancialsTabId,
  MetricsEntry,
} from '@/features/financials/types';
import { useDismissLayer } from '@/lib/useDismissLayer';
import { cn } from '@/lib/utils';

/** Pills that move into the overflow menu when the analysis area is 750px or narrower. */
const OVERFLOW_TAB_IDS: ReadonlySet<FinancialsTabId> = new Set<FinancialsTabId>(['segments']);

/** The `.fin-view` container width at which those pills hide (globals.css, the same query). */
const OVERFLOW_MAX_WIDTH = 750;

const MENU_KEYS: ReadonlySet<string> = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End']);

const ROVING_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

export const getFinancialsTabElementId = (idBase: string, tab: FinancialsTabId) =>
  `${idBase}-tab-${tab}`;

export const getFinancialsPanelElementId = (idBase: string) => `${idBase}-panel`;

interface FinancialsTabsProps {
  kind: MetricsEntry;
  tabs: readonly FinancialsTabDefinition[];
  activeTab: FinancialsTabId;
  /** Shared with the panel: tabs are `${idBase}-tab-<id>`, the panel `${idBase}-panel`. */
  idBase: string;
  onTabSelect: (tab: FinancialsTabId) => void;
  onOpenSymbolSearch: () => void;
}

/**
 * The tab bar (financials-view.html): search, pills, share for a company; two pills for a
 * fund. Selection follows focus (ArrowLeft/ArrowRight/Home/End): a tab switch fetches nothing,
 * the document is already loaded for the whole view.
 */
export function FinancialsTabs({
  kind,
  tabs,
  activeTab,
  idBase,
  onTabSelect,
  onOpenSymbolSearch,
}: FinancialsTabsProps) {
  const isFinancials = kind === 'financials';
  const overflowTabs = tabs.filter((tab) => OVERFLOW_TAB_IDS.has(tab.id));
  const panelId = getFinancialsPanelElementId(idBase);
  const navRef = useRef<HTMLElement>(null);
  const [isCompact, setIsCompact] = useState(false);

  // The nav spans the view, so its width is the container query's. Only tracked when some pill
  // can overflow: it decides which pill is the tablist's tab stop.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || overflowTabs.length === 0) return undefined;
    const observer = new ResizeObserver(() => {
      setIsCompact(nav.getBoundingClientRect().width <= OVERFLOW_MAX_WIDTH);
    });
    observer.observe(nav);
    return () => observer.disconnect();
  }, [overflowTabs.length]);

  // The tablist keeps one tab stop: when the open tab's pill is hidden in the overflow menu, the
  // first visible pill takes it, or the keyboard could not reach the tablist at all.
  const tabStopId =
    isCompact && OVERFLOW_TAB_IDS.has(activeTab)
      ? (tabs.find((tab) => !OVERFLOW_TAB_IDS.has(tab.id))?.id ?? activeTab)
      : activeTab;

  const sectionsLabel = isFinancials ? 'Financials sections' : 'Profile sections';

  const handlePillKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!ROVING_KEYS.has(event.key)) return;
    // A pill the narrow layout moved into the overflow menu is display:none and is skipped.
    const pills = Array.from(
      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [],
    ).filter((pill) => pill.offsetParent !== null);
    const index = pills.indexOf(event.currentTarget);
    if (index < 0) return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? pills.length - 1
          : (index + step + pills.length) % pills.length;
    const nextPill = pills[nextIndex];
    const nextTab = tabs.find((tab) => tab.id === nextPill.dataset.tabId);
    if (!nextTab) return;
    nextPill.focus();
    onTabSelect(nextTab.id);
  };

  return (
    <nav ref={navRef} className="fin-tabbar" aria-label={sectionsLabel}>
      {isFinancials ? (
        <>
          <button
            className="fin-round-btn"
            type="button"
            aria-label="Search symbol"
            onClick={onOpenSymbolSearch}
          >
            <FinancialsIcon name="search" />
          </button>
          <span className="fin-tabbar-divider" aria-hidden="true" />
        </>
      ) : null}
      <div className="fin-pills" role="tablist" aria-label={sectionsLabel}>
        {tabs.map((tab) => {
          const isSelected = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              id={getFinancialsTabElementId(idBase, tab.id)}
              className="fin-pill"
              type="button"
              role="tab"
              aria-selected={isSelected}
              // Only the shown panel exists, so only the selected tab points at it.
              aria-controls={isSelected ? panelId : undefined}
              tabIndex={tab.id === tabStopId ? 0 : -1}
              data-tab-id={tab.id}
              data-overflow={OVERFLOW_TAB_IDS.has(tab.id) ? 'true' : undefined}
              onClick={() => onTabSelect(tab.id)}
              onKeyDown={handlePillKeyDown}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {overflowTabs.length > 0 ? (
        <TabOverflowMenu tabs={overflowTabs} activeTab={activeTab} onTabSelect={onTabSelect} />
      ) : null}
      {isFinancials ? (
        <>
          <span className="fin-spacer" />
          {/* The URL holds no view state (DESIGN keeps it to the chart's deep-link params). */}
          <button
            className="fin-icon-btn"
            type="button"
            aria-label="Share link"
            title="Share — not available yet"
            disabled
          >
            <FinancialsIcon name="share" />
          </button>
        </>
      ) : null}
    </nav>
  );
}

interface TabOverflowMenuProps {
  tabs: readonly FinancialsTabDefinition[];
  activeTab: FinancialsTabId;
  onTabSelect: (tab: FinancialsTabId) => void;
}

/**
 * The overflow pill and its menu: the product `menu` recipe (financials-view.html, narrow area),
 * the open tab committed. Shown only at 750px of analysis area or less, where the pills it lists
 * are hidden. It sits beside the tablist, not in it: a tablist
 * owns tabs only, and `.fin-pills` clips its overflow.
 */
function TabOverflowMenu({ tabs, activeTab, onTabSelect }: TabOverflowMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const holdsActiveTab = tabs.some((tab) => tab.id === activeTab);

  useDismissLayer({
    active: isOpen,
    priority: 'popup',
    onEscape: () => {
      setIsOpen(false);
      triggerRef.current?.focus();
    },
    onOutsidePointer: (event) => {
      if (event.target instanceof Node && anchorRef.current?.contains(event.target)) return;
      setIsOpen(false);
    },
  });

  useEffect(() => {
    if (isOpen) menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [isOpen]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      setIsOpen(false);
      return;
    }
    if (!MENU_KEYS.has(event.key)) return;
    const rows = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    if (rows.length === 0) return;
    event.preventDefault();
    const index = rows.findIndex((row) => row === document.activeElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? rows.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    rows[nextIndex]?.focus();
  };

  const handleMenuItemSelect = (tab: FinancialsTabId) => {
    setIsOpen(false);
    onTabSelect(tab);
    // The chosen pill is hidden at this width, so focus returns to the overflow pill.
    triggerRef.current?.focus();
  };

  return (
    <span className="fin-overflow" ref={anchorRef}>
      <button
        ref={triggerRef}
        // Committed while it holds the open tab: the hidden pill cannot show it.
        className={cn('fin-pill is-overflow', holdsActiveTab && 'is-active')}
        type="button"
        aria-label="More sections"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((open) => !open)}
      >
        •••
      </button>
      {isOpen ? (
        <div
          ref={menuRef}
          className="toolbar-menu fin-overflow-menu"
          role="menu"
          aria-label="More sections"
          onKeyDown={handleMenuKeyDown}
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              className="toolbar-menu-item"
              type="button"
              role="menuitem"
              data-active={tab.id === activeTab ? 'true' : undefined}
              aria-current={tab.id === activeTab ? 'true' : undefined}
              onClick={() => handleMenuItemSelect(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}
