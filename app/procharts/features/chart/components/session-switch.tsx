import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';

import type { TradingHours } from '@/lib/trading-hours';

const SESSION_ORDER: readonly TradingHours[] = ['regular', 'extended'];
const SESSION_NAMES: Record<TradingHours, { label: string; badge: string }> = {
  regular: { label: 'Regular', badge: 'RTH' },
  extended: { label: 'Extended', badge: 'ETH' },
};
/** The gap between the switch and the menu above it. */
const MENU_GAP_PX = 6;
/** The least space the menu keeps from the viewport's edges. */
const VIEWPORT_MARGIN_PX = 8;

interface MenuPlacement {
  right: number;
  bottom: number;
  maxHeight: number;
}

interface SessionSwitchProps {
  paneIndex: number;
  tradingHours: TradingHours;
  onSelect: (tradingHours: TradingHours) => void;
  style?: CSSProperties;
}

/**
 * TradingView's RTH/ETH switch for one pane (DESIGN.md § Session switch): a text button in the
 * time-scale strip and a menu that opens upward from it, right edge on the switch's. Rendered only
 * while the pane can show extended hours. The menu is portalled into the terminal, as the
 * price-scale menu is, so a small pane of a multi-chart layout cannot clip it.
 */
export function SessionSwitch({ paneIndex, tradingHours, onSelect, style }: SessionSwitchProps) {
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();
  const current = SESSION_NAMES[tradingHours];
  const open = placement !== null;

  const openMenu = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPlacement({
      right: Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - rect.right),
      bottom: window.innerHeight - rect.top + MENU_GAP_PX,
      maxHeight: Math.max(0, rect.top - MENU_GAP_PX - VIEWPORT_MARGIN_PX),
    });
  };

  const close = (restoreFocus: boolean) => {
    setPlacement(null);
    if (restoreFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    itemRefs.current.find((item) => item?.getAttribute('aria-checked') === 'true')?.focus();
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setPlacement(null);
    };
    // The menu is placed from the switch's rect, which a resize moves.
    const closeOnResize = () => setPlacement(null);
    document.addEventListener('pointerdown', closeOnOutsidePointer, true);
    window.addEventListener('resize', closeOnResize);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer, true);
      window.removeEventListener('resize', closeOnResize);
    };
  }, [open]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null);
    const focusedIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      close(false);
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
    <div className="chart-session-switch-anchor" style={style}>
      <button
        ref={triggerRef}
        type="button"
        className="chart-session-switch"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Session for pane ${paneIndex + 1}: ${current.label}`}
        title={`${current.label} trading hours`}
        onClick={() => (open ? close(false) : openMenu())}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          if (!open) openMenu();
        }}
      >
        {current.badge}
      </button>
      {placement &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            className="chart-session-menu"
            role="menu"
            aria-label="Session"
            style={placement}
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
