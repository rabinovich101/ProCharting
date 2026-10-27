'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { useDismissLayer } from '@/lib/useDismissLayer';
import { cn } from '@/lib/utils';

/** Pills hidden by a CSS rule (`display: none`) or wrapped onto the row's clipped second line. */
const readHiddenPills = (pills: readonly HTMLButtonElement[]): HTMLButtonElement[] => {
  const firstLineTop = pills.find((pill) => pill.offsetParent !== null)?.offsetTop ?? 0;
  return pills.filter((pill) => pill.offsetParent === null || pill.offsetTop > firstLineTop);
};

/**
 * The pills a pill row cannot show: hidden by a CSS rule (`display: none`), or wrapped onto the
 * clipped second line of `.fin-pills` because they no longer fit. Their `data-tab-id`s, in row
 * order. A pill in the overflow menu takes no room in the row, so the overflow pill follows the
 * last visible pill; `is-measuring` puts it back for the read, so it leaves the menu once it fits.
 * The first read is without the overflow pill (the row's `.fin-overflow` sibling): when every
 * pill fits there, the menu goes, whatever width the row came from.
 */
export const measureHiddenPillIds = (pillRow: HTMLElement): string[] => {
  const pills = Array.from(pillRow.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const overflow = pillRow.parentElement?.querySelector<HTMLElement>(':scope > .fin-overflow');
  pillRow.classList.add('is-measuring');
  overflow?.style.setProperty('display', 'none');
  let hiddenPills = readHiddenPills(pills);
  overflow?.style.removeProperty('display');
  if (hiddenPills.length > 0) hiddenPills = readHiddenPills(pills);
  pillRow.classList.remove('is-measuring');
  return hiddenPills.map((pill) => pill.dataset.tabId ?? '');
};

const MENU_KEYS: ReadonlySet<string> = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End']);

interface PillOverflowItem<ItemId extends string> {
  id: ItemId;
  label: string;
}

interface PillOverflowMenuProps<ItemId extends string> {
  /** The pill's and the menu's accessible name ("More sections"). */
  label: string;
  items: readonly PillOverflowItem<ItemId>[];
  activeId: ItemId;
  onSelect: (id: ItemId) => void;
}

/**
 * The overflow pill and its menu: TradingView's three-dot pill and More menu (financials-view.html,
 * narrow area), a "More" title over the hidden pills, flush under the pill at its left edge. The
 * pill is committed while the menu is open (CSS, on `aria-expanded`) and while it holds the open
 * item. Rendered only while some pill of the row is hidden. It sits beside the tablist, not in it:
 * a tablist owns tabs only, and `.fin-pills` clips its overflow.
 */
export function PillOverflowMenu<ItemId extends string>({
  label,
  items,
  activeId,
  onSelect,
}: PillOverflowMenuProps<ItemId>) {
  const [isOpen, setIsOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const holdsActiveItem = items.some((item) => item.id === activeId);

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

  const handleMenuItemSelect = (id: ItemId) => {
    setIsOpen(false);
    onSelect(id);
    // The chosen pill is hidden at this width, so focus returns to the overflow pill.
    triggerRef.current?.focus();
  };

  return (
    <span className="fin-overflow" ref={anchorRef}>
      <button
        ref={triggerRef}
        // Committed while it holds the open item: the hidden pill cannot show it.
        className={cn('fin-pill is-overflow', holdsActiveItem && 'is-active')}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((open) => !open)}
      >
        <FinancialsIcon name="more" />
      </button>
      {isOpen ? (
        <div
          ref={menuRef}
          className="toolbar-menu fin-overflow-menu"
          role="menu"
          aria-label={label}
          onKeyDown={handleMenuKeyDown}
        >
          <div className="fin-overflow-title" aria-hidden="true">
            More
          </div>
          {items.map((item) => (
            <button
              key={item.id}
              className="toolbar-menu-item"
              type="button"
              role="menuitem"
              aria-current={item.id === activeId ? 'true' : undefined}
              onClick={() => handleMenuItemSelect(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}
