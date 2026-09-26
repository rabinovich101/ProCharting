import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useDismissLayer } from '@/lib/useDismissLayer';

interface SettingsInfoTipProps {
  /** The tooltip's id: the button and the control it explains both reference it. */
  tooltipId: string;
  /** The control's label, for the button's accessible name "About <label>". */
  controlLabel: string;
  text: string;
  /** The mark TradingView shows for this control: a filled circle with an "i" or a "?". */
  icon?: 'info' | 'question';
}

const TOOLTIP_GAP_PX = 6;
const VIEWPORT_MARGIN_PX = 8;
/** Long enough to cross the gap between the button and the tooltip without it closing. */
const HOVER_CLOSE_DELAY_MS = 120;

/**
 * The info button beside a settings control, and its tooltip (DESIGN.md `settings-info`,
 * `settings-tooltip`). The tooltip is always in the DOM as `role="tooltip"`, so a screen reader
 * hears it from the control's `aria-describedby` without finding the button. It opens on hover
 * and keyboard focus. A click or tap pins it open (a tap focuses the button first, so reading the
 * open state there would close it in the same gesture) and a second one unpins it; Escape and
 * blur close it.
 *
 * Local state only opens and places the tooltip; it never touches indicator settings.
 */
export function SettingsInfoTip({
  tooltipId,
  controlLabel,
  text,
  icon = 'info',
}: SettingsInfoTipProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tooltipRef = useRef<HTMLSpanElement>(null);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const isPinnedRef = useRef(false);
  const [isOpen, setIsOpen] = useState(false);

  const cancelClose = () => window.clearTimeout(closeTimerRef.current);
  const open = () => {
    cancelClose();
    setIsOpen(true);
  };
  const close = () => {
    cancelClose();
    isPinnedRef.current = false;
    setIsOpen(false);
  };
  const closeSoon = () => {
    cancelClose();
    if (isPinnedRef.current) return;
    closeTimerRef.current = window.setTimeout(() => setIsOpen(false), HOVER_CLOSE_DELAY_MS);
  };
  const togglePinned = () => {
    const isPinned = !isPinnedRef.current;
    if (isPinned) open();
    else close();
    isPinnedRef.current = isPinned;
  };

  useDismissLayer({ active: isOpen, onEscape: close });

  // A fixed layer, so the dialog's scrolling body cannot clip it: 6px below the button with the
  // right edges aligned, or above it when the viewport has no room below. It is placed again
  // whenever anything scrolls (the dialog body scrolls under a pinned tooltip) or the window
  // resizes; scroll does not bubble, so the listener captures it.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const button = buttonRef.current;
    const tooltip = tooltipRef.current;
    if (!button || !tooltip) return;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const below = rect.bottom + TOOLTIP_GAP_PX;
      const fitsBelow = below + tooltip.offsetHeight <= window.innerHeight - VIEWPORT_MARGIN_PX;
      tooltip.style.top = `${fitsBelow ? below : rect.top - TOOLTIP_GAP_PX - tooltip.offsetHeight}px`;
      tooltip.style.left = `${Math.max(VIEWPORT_MARGIN_PX, rect.right - tooltip.offsetWidth)}px`;
    };
    place();
    window.addEventListener('scroll', place, { capture: true, passive: true });
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, { capture: true });
      window.removeEventListener('resize', place);
    };
  }, [isOpen]);

  useEffect(() => {
    const closeTimer = closeTimerRef;
    return () => window.clearTimeout(closeTimer.current);
  }, []);

  return (
    <span
      className="settings-info-tip"
      data-open={isOpen}
      onMouseEnter={open}
      onMouseLeave={closeSoon}
    >
      <button
        ref={buttonRef}
        type="button"
        className="settings-info-button"
        aria-label={`About ${controlLabel}`}
        aria-describedby={tooltipId}
        onFocus={open}
        onBlur={close}
        onClick={togglePinned}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="8" fill="currentColor" />
          {icon === 'question' ? (
            <>
              <path
                className="settings-info-glyph"
                d="M6 6.2a2 2 0 1 1 2.8 1.8c-.5.25-.8.6-.8 1.2v.4"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle className="settings-info-glyph-dot" cx="8" cy="11.7" r="1" />
            </>
          ) : (
            <>
              <path
                className="settings-info-glyph"
                d="M8 7.2v4.3"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <circle className="settings-info-glyph-dot" cx="8" cy="4.7" r="1" />
            </>
          )}
        </svg>
      </button>
      <span
        ref={tooltipRef}
        className="settings-info-tooltip"
        role="tooltip"
        id={tooltipId}
        hidden={!isOpen}
      >
        {text}
      </span>
    </span>
  );
}
