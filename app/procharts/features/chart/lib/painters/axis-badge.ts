import {
  fitCanvasText,
  getCanvasFont,
  getFittedCanvasFontSize,
  getUiFontStack,
} from '@/features/chart/lib/canvas-text';

/**
 * Spec: DESIGN.md § Price-axis badges. Every boxed value on the price and time
 * scales — the live price, the crosshair readout, drawing labels, the symbol tag,
 * previous close, visible high/low — is this one band in a different skin, so the
 * geometry lives here once instead of in the six `fillRect` + `fillText` pairs it
 * replaces.
 */
export const AXIS_BADGE_HEIGHT = 22;
export const AXIS_BADGE_GAP = 2;
/** One badge plus the gap below it — the vertical slot a badge claims in the stack. */
export const AXIS_BADGE_SLOT = AXIS_BADGE_HEIGHT + AXIS_BADGE_GAP;
/** The bar-close countdown's own row, stacked under a full-height value row. */
export const AXIS_BADGE_SUBTEXT_HEIGHT = 14;
export const AXIS_BADGE_TALL_HEIGHT = AXIS_BADGE_HEIGHT + AXIS_BADGE_SUBTEXT_HEIGHT;
const AXIS_BADGE_SUBTEXT_FONT_SIZE = 11;
const AXIS_BADGE_SUBTEXT_MIN_FONT_SIZE = 9;
const AXIS_BADGE_SUBTEXT_OPACITY = 0.84;

/**
 * Canvas chrome sits one step below the interface text scale, and steps down again
 * on a narrow pane. The sizes are named here so the axis *width* measurement cannot
 * disagree with the text it measured — the painters keep their own `compactChart`,
 * which is derived from a pane width rather than the canvas width.
 */
export const AXIS_COMPACT_BREAKPOINT = 520;
export const AXIS_FONT_SIZE = 14;
export const AXIS_FONT_SIZE_COMPACT = 13;
export const getAxisFontSize = (canvasWidth: number) =>
  canvasWidth < AXIS_COMPACT_BREAKPOINT ? AXIS_FONT_SIZE_COMPACT : AXIS_FONT_SIZE;

const digitCentreCache = new Map<string, number>();

/**
 * Half the digit block's height for the current font, so a value can be centred on
 * its *ink* rather than on its em box. `textBaseline: 'middle'` centres the em box,
 * which carries descender room a line of digits never uses — it lands the value
 * ~1px high, which is exactly the misalignment that makes the price line look like
 * it passes under the digits instead of through them.
 *
 * Measured from a constant reference glyph, never from the value itself: `78,790.95`
 * has a comma below the baseline and `78790` does not, so measuring the real string
 * would bounce the value up and down as the price ticks.
 */
export const getDigitCentreOffset = (ctx: CanvasRenderingContext2D) => {
  const cached = digitCentreCache.get(ctx.font);
  if (cached !== undefined) return cached;

  const metrics = ctx.measureText('0');
  const offset = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;

  // Before the webfont resolves this measures the fallback face, so don't keep it —
  // the cache key is the font *string*, which does not change when the face swaps in.
  if (typeof document !== 'undefined' && document.fonts?.status === 'loaded') {
    digitCentreCache.set(ctx.font, offset);
  }

  return offset;
};

/** A painted band, in canvas y. Ticks inside one are omitted rather than overprinted. */
export interface AxisBadgeBand {
  top: number;
  bottom: number;
}

export interface AxisBadgeSpec {
  /** Outer-left edge of the band. */
  x: number;
  top: number;
  width: number;
  /** Defaults to `AXIS_BADGE_HEIGHT`; pass `AXIS_BADGE_TALL_HEIGHT` with a subtext. */
  height?: number;
  fill: string;
  text: string;
  textColor: string;
  textAlign: CanvasTextAlign;
  /** Where the value's aligned edge lands — the caller's already-inset axis metric. */
  textX: number;
  fontSize: number;
  fontWeight?: string;
  /** Widest the value may render before `fitCanvasText` ellipsises it. */
  maxTextWidth: number;
  opacity?: number;
  /** Second row — the bar-close countdown. Requires `AXIS_BADGE_TALL_HEIGHT`. */
  subtext?: string;
}

/**
 * The band and its value. The value is centred on its own ink at the value row's
 * centre rather than on a hand-tuned baseline offset: the band is already centred
 * on the price line, so a value that is not centred in the band makes the line
 * appear to pass under the digits it labels.
 *
 * With a `subtext`, the value keeps a full-height row at the top of the band and
 * the countdown takes the remainder — the caller anchors the *value row* on the
 * line, so the timer hangs below it instead of pushing the price off the line.
 */
export const drawAxisBadge = (ctx: CanvasRenderingContext2D, spec: AxisBadgeSpec) => {
  const height = spec.height ?? AXIS_BADGE_HEIGHT;
  const valueRowHeight = spec.subtext ? AXIS_BADGE_HEIGHT : height;

  ctx.save();
  ctx.globalAlpha = spec.opacity ?? 1;
  ctx.fillStyle = spec.fill;
  ctx.fillRect(spec.x, spec.top, spec.width, height);

  ctx.globalAlpha = 1;
  ctx.fillStyle = spec.textColor;
  ctx.font = getCanvasFont(spec.fontSize, getUiFontStack(), spec.fontWeight ?? '400');
  ctx.textAlign = spec.textAlign;
  ctx.fillText(
    fitCanvasText(ctx, spec.text, spec.maxTextWidth),
    spec.textX,
    spec.top + valueRowHeight / 2 + getDigitCentreOffset(ctx)
  );

  if (spec.subtext) {
    ctx.globalAlpha = AXIS_BADGE_SUBTEXT_OPACITY;
    const subtextFontSize = getFittedCanvasFontSize(
      ctx,
      spec.subtext,
      spec.maxTextWidth,
      AXIS_BADGE_SUBTEXT_FONT_SIZE,
      AXIS_BADGE_SUBTEXT_MIN_FONT_SIZE
    );
    ctx.font = getCanvasFont(subtextFontSize);
    ctx.fillText(
      fitCanvasText(ctx, spec.subtext, spec.maxTextWidth),
      spec.textX,
      spec.top + valueRowHeight + (height - valueRowHeight) / 2 + getDigitCentreOffset(ctx)
    );
  }

  ctx.restore();
};

/** True when a tick at `y` would be painted over an already-drawn badge. */
export const isCoveredByAxisBadge = (y: number, bands: readonly AxisBadgeBand[]) =>
  bands.some((band) => y >= band.top && y <= band.bottom);
