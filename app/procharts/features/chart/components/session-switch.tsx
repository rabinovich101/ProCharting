import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';

import { clamp } from '@/features/chart/lib/math';
import type { TradingHours } from '@/lib/trading-hours';
import { useDismissLayer } from '@/lib/useDismissLayer';

const SESSION_ORDER: readonly TradingHours[] = ['regular', 'extended'];
const SESSION_NAMES: Record<TradingHours, { label: string; badge: string }> = {
  regular: { label: 'Regular', badge: 'RTH' },
  extended: { label: 'Extended', badge: 'ETH' },
};
/** The gap between the switch and the menu. */
const MENU_GAP_PX = 6;
/** The least space the menu keeps from the viewport's edges and from the top bar. */
const VIEWPORT_MARGIN_PX = 8;

interface MenuPlacement {
  left: number;
  top: number;
  maxHeight: number;
}

/**
 * The price-scale menu's placement rule (use-price-scale-settings-menu-controller): above the
 * switch with its right edge on the switch's, below it when the menu does not fit above and there
 * is more room below, both edges kept inside the viewport and the top below the top bar.
 */
const placeMenu = (trigger: HTMLElement, menu: HTMLElement): MenuPlacement => {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const viewportTop = Math.max(
    VIEWPORT_MARGIN_PX,
    (document.querySelector<HTMLElement>('.chart-topbar')?.getBoundingClientRect().bottom ?? 0) +
      VIEWPORT_MARGIN_PX,
  );
  const triggerBounds = trigger.getBoundingClientRect();
  const menuBounds = menu.getBoundingClientRect();
  const menuWidth = Math.min(menuBounds.width, viewportWidth - VIEWPORT_MARGIN_PX * 2);
  // The border box at its natural height, whatever max-height the previous placement set.
  const naturalHeight = menuBounds.height + menu.scrollHeight - menu.clientHeight;
  const roomAbove = Math.max(0, triggerBounds.top - MENU_GAP_PX - viewportTop);
  const roomBelow = Math.max(
    0,
    viewportHeight - triggerBounds.bottom - MENU_GAP_PX - VIEWPORT_MARGIN_PX,
  );
  const openAbove = roomAbove >= naturalHeight || roomAbove >= roomBelow;
  const maxHeight = Math.max(1, openAbove ? roomAbove : roomBelow);
  const renderedHeight = Math.min(naturalHeight, maxHeight);
  return {
    left: clamp(
      triggerBounds.right - menuWidth,
      VIEWPORT_MARGIN_PX,
      Math.max(VIEWPORT_MARGIN_PX, viewportWidth - VIEWPORT_MARGIN_PX - menuWidth),
    ),
    top: clamp(
      openAbove
        ? triggerBounds.top - MENU_GAP_PX - renderedHeight
        : triggerBounds.bottom + MENU_GAP_PX,
      viewportTop,
      Math.max(viewportTop, viewportHeight - VIEWPORT_MARGIN_PX - renderedHeight),
    ),
    maxHeight,
  };
};

/** Laid out at the viewport's corner, unseen, until its size is known. */
const MEASURING_STYLE: CSSProperties = { left: 0, top: 0, visibility: 'hidden' };

const focusCheckedItem = (items: ReadonlyArray<HTMLButtonElement | null>) =>
  items.find((item) => item?.getAttribute('aria-checked') === 'true')?.focus();

interface SessionSwitchProps {
  paneIndex: number;
  tradingHours: TradingHours;
  onSelect: (tradingHours: TradingHours) => void;
  style?: CSSProperties;
}

/**
 * TradingView's RTH/ETH switch for one pane (DESIGN.md § Session switch): a text button in the
 * time-scale strip and a menu placed from it as the price-scale menu is. Rendered only while the
 * pane can show extended hours. The menu is portalled into the terminal, as the price-scale menu
 * is, so a small pane of a multi-chart layout cannot clip it.
 */
