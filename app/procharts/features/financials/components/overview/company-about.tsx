'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';

interface CompanyAboutProps {
  text: string;
  /**
   * `fund`: the fund Profile's description (financials-profile.html): 18/28 with its line breaks
   * kept and no "About" label.
   */
  variant?: 'company' | 'fund';
}

/**
 * About (financials-overview.html): the text collapsed to three lines by height (max-height 72, no
 * ellipsis) with "Show more" at the end of line 3 over the fade; expanded, the whole text and a
 * static "Show less" 8px under it. The control is left out when the text fits. The parent remounts
 * it per symbol, so a new company opens collapsed.
 */
export function CompanyAbout({ text, variant = 'company' }: CompanyAboutProps) {
  const textId = useId();
  const textRef = useRef<HTMLParagraphElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  // Nearly every description overflows, so the first paint draws the control and the measure
  // drops it for a text that fits.
  const [isOverflowing, setIsOverflowing] = useState(true);

  // Measured collapsed only: expanded, the text has no max-height to overflow. A control dropped
  // while it has focus (Show less on a text that now fits, or a wider area) hands focus to the
  // text, so it does not fall to the page.
  useLayoutEffect(() => {
    const paragraph = textRef.current;
    if (!paragraph || isExpanded) return;
    const measure = () => {
      const overflows = paragraph.scrollHeight > paragraph.clientHeight + 1;
      if (!overflows && document.activeElement === buttonRef.current) {
        paragraph.focus({ preventScroll: true });
      }
      setIsOverflowing(overflows);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(paragraph);
    return () => observer.disconnect();
  }, [text, isExpanded]);

  const handleMoreClick = () => setIsExpanded((expanded) => !expanded);

  return (
    <div className={cn('fin-about', variant === 'fund' && 'is-fund', isExpanded && 'is-expanded')}>
      {variant === 'company' ? <div className="fin-fact-label">About</div> : null}
      <p id={textId} ref={textRef} className="fin-about-text" tabIndex={-1}>
        {text}
      </p>
      {isOverflowing ? (
        <button
          ref={buttonRef}
          type="button"
          className="fin-more"
          aria-expanded={isExpanded}
          aria-controls={textId}
          onClick={handleMoreClick}
        >
          {isExpanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  );
}
