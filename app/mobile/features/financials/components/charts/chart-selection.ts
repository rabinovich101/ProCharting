import { useCallback, useEffect, useSyncExternalStore } from 'react';

/**
 * The one chart selection of the app (design/DESIGN.md "Native app financials and fund Profile",
 * Selection and tooltips): which chart holds it and what it selected (a column, an arc, a point).
 * Selecting in one chart drops another's; `dismissChartSelection` drops it wherever it is.
 */
interface ChartSelectionState {
  chartId: string | null;
  value: unknown;
}

const EMPTY_SELECTION: ChartSelectionState = { chartId: null, value: null };

let selection: ChartSelectionState = EMPTY_SELECTION;
const listeners = new Set<() => void>();

const writeSelection = (next: ChartSelectionState): void => {
  selection = next;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Drops the selection, whichever chart holds it: the page scroll starting, a tab change. */
export function dismissChartSelection(): void {
  if (selection.chartId !== null) writeSelection(EMPTY_SELECTION);
}

/**
 * This chart's selection and its setter. `chartId` names the chart (`useId()`): the value is
 * `null` while another chart, or none, holds the selection. Setting a value takes the selection
 * from any other chart; setting `null` (a tap that hits nothing, a second tap, a pager) drops it
 * wherever it is, so a tap on another chart always dismisses. A chart that unmounts (a pill or tab
 * change) drops its own.
 */
export function useChartSelection<T>(
  chartId: string,
): readonly [T | null, (next: T | null) => void] {
  const readSnapshot = useCallback(
    (): unknown => (selection.chartId === chartId ? selection.value : null),
    [chartId],
  );
  const value = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);

  const select = useCallback(
    (next: T | null): void => {
      if (next !== null) writeSelection({ chartId, value: next });
      else dismissChartSelection();
    },
    [chartId],
  );

  useEffect(
    () => (): void => {
      if (selection.chartId === chartId) writeSelection(EMPTY_SELECTION);
    },
    [chartId],
  );

  return [value as T | null, select] as const;
}
