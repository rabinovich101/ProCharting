'use client';

import { useEffect, useRef } from 'react';

import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { STATISTICS_DEFINITIONS } from '@/features/financials/lib/statistics-definitions';
import type { StatisticsRowId } from '@/features/financials/types';
import { useDismissLayer } from '@/lib/useDismissLayer';

interface StatisticsDefinitionSheetProps {
  /** Element id, the open row button's `aria-controls`. */
  id: string;
  rowId: StatisticsRowId;
  /** Close button or Esc; the tab returns focus to the row's button. */
  onClose: () => void;
}

/**
 * The definition sheet (financials-statistics.html, "Show definition · open"): TradingView's Help
 * Center drawer reduced to the metric's name and its definition. It covers the right half of the
 * view, full height, with no scrim, so the table stays usable beside it. It is positioned against
 * `.fin-view`, never in the scroller's flow, so it can neither scroll away nor grow the stage.
 */
export function StatisticsDefinitionSheet({ id, rowId, onClose }: StatisticsDefinitionSheetProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const definition = STATISTICS_DEFINITIONS[rowId];
  const titleId = `${id}-title`;

  // No outside-pointer dismissal: the table beside the sheet stays in use.
  useDismissLayer({ priority: 'popup', onEscape: onClose });

  // Focus moves into the sheet when it opens and when another row's button swaps its content.
  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, [rowId]);

  return (
    <aside id={id} className="fin-sheet" role="dialog" aria-labelledby={titleId}>
      <button
        ref={closeRef}
        type="button"
        className="fin-icon-btn fin-sheet-close"
        aria-label="Close definition"
        onClick={onClose}
      >
        <FinancialsIcon name="close" />
      </button>
      <h2 className="fin-sheet-title" id={titleId}>
        {definition.title}
      </h2>
      <p>{definition.text}</p>
    </aside>
  );
}