export function SessionSwitch({ paneIndex, tradingHours, onSelect, style }: SessionSwitchProps) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();
  const current = SESSION_NAMES[tradingHours];
  const isPlaced = placement !== null;

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    setPlacement(null);
    if (restoreFocus) triggerRef.current?.focus();
  };

  // A popup layer of the shared dismiss stack, the menu's only Escape path wherever focus is, so
  // the Escape that closes it does not also run the workspace's sweep (which disarms the drawing
  // tool). A handler of its own would close the menu, and drop this layer, before the stack saw
  // the key.
  useDismissLayer({
    active: open,
    priority: 'popup',
    onEscape: (event) => {
      event.preventDefault();
      close(true);
    },
    onOutsidePointer: (event) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (triggerRef.current?.contains(target) || menuRef.current?.contains(target))
      ) {
        return;
      }
      close(false);
    },
  });

  // Placed before the first paint from its measured size, then again every frame while open: the
  // switch moves with the price-scale width, which the chart rewrites as its labels change, with
  // no resize or scroll event to say so.
  useLayoutEffect(() => {
    if (!open) return;
    let frame = 0;
    const positionMenu = () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const next = placeMenu(trigger, menu);
      setPlacement((previous) =>
        previous &&
        previous.left === next.left &&
        previous.top === next.top &&
        previous.maxHeight === next.maxHeight
          ? previous
          : next,
      );
    };
    const followSwitch = () => {
      positionMenu();
      frame = window.requestAnimationFrame(followSwitch);
    };
    positionMenu();
    frame = window.requestAnimationFrame(followSwitch);
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (isPlaced) focusCheckedItem(itemRefs.current);
  }, [isPlaced]);

  // A focused switch or row that unmounts (an undo back to a symbol without extended hours) would
  // drop focus to the page; it goes to the pane's chart instead. Runs before React removes them.
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    return () => {
      const focused = document.activeElement;
      if (!trigger || !focused) return;
      if (!trigger.contains(focused) && !document.getElementById(menuId)?.contains(focused)) return;
      trigger
        .closest('.chart-layout-cell')
        ?.querySelector<HTMLElement>('[data-pane-row="price"] canvas.chart-canvas')
        ?.focus();
    };
  }, [menuId]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Escape belongs to the dismiss stack. Every other key stays in the menu, so the chart's
    // hotkeys (E arms a drawing tool, Delete removes the selected drawing) cannot fire from it.
    if (event.key === 'Escape') return;
    event.stopPropagation();
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null);
    const focusedIndex = items.findIndex((item) => item === document.activeElement);
    if (event.key === 'Tab') {
      // Back on the switch before the browser moves focus, so Tab and Shift+Tab go on from it.
      close(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(focusedIndex + step + items.length) % items.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
    }
  };

  return (
    <div
      className="chart-session-switch-anchor"
      style={style}
      // The menu is portalled, but its focus events reach here through React. Focus moving to a
      // control outside the switch and the menu closes it.
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (!open || !(next instanceof Node)) return;
        if (triggerRef.current?.contains(next) || menuRef.current?.contains(next)) return;
        close(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="chart-session-switch"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${current.badge}: ${current.label} trading hours, pane ${paneIndex + 1}`}
        title={`${current.label} trading hours`}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          if (open) focusCheckedItem(itemRefs.current);
          else setOpen(true);
        }}
      >
        {current.badge}
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            className="chart-session-menu"
            role="menu"
            aria-label="Session"
            // Focusable, so a click on the eyebrow or between the rows keeps focus in the menu.
            tabIndex={-1}
            style={placement ?? MEASURING_STYLE}
            onKeyDown={handleMenuKeyDown}
          >
            <div className="chart-session-menu-eyebrow" aria-hidden="true">
              Session
            </div>
            {SESSION_ORDER.map((session, index) => (
              <button
                key={session}
                ref={(node) => {
                  itemRefs.current[index] = node;
                }}
                type="button"
                className="chart-session-menu-item"
                role="menuitemradio"
                aria-checked={session === tradingHours}
                tabIndex={session === tradingHours ? 0 : -1}
                onClick={() => {
                  close(true);
                  onSelect(session);
                }}
              >
                <span className="chart-session-menu-check" aria-hidden="true" />
                <span className="chart-session-menu-label">{SESSION_NAMES[session].label}</span>
              </button>
            ))}
          </div>,
          document.querySelector('.chart-terminal') ?? document.body,
        )}
    </div>
  );
}
