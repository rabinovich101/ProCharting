/**
 * Which indicator pane a drawing belongs to. The pane is named by the indicator's id, which a
 * saved layout keeps, plus a scope, because two unrelated layouts can hold the same id. A copy of
 * a layout keeps the scope of its original, so the two share these drawings as they share the
 * ones on the price pane.
 */
interface ScopedLayout {
  id: string;
  indicatorScope?: string;
}

interface IndicatorDrawing {
  indicatorId?: string;
  indicatorScope?: string;
}

interface IdentifiedIndicator {
  id: string;
  definitionId: string;
}

/** Layout ids repeat between accounts (every account starts with the same default one). */
export const getDefaultIndicatorScope = (layoutId: string, userId: string | null) =>
  `${userId ?? 'guest'}:${layoutId}`;

export const getIndicatorScope = (layout: ScopedLayout, userId: string | null) =>
  layout.indicatorScope ?? getDefaultIndicatorScope(layout.id, userId);

/**
 * False for a drawing saved on an indicator pane before scopes existed: its indicator got a new id
 * on every load, so nothing says which pane it was drawn on.
 */
export const isDrawingInIndicatorScope = (drawing: IndicatorDrawing, scope: string | null) =>
  !drawing.indicatorId ||
  (drawing.indicatorScope !== undefined && drawing.indicatorScope === scope);

/**
 * Keeps the saved ids, so that drawings find their pane again. An id that is missing or used
 * twice names no single indicator; those get one built from the layout and their position, which
 * is the same on every load.
 */
export const resolveIndicatorIds = <Indicator extends IdentifiedIndicator>(
  indicators: readonly Indicator[],
  layoutId: string,
): Indicator[] => {
  const uses = new Map<string, number>();
  for (const { id } of indicators) uses.set(id, (uses.get(id) ?? 0) + 1);
  const taken = new Set(uses.keys());

  return indicators.map((indicator, index) => {
    if (typeof indicator.id === 'string' && indicator.id && uses.get(indicator.id) === 1) {
      return indicator;
    }
    let id = `${indicator.definitionId}-${layoutId}-${index}`;
    while (taken.has(id)) id = `${id}-x`;
    taken.add(id);
    return { ...indicator, id };
  });
};
