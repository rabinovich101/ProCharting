'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';

/**
 * About (financials-overview.html): the text collapsed to three lines by height (max-height 72, no
 * ellipsis) with "Show more" at the end of line 3 over the fade; expanded, the whole text and a
 * static "Show less" 8px under it. The control is left out when the text fits. The parent remounts
 * it per symbol, so a new company opens collapsed.
 */
export function CompanyAbout({ text }: { text: string }) {
  const textId = useId();
  const textRef = useRef<HTMLParagraphElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  // Nearly every description overflows, so the first paint draws the control and the measure
  // drops it for a text that fits.
  const [isOverflowing, setIsOverflowing] = useState(true);

  // Measured collapsed only: expanded, the text has no max-height to overflow.
  useLayoutEffect(() => {
    const paragraph = textRef.current;
    if (!paragraph || isExpanded) return;
    const measure = () => setIsOverflowing(paragraph.scrollHeight > paragraph.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(paragraph);
    return () => observer.disconnect();
  }, [text, isExpanded]);

  const handleMoreClick = () => setIsExpanded((expanded) => !expanded);

  return (
    <div className={cn('fin-about', isExpanded && 'is-expanded')}>
      <div className="fin-fact-label">About</div>
      <p id={textId} ref={textRef} className="fin-about-text">
        {text}
      </p>
      {isOverflowing ? (
        <button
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
