// Row heights for the chart pane stack: the price pane plus one row per visible
// oscillator indicator, expressed as percentages that always sum to 100.
//
// Extracted from `app/page.tsx` so the merge semantics that saved-layout restoration
// depends on can be unit-tested. Behavior is unchanged.

export interface ChartPaneStackSize {
  id: string;
  percent: number;
}

export const PRICE_PANE_STACK_ID = 'price';
export const DEFAULT_INDICATOR_PANE_PERCENT = 22;
export const MIN_PRICE_PANE_PERCENT = 36;
export const MIN_INDICATOR_PANE_PERCENT = 10;
// Fixed row height (px) for a collapsed pane: the slim header strip the restore
// control lives in, like TradingView's collapsed panes.
export const COLLAPSED_PANE_ROW_PX = 32;

export const createDefaultPaneStackSizes = (indicatorIds: string[]): ChartPaneStackSize[] => {
  if (indicatorIds.length === 0) {
    return [{ id: PRICE_PANE_STACK_ID, percent: 100 }];
  }

  const indicatorTotal = Math.min(100 - MIN_PRICE_PANE_PERCENT, indicatorIds.length * DEFAULT_INDICATOR_PANE_PERCENT);
  const indicatorPercent = indicatorTotal / indicatorIds.length;

  return [
    { id: PRICE_PANE_STACK_ID, percent: 100 - indicatorTotal },
    ...indicatorIds.map((id) => ({ id, percent: indicatorPercent })),
  ];
};

/**
 * Overlay saved percentages onto the stack the pane currently has.
 *
 * The current indicator id list is authoritative: saved entries for ids that are no longer
 * present are dropped and indicators with no saved entry take the default. That is what
 * lets a layout restored with a different indicator count — a different machine, a removed
 * oscillator — keep the sizes that still line up instead of failing closed.
 */
export const normalizePaneStackSizes = (
  savedSizes: ChartPaneStackSize[] | undefined,
  indicatorIds: string[]
): ChartPaneStackSize[] => {
  const defaults = createDefaultPaneStackSizes(indicatorIds);
  const savedById = new Map(savedSizes?.map((size) => [size.id, size.percent]));
  const sizes = defaults.map((defaultSize) => {
    const savedPercent = savedById.get(defaultSize.id);
    const minPercent =
      defaultSize.id === PRICE_PANE_STACK_ID
        ? MIN_PRICE_PANE_PERCENT
        : MIN_INDICATOR_PANE_PERCENT;

    return {
      id: defaultSize.id,
      percent:
        savedPercent !== undefined && Number.isFinite(savedPercent)
          ? Math.max(minPercent, savedPercent)
          : defaultSize.percent,
    };
  });
  const total = sizes.reduce((sum, size) => sum + size.percent, 0) || 100;

  return sizes.map((size) => ({ ...size, percent: (size.percent / total) * 100 }));
};

/**
 * Re-order the stack's sizes into display order. Sizes stay keyed by row id, so the
 * price pane (`price`) and every indicator row keep their saved percentages no matter
 * where the price row sits among the indicator rows. Falls back to the input order
 * when the id lists disagree (defensive; the workspace always passes the same ids).
 */
export const orderPaneStackSizes = (
  sizes: ChartPaneStackSize[],
  orderedRowIds: readonly string[]
): ChartPaneStackSize[] => {
  const sizeById = new Map(sizes.map((size) => [size.id, size]));
  const ordered = orderedRowIds
    .map((id) => sizeById.get(id))
    .filter((size): size is ChartPaneStackSize => size !== undefined);
  const orderedIdSet = new Set(orderedRowIds);
  const hasEveryRowExactlyOnce =
    sizeById.size === sizes.length &&
    orderedRowIds.length === sizes.length &&
    orderedIdSet.size === sizes.length &&
    sizes.every((size) => orderedIdSet.has(size.id));

  return hasEveryRowExactlyOnce ? ordered : sizes;
};

export interface PaneStackGridTemplateOptions {
  /** Rows rendered as a fixed slim strip instead of their flexible percentage. */
  collapsedRowIds?: ReadonlySet<string>;
  /** The row filling the whole stack; every other row collapses to zero height. */
  maximizedRowId?: string | null;
}

export const getPaneStackGridTemplateRows = (
  sizes: ChartPaneStackSize[],
  options?: PaneStackGridTemplateOptions
) => {
  const maximizedRowId =
    options?.maximizedRowId && sizes.some((size) => size.id === options.maximizedRowId)
      ? options.maximizedRowId
      : null;

  return sizes
    .flatMap((size, index) => {
      let row: string;
      if (maximizedRowId) {
        row = size.id === maximizedRowId ? 'minmax(0, 1fr)' : 'minmax(0, 0fr)';
      } else if (options?.collapsedRowIds?.has(size.id)) {
        row = `${COLLAPSED_PANE_ROW_PX}px`;
      } else {
        const rowMin = size.id === PRICE_PANE_STACK_ID ? '160px' : '54px';
        row = `minmax(${rowMin}, ${Math.max(1, size.percent).toFixed(3)}fr)`;
      }
      const gap = maximizedRowId ? '0px' : 'var(--chart-pane-gap-height)';
      return index < sizes.length - 1 ? [row, gap] : [row];
    })
    .join(' ');
};

/**
 * Zip a layout's positional `paneStackPercents` back onto the pane's live row ids.
 *
 * Sizes are persisted positionally rather than keyed by `ActiveIndicator.id` because
 * restoring a layout regenerates every indicator id, so an id-keyed map would silently
 * fall back to defaults on each reload. Indicator array order survives a save/restore
 * round trip, so position is the durable key.
 */
export const paneStackSizesFromPercents = (
  percents: number[] | undefined,
  oscillatorIds: string[]
): ChartPaneStackSize[] | null => {
  if (!Array.isArray(percents) || percents.length === 0) return null;

  const savedSizes = [PRICE_PANE_STACK_ID, ...oscillatorIds]
    .map((id, index) => ({ id, percent: percents[index] }))
    .filter((size): size is ChartPaneStackSize => Number.isFinite(size.percent));

  return normalizePaneStackSizes(savedSizes, oscillatorIds);
};
