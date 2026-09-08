import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

import {
  INDICATOR_LINE_STYLES,
  normalizeIndicatorLineStyle,
  type IndicatorLineStyle,
} from '@/lib/indicators';
import { useDismissLayer } from '@/lib/useDismissLayer';

const STYLE_LABELS: Record<IndicatorLineStyle, string> = {
  line: 'Line',
  'line-breaks': 'Line with breaks',
  step: 'Step line',
  'step-breaks': 'Step line with breaks',
  'step-diamonds': 'Step line with diamonds',
  histogram: 'Histogram',
  cross: 'Cross',
  area: 'Area',
  'area-breaks': 'Area with breaks',
  columns: 'Columns',
  dots: 'Circles',
};

const STYLE_PATHS: Record<Exclude<IndicatorLineStyle, 'dots'>, string> = {
  line: 'M3 17L9 8L15 14L21 5',
  'line-breaks': 'M3 17L8 9M15 14L21 5',
  step: 'M3 17H9V11H15V5H21',
  'step-breaks': 'M3 17H9V11M15 11V5H21',
  'step-diamonds': 'M3 17H9V11H15V5H21M9 8L12 11L9 14L6 11ZM15 2L18 5L15 8L12 5Z',
  histogram: 'M5 20V13M10 20V4M15 20V9M20 20V15',
  cross: 'M2 15H8M5 12V18M9 6H15M12 3V9M16 12H22M19 9V15',
  area: 'M3 17L9 8L15 14L21 5V21H3Z',
  'area-breaks': 'M3 17L8 9V21H3ZM15 14L21 5V21H15Z',
  columns: 'M3 20V13H7V20ZM10 20V4H14V20ZM17 20V9H21V20Z',
};

function PlotStyleGlyph({ style }: { style: IndicatorLineStyle }) {
  const area = style === 'area' || style === 'area-breaks';
  return (
    <svg
      className="indicator-plot-style-glyph"
      viewBox="0 0 24 24"
      fill={area || style === 'dots' || style === 'columns' ? 'currentColor' : 'none'}
      fillOpacity={area ? 0.25 : 1}
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      {style === 'dots' ? (
        <>
          <circle cx="5" cy="16" r="2" />
          <circle cx="12" cy="6" r="2" />
          <circle cx="19" cy="12" r="2" />
        </>
      ) : (
        <path d={STYLE_PATHS[style]} />
      )}
    </svg>
  );
}

interface IndicatorPlotStyleMenuProps {
  label: string;
  style?: IndicatorLineStyle;
  priceLine: boolean;
  disabled: boolean;
  onStyleChange: (style: IndicatorLineStyle) => void;
  onPriceLineChange: (visible: boolean) => void;
}

/** Local state only positions the menu; plot edits still flow through workspace settings. */
export function IndicatorPlotStyleMenu({
  label,
  style,
  priceLine,
  disabled,
  onStyleChange,
  onPriceLineChange,
}: IndicatorPlotStyleMenuProps) {
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [container, setContainer] = useState<Element | null>(null);
  const selectedStyle = normalizeIndicatorLineStyle(style);
  const open = container !== null && !disabled;

  const closeMenu = (restoreFocus = false) => {
    setContainer(null);
    if (restoreFocus) triggerRef.current?.focus();
  };
  const openMenu = () => {
    setContainer(triggerRef.current?.closest('.indicator-settings-dialog') ?? null);
  };

  useDismissLayer({
    active: open,
    onOutsidePointer: (event) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !menuRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        closeMenu();
      }
    },
  });

  useLayoutEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const trigger = triggerRef.current;
    if (!menu || !trigger) return;

    const rect = trigger.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8));
    const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - menu.offsetHeight - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]')?.focus();

    const dismissOnResize = () => {
      setContainer(null);
      trigger.focus();
    };
    const dismissOnScroll = (event: Event) => {
      if (event.target instanceof Node && menu.contains(event.target)) return;
      setContainer(null);
    };
    window.addEventListener('resize', dismissOnResize);
    window.addEventListener('scroll', dismissOnScroll, true);
    return () => {
      window.removeEventListener('resize', dismissOnResize);
      window.removeEventListener('scroll', dismissOnScroll, true);
    };
  }, [open]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? [],
    );
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (event.key === 'ArrowDown') next = (current + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (current - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault();
    event.stopPropagation();
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="indicator-line-style-button indicator-plot-style-trigger"
        aria-label={`${label} line style`}
        title={STYLE_LABELS[selectedStyle]}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            openMenu();
          }
        }}
      >
        <PlotStyleGlyph style={selectedStyle} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            className="indicator-plot-style-menu"
            role="menu"
            aria-label={`${label} plot style`}
            onKeyDown={handleMenuKeyDown}
          >
            <button
              type="button"
              className="indicator-plot-style-option"
              role="menuitemcheckbox"
              aria-checked={priceLine}
              tabIndex={-1}
              onClick={() => onPriceLineChange(!priceLine)}
            >
              <span className="indicator-plot-style-label">Price line</span>
              <span className="indicator-plot-price-switch" aria-hidden="true" />
            </button>
            <hr role="separator" />
            {INDICATOR_LINE_STYLES.map((value) => (
              <button
                key={value}
                type="button"
                className="indicator-plot-style-option"
                role="menuitemradio"
                aria-checked={selectedStyle === value}
                tabIndex={-1}
                onClick={() => {
                  onStyleChange(value);
                  closeMenu(true);
                }}
              >
                <PlotStyleGlyph style={value} />
                <span className="indicator-plot-style-label">{STYLE_LABELS[value]}</span>
              </button>
            ))}
          </div>,
          container,
        )}
    </>
  );
}
