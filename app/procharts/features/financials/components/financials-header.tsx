'use client';

import { useEffect, useRef, type ReactNode } from 'react';

import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import type { MetricsEntry } from '@/features/financials/types';

/** Hosted inside `header.chart-topbar`. */
export interface FinancialsHeaderProps {
  /** Company or fund name. */
  title: string;
  kind: MetricsEntry;
  /** The symbol's image (the widget bar's SymbolLogo), laid over the name's letter at 20px. */
  logo: ReactNode;
  /** Width of the widget bar column, so Back to chart ends where the analysis area ends. */
  rightInset: number;
  onBack: () => void;
}

/**
 * The view's header (financials-view.html): logo, title, kind, then Back to chart. Hosted in
 * `header.chart-topbar` as an overlay over the 49px toolbar strip; it is 56px tall, so its last
 * 7px cover the top of the view (`.fin-view` pads them away). It ends `rightInset` px from the
 * right, where the analysis area ends, so its own width is the analysis area's.
 */
export function FinancialsHeader({ title, kind, logo, rightInset, onBack }: FinancialsHeaderProps) {
  const backButtonRef = useRef<HTMLButtonElement>(null);

  // Choosing Financials in the Metrics menu unmounts the focused menu item, and focus falls to
  // <body>. Land a keyboard user on Back to chart instead. Mount only, and only when focus was
  // lost: a retarget re-renders the header and must not move focus.
  useEffect(() => {
    const focused = document.activeElement;
    if (focused === null || focused === document.body) {
      backButtonRef.current?.focus({ preventScroll: true });
    }
  }, []);

  return (
    <div className="fin-header" style={{ right: rightInset }}>
      <div className="fin-header-row">
        {/* TradingView's letter logo: the name's first letter, the image over it once it loads. */}
        <span className="fin-logo" aria-hidden="true">
          {title.trim().charAt(0).toUpperCase()}
          {logo}
        </span>
        <h1 className="fin-title">
          {title}
          <span className="fin-title-kind">
            {kind === 'profile' ? '• Profile' : '• Financials'}
          </span>
        </h1>
        <span className="fin-spacer" />
        {/* The label hides below about 1000px of window; the name stays on the button. */}
        <button
          ref={backButtonRef}
          className="fin-back"
          type="button"
          aria-label="Back to chart"
          onClick={onBack}
        >
          <FinancialsIcon name="back" />
          <span className="fin-back-label">Back to chart</span>
        </button>
      </div>
    </div>
  );
}
