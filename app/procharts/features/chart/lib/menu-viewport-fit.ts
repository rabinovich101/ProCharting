export interface MenuFitInput {
  /** Viewport x of the trigger's left edge. */
  anchorLeft: number;
  /** Viewport y of the trigger's bottom edge. */
  anchorBottom: number;
  /** Space left between the trigger and the menu. */
  gap: number;
  /** The menu's natural size, with no clamp applied. */
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface MenuFit {
  /** Viewport x of the menu's left edge. */
  left: number;
  /** Viewport y of the menu's top edge. */
  top: number;
  /** A forced height, set only when the menu is taller than the viewport and must scroll. */
  height: number | null;
}

/**
 * Where a fixed dropdown goes so it stays reachable on a short window. It opens under its
 * trigger; if that would cross the bottom edge it slides up until its bottom edge meets the
 * viewport's; if it is still too tall it pins to the top at viewport height and scrolls inside.
 * This is TradingView's measured behaviour for the Watchlist menu (1440x600 -> top 77,
 * 1440x560 -> top 37, 1440x520 -> top 0 with a 520px scrolling box, for a 523px menu).
 */
export const fitMenuToViewport = ({
  anchorLeft,
  anchorBottom,
  gap,
  menuWidth,
  menuHeight,
  viewportWidth,
  viewportHeight,
}: MenuFitInput): MenuFit => {
  // Left-aligned with the trigger; a long list name must not push the menu past the right edge.
  const left = Math.max(0, Math.min(anchorLeft, viewportWidth - menuWidth));
  const top = anchorBottom + gap;
  if (top + menuHeight <= viewportHeight) return { left, top, height: null };
  if (menuHeight <= viewportHeight) return { left, top: viewportHeight - menuHeight, height: null };
  return { left, top: 0, height: viewportHeight };
};
