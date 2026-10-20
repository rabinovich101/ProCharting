'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';


import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { usePhoneWindow } from '@/features/financials/hooks/use-phone-window';
import type {
  FinancialsTabDefinition,
  FinancialsTabId,
  MetricsEntry,
} from '@/features/financials/types';
import { useDismissLayer } from '@/lib/useDismissLayer';
import { cn } from '@/lib/utils';

/** Pills that move into the overflow menu at 750px of analysis area or less (a desktop window). */
const OVERFLOW_TAB_IDS: ReadonlySet<FinancialsTabId> = new Set<FinancialsTabId>(['segments']);

/**
 * The pills the tab bar cannot show: hidden by the 750px rule (`display: none`), or wrapped onto
 * the clipped second line of `.fin-pills` because they no longer fit. Ids in tab order.
 * A pill in the overflow menu takes no room in the row, so the overflow pill follows the last
 * visible pill; `is-measuring` puts it back for the read, so it leaves the menu once it fits.
 */
const measureHiddenTabIds = (pillRow: HTMLElement): FinancialsTabId[] => {
  pillRow.classList.add('is-measuring');
  const pills = Array.from(pillRow.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const firstLineTop = pills.find((pill) => pill.offsetParent !== null)?.offsetTop ?? 0;
  const hiddenTabIds = pills
    .filter((pill) => pill.offsetParent === null || pill.offsetTop > firstLineTop)
    .map((pill) => pill.dataset.tabId as FinancialsTabId);
  pillRow.classList.remove('is-measuring');
  return hiddenTabIds;
};

/**
 * At phone width a chosen pill not wholly in view is centred between the tab bar's content start
 * and the row's right edge, the window's: where TradingView's phone row rests after the same choice
 * (centre 205 at 390). A pill wholly in view stays where it is.
 */
const revealPhonePill = (pillRow: HTMLElement, pill: HTMLElement) => {
  const rowBox = pillRow.getBoundingClientRect();
  const pillBox = pill.getBoundingClientRect();
  if (pillBox.left >= rowBox.left && pillBox.right <= rowBox.right) return;
  const tabBar = pillRow.parentElement;
  if (!tabBar) return;
  const spanLeft =
    tabBar.getBoundingClientRect().left + parseFloat(getComputedStyle(tabBar).paddingLeft);
  pillRow.scrollLeft += (pillBox.left + pillBox.right) / 2 - (spanLeft + rowBox.right) / 2;
};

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
 * the document is already loaded for the whole view. At phone width (≤767) every pill stays in a
 * row that scrolls sideways (globals.css), so nothing is measured or moved into the overflow menu.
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
  const panelId = getFinancialsPanelElementId(idBase);
  const navRef = useRef<HTMLElement>(null);
  const pillRowRef = useRef<HTMLDivElement>(null);
  const isPhoneWindow = usePhoneWindow();
  const [hiddenTabKey, setHiddenTabKey] = useState('');
  const hiddenTabIds = new Set(isPhoneWindow || hiddenTabKey === '' ? [] : hiddenTabKey.split(' '));
  const overflowTabs = tabs.filter((tab) => hiddenTabIds.has(tab.id));

  // Which pills do not fit. The pill row wraps and clips its second line, so a pill is either
  // shown whole or moved into the overflow menu, never cut; showing the overflow pill narrows the
  // row, which the observer measures again.
  useEffect(() => {
    const nav = navRef.current;
    const pillRow = pillRowRef.current;
    if (isPhoneWindow || !nav || !pillRow) return undefined;
    const observer = new ResizeObserver(() => setHiddenTabKey(measureHiddenTabIds(pillRow).join(' ')));
    observer.observe(nav);
    observer.observe(pillRow);
    return () => observer.disconnect();
  }, [tabs, isPhoneWindow]);

  // At phone width the chosen pill comes into view however it was chosen: a tap, the arrow keys,
  // or a link in the content. Chromium's own focus scroll leaves a partly visible pill where it is.
  useEffect(() => {
    const pillRow = pillRowRef.current;
    const pill = pillRow?.querySelector<HTMLElement>(`[data-tab-id="${activeTab}"]`);
    if (isPhoneWindow && pillRow && pill) revealPhonePill(pillRow, pill);
  }, [activeTab, isPhoneWindow]);

  // The tablist keeps one tab stop: when the open tab's pill is hidden in the overflow menu, the
  // first visible pill takes it, or the keyboard could not reach the tablist at all.
  const tabStopId = hiddenTabIds.has(activeTab)
    ? (tabs.find((tab) => !hiddenTabIds.has(tab.id))?.id ?? activeTab)
    : activeTab;

  const sectionsLabel = isFinancials ? 'Financials sections' : 'Profile sections';

  const handlePillKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!ROVING_KEYS.has(event.key)) return;
    // A pill in the overflow menu (display: none, or wrapped and hidden) is skipped.
    const pills = Array.from(
      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [],
    ).filter((pill) => !hiddenTabIds.has(pill.dataset.tabId as FinancialsTabId));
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
      <div ref={pillRowRef} className="fin-pills" role="tablist" aria-label={sectionsLabel}>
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
              data-overflow={!isPhoneWindow && OVERFLOW_TAB_IDS.has(tab.id) ? 'true' : undefined}
              data-clipped={hiddenTabIds.has(tab.id) ? 'true' : undefined}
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
 * the open tab committed. Rendered only while some pill is hidden (Segments at 750px of analysis
 * area or less, and any pill that no longer fits). It sits beside the tablist, not in it: a tablist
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
