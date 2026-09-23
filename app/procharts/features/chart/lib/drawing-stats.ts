import type { DrawingStatsPosition, DrawingStatsState } from '@/features/chart/types/drawings';
import type { ThemeName } from '@/features/chart/types/rendering';

/**
 * TradingView's trend-line stats card, the label the info line always shows and a trend line
 * shows when its stats are on. Three rows, each led by an icon:
 *
 *   −195.60 (−48.20%), −19,560           price range, percent change, change in ticks
 *   232 bars (337d), distance: 540 px    bars range, date/time range, distance
 *   -25.7º                               angle
 *
 * Distance and angle are screen quantities (CSS px, and degrees with up positive), so they change
 * with zoom exactly as TradingView's do. Row 1 prints negatives with U+2212, rows 2 and 3 with an
 * ASCII hyphen, and the angle ends in TradingView's U+00BA. A row whose stats are all off is left
 * out, and at zero length the angle row goes too. Numbers follow `locale` (the browser's when
 * unset), the same way the pane formats its prices.
 *
 * Pure: the painter and the workspace hit test build the same card from it.
 */
export type DrawingStatsIcon = 'price-range' | 'bars-range' | 'angle';
export interface DrawingStatsRow {
  icon: DrawingStatsIcon;
  text: string;
}
export interface DrawingStatsInput {
  stats: DrawingStatsState;
  firstPrice: number;
  secondPrice: number;
  firstBar: number;
  secondBar: number;
  /** Signed time from the first anchor's bar to the second's. */
  spanMs: number;
  /** Daily and longer bars print the span as whole calendar days. */
  spanInDays: boolean;
  start: { x: number; y: number };
  end: { x: number; y: number };
  priceTick: number;
  /** Formats a non-negative price magnitude with the pane's precision. */
  formatPrice: (value: number) => string;
  locale?: string;
}

