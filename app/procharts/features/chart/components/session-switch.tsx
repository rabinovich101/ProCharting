import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import type { TradingHours } from '@/lib/trading-hours';

const SESSION_ORDER: readonly TradingHours[] = ['regular', 'extended'];
const SESSION_NAMES: Record<TradingHours, { label: string; badge: string }> = {
  regular: { label: 'Regular', badge: 'RTH' },
  extended: { label: 'Extended', badge: 'ETH' },
};

interface SessionSwitchProps {
  paneIndex: number;
  tradingHours: TradingHours;
  onSelect: (tradingHours: TradingHours) => void;
  style?: CSSProperties;
}

/**
 * TradingView's RTH/ETH switch for one pane (DESIGN.md § Session switch): a text button in the
 * time-scale strip and a menu that opens upward from it. Rendered only while the pane can show
 * extended hours.
 */
export function SessionSwitch({ paneIndex, tradingHours, onSelect, style }: SessionSwitchProps) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();
  const current = SESSION_NAMES[tradingHours];

  useEffect(() => {
    if (!open) return;
    itemRefs.current.find((item) => item?.getAttribute('aria-checked') === 'true')?.focus();
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer, true);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer, true);
  }, [open]);

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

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
    <div ref={anchorRef} className="chart-session-switch-anchor" style={style}>
      <button
        ref={triggerRef}
        type="button"
        className="chart-session-switch"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Session for pane ${paneIndex + 1}: ${current.label}`}
        title={`${current.label} trading hours`}
        onClick={() => setOpen((isOpen) => !isOpen)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {current.badge}
      </button>
      {open && (
        <div
          id={menuId}
          className="chart-session-menu"
          role="menu"
          aria-label="Session"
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
        </div>
      )}
    </div>
  );
}
