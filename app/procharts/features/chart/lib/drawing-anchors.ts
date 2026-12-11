import type { ChartDrawingAnchor } from '@/features/chart/types/drawings';
import type { Candle } from '@/features/chart/types/market';
import { getLogicalIndexAtTime, getTimeAtVirtualIndex } from '@/features/chart/lib/bar-index';

export { getTimeAtVirtualIndex };

/**
 * Projects a drawing anchor between the logical-index axis the chart draws on and the
 * wall-clock time it was stored at (`bar-index.ts`). The two directions must stay exact
 * inverses: dragging and duplicating round-trip index -> time -> index.
 */
export const getDrawingAnchorTime = (anchor: ChartDrawingAnchor, candles: Candle[], intervalMs: number) =>
  Number.isFinite(anchor.time)
    ? anchor.time!
    : getTimeAtVirtualIndex(anchor.logicalIndex, candles, intervalMs);
export const getDrawingAnchorLogicalIndex = (anchor: ChartDrawingAnchor, candles: Candle[], intervalMs: number) =>
  Number.isFinite(anchor.time)
    ? getLogicalIndexAtTime(anchor.time!, candles, intervalMs)
    : anchor.logicalIndex;