const UNICODE_MINUS = '−';
const DAY_MS = 86_400_000;
const formatSpan = (spanMs: number, spanInDays: boolean, groupThousands: (value: number) => string) => {
  const sign = spanMs < 0 ? '-' : '';
  const magnitude = Math.abs(spanMs);
  if (spanInDays) {
    const days = Math.round(magnitude / DAY_MS);
    return days === 0 ? '' : `${sign}${groupThousands(days)}d`;
  }

  const totalSeconds = Math.round(magnitude / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [
    days > 0 ? `${groupThousands(days)}d` : null,
    hours > 0 ? `${hours}h` : null,
    minutes > 0 ? `${minutes}m` : null,
    seconds > 0 ? `${seconds}s` : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? '' : `${sign}${parts.join(' ')}`;
};

export const buildDrawingStatsRows = ({
  stats,
  firstPrice,
  secondPrice,
  firstBar,
  secondBar,
  spanMs,
  spanInDays,
  start,
  end,
  priceTick,
  formatPrice,
  locale,
}: DrawingStatsInput): DrawingStatsRow[] => {
  const rows: DrawingStatsRow[] = [];
  const groupThousands = (value: number) => value.toLocaleString(locale);
  const formatPercent = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatAngle = new Intl.NumberFormat(locale, { maximumFractionDigits: 2, useGrouping: false });

  const priceDelta = secondPrice - firstPrice;
  const priceSign = priceDelta < 0 ? UNICODE_MINUS : '';
  const percent = firstPrice !== 0 ? (Math.abs(priceDelta) / Math.abs(firstPrice)) * 100 : 0;
  const percentText = `${priceSign}${formatPercent.format(percent)}%`;
  const ticks = priceTick > 0 ? Math.round(Math.abs(priceDelta) / priceTick) : 0;
  const priceHead = stats.priceRange ? `${priceSign}${formatPrice(Math.abs(priceDelta))}` : '';
  const priceBody = stats.percentChange ? (priceHead ? `${priceHead} (${percentText})` : percentText) : priceHead;
  const priceRow = stats.change
    ? [priceBody, `${ticks === 0 ? '' : priceSign}${groupThousands(ticks)}`].filter(Boolean).join(', ')
    : priceBody;
  if (priceRow) rows.push({ icon: 'price-range', text: priceRow });

  const bars = secondBar - firstBar;
  const span = stats.dateTimeRange ? formatSpan(spanMs, spanInDays, groupThousands) : '';
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.round(Math.hypot(dx, dy));
  const barsHead = stats.barsRange ? `${bars} bars` : '';
  const barsBody = span ? (barsHead ? `${barsHead} (${span})` : span) : barsHead;
  const barsRow = [barsBody, stats.distance ? `distance: ${groupThousands(distance)} px` : '']
    .filter(Boolean)
    .join(', ');
  if (barsRow) rows.push({ icon: 'bars-range', text: barsRow });

  if (stats.angle && distance > 0) {
    // Screen y grows downward, so a line rising on screen has a positive angle. A flat line
    // drawn leftward is 180, not -180: TradingView's range is (-180, 180].
    const degrees = (Math.atan2(dy === 0 ? 0 : -dy, dx) * 180) / Math.PI;
    rows.push({ icon: 'angle', text: `${formatAngle.format(Math.round(degrees * 100) / 100)}\u00ba` });
  }

  return rows;
};

export const DRAWING_STATS_CARD_FONT_SIZE = 12;
const CARD_PADDING = 12;
const CARD_ROW_HEIGHT = 18;
const CARD_ROW_GAP = 8;
export const DRAWING_STATS_CARD_ICON_SIZE = 18;
const CARD_ICON_GAP = 12;
const CARD_OFFSET = 12;
export const DRAWING_STATS_CARD_RADIUS = 4;
// TradingView's card: a light grey (dark in the dark theme) at 90%, no border. Mirrored as
// `--chart-drawing-stats-bg` / `--chart-drawing-stats-ink` in design/tokens.css.
export const DRAWING_STATS_CARD_COLORS: Record<ThemeName, { background: string; ink: string }> = {
  light: { background: 'rgba(242, 242, 242, 0.9)', ink: '#0f0f0f' },
  dark: { background: 'rgba(70, 70, 70, 0.9)', ink: '#ffffff' },
};

export interface DrawingStatsCardLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  rows: Array<{ iconX: number; textX: number; centerY: number }>;
}
/**
 * Places the card. `center` is TradingView's Center: 12px right of the segment midpoint, above
 * the midpoint when the line falls to the right or rises to the left, below it otherwise, so the
 * card sits on the side the segment does not cross. It is not clamped to the pane, as in
 * TradingView. `above`, `below` and `right` keep this chart's older offsets, clamped.
 */
export const getDrawingStatsCardLayout = (
  textWidths: number[],
  start: { x: number; y: number },
  end: { x: number; y: number },
  position: DrawingStatsPosition,
  bounds: { left: number; top: number; width: number; height: number }
): DrawingStatsCardLayout | null => {
  if (textWidths.length === 0) return null;

  let width = Math.max(...textWidths) + CARD_PADDING + DRAWING_STATS_CARD_ICON_SIZE + CARD_ICON_GAP + CARD_PADDING;
  // TradingView keeps the card an even number of pixels wide, rounding to decide.
  if (Math.round(width) % 2 !== 0) width += 1;
  const height =
    textWidths.length * CARD_ROW_HEIGHT + (textWidths.length - 1) * CARD_ROW_GAP + CARD_PADDING * 2;
  const midX = (start.x + end.x) / 2;
  const midY = (start.y + end.y) / 2;

  let x: number;
  let y: number;
  if (position === 'center') {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const above = (dx > 0 && dy > 0) || (dx < 0 && dy < 0);
    x = midX + CARD_OFFSET;
    y = above ? Math.floor(midY - CARD_OFFSET - height) : Math.floor(midY + CARD_OFFSET);
  } else {
    const clampX = (value: number) =>
      Math.min(Math.max(value, bounds.left + 4), bounds.left + bounds.width - width - 4);
    const clampY = (value: number) =>
      Math.min(Math.max(value, bounds.top + 4), bounds.top + bounds.height - height - 4);
    x = clampX(position === 'right' ? midX + 14 : midX - width / 2);
    y = clampY(position === 'above' ? midY - height - 14 : position === 'right' ? midY - height / 2 : midY + 14);
  }

  return {
    x,
    y,
    width,
    height,
    rows: textWidths.map((_, index) => ({
      iconX: x + CARD_PADDING,
      textX: x + CARD_PADDING + DRAWING_STATS_CARD_ICON_SIZE + CARD_ICON_GAP,
      centerY: y + CARD_PADDING + index * (CARD_ROW_HEIGHT + CARD_ROW_GAP) + CARD_ROW_HEIGHT / 2,
    })),
  };
};
