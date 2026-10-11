'use client';

import { useEffect, useRef } from 'react';

import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { STATISTICS_DEFINITIONS } from '@/features/financials/lib/statistics-definitions';
import type { StatisticsRowId } from '@/features/financials/types';
import { useDismissLayer } from '@/lib/useDismissLayer';

/** The Financials view's surfaces: the view and its header, hosted in the top bar. */
const VIEW_SELECTOR = '.fin-view, .fin-header';

interface StatisticsDefinitionSheetProps {
  /** Element id, the open row button's `aria-controls`. */
  id: string;
  rowId: StatisticsRowId;
  /**
   * Close button, Esc, or focus on a control the sheet covers. `restoreFocus`: focus was inside
   * the sheet, so the tab returns it to the row's button.
   */
  onClose: (restoreFocus: boolean) => void;
}

/**
 * An Escape the sheet answers: one no other handler took, pressed in the view or its header, or
 * with focus nowhere (<body>, after a click on text). The sheet is persistent and non-modal, so an
 * Escape that closes a search or a widget bar surface must leave it open.
 */
export const isSheetEscape = (event: Pick<KeyboardEvent, 'defaultPrevented' | 'target'>) => {
  if (event.defaultPrevented) return false;
  const { target } = event;
  if (!(target instanceof Element)) return false;
  return target === target.ownerDocument.body || target.closest(VIEW_SELECTOR) !== null;
};

interface HorizontalExtent {
  left: number;
  right: number;
}

/** Rounding at ≤950px, where the sheet and the view share one width. */
const COVER_TOLERANCE_PX = 0.5;

/**
 * Whether the sheet hides a control in the view. The sheet spans the view's full height below the
 * header, so a control it covers in width lies fully under it once scrolled into view. Width only,
 * since Tab focuses an off-screen control before it scrolls it in.
 */
export const isCoveredBySheet = (control: HorizontalExtent, sheet: HorizontalExtent) =>
  control.left >= sheet.left - COVER_TOLERANCE_PX &&
  control.right <= sheet.right + COVER_TOLERANCE_PX;

/**
 * The definition sheet (financials-statistics.html, "Show definition · open"): TradingView's Help
 * Center drawer reduced to the metric's name and its definition. It covers the right half of the
 * view, full height below the header, with no scrim, so the table stays usable beside it. It is
 * positioned against `.fin-view`, never in the scroller's flow, so it can neither scroll away nor
 * grow the stage.
 */
export function StatisticsDefinitionSheet({ id, rowId, onClose }: StatisticsDefinitionSheetProps) {
  const sheetRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Read through a ref, so the focus listener subscribes once.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const definition = STATISTICS_DEFINITIONS[rowId];
  const titleId = `${id}-title`;

  // No outside-pointer dismissal: the table beside the sheet stays in use.
  useDismissLayer({
    priority: 'popup',
    onEscape: (event) => {
      if (!isSheetEscape(event)) return;
      onClose(sheetRef.current?.contains(event.target as Node) ?? false);
    },
  });

  // Focus moves into the sheet when it opens and when another row's button swaps its content.
  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, [rowId]);

  // Keyboard focus that lands on a control under the sheet (Shift+Tab back into the table, the
  // segment and the pager under the right half, every control at full width) closes it, and focus
  // stays on that control.
  useEffect(() => {
    const sheet = sheetRef.current;
    const view = sheet?.closest<HTMLElement>('.fin-view');
    if (!sheet || !view) return;
    const handleFocusIn = (event: FocusEvent) => {
      if (!(event.target instanceof Element) || sheet.contains(event.target)) return;
      if (isCoveredBySheet(event.target.getBoundingClientRect(), sheet.getBoundingClientRect())) {
        onCloseRef.current(false);
      }
    };
    view.addEventListener('focusin', handleFocusIn);
    return () => view.removeEventListener('focusin', handleFocusIn);
  }, []);

  // Focusable, so a press on its text keeps focus in the sheet: focus would otherwise move to the
  // scroller around it, which the sheet covers at ≤950px and which Esc would treat as outside.
  return (
    <aside
      ref={sheetRef}
      id={id}
      className="fin-sheet"
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <button
        ref={closeRef}
        type="button"
        className="fin-icon-btn fin-sheet-close"
        aria-label="Close definition"
        onClick={() => onClose(true)}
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
