// Axis labels are painted on canvas, so they can't use var(--font-ui) directly.
// next/font self-hosts Rubik under a generated family name, so the literal
// "Rubik" would not match either — read the resolved stack back off :root once.
export const CHART_AXIS_FONT_FALLBACK =
  '"Rubik", -apple-system, system-ui, "Segoe UI", Helvetica, Arial, sans-serif';

let resolvedUiFontStack: string | null = null;

export const getUiFontStack = () => {
  if (resolvedUiFontStack) return resolvedUiFontStack;
  if (typeof window === 'undefined') return CHART_AXIS_FONT_FALLBACK;
  const resolved = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue('--font-ui')
    .trim();
  if (!resolved) return CHART_AXIS_FONT_FALLBACK;
  resolvedUiFontStack = resolved;
  return resolvedUiFontStack;
};

export const getCanvasFont = (fontSize: number, fontFamily = getUiFontStack(), fontWeight = '400') =>
  `${fontWeight} ${fontSize}px ${fontFamily}`;

export const fitCanvasText = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number) => {
  if (ctx.measureText(text).width <= maxWidth) return text;

  const ellipsis = '…';
  let low = 0;
  let high = text.length;
  while (low < high) {
    const midpoint = Math.ceil((low + high) / 2);
    if (ctx.measureText(`${text.slice(0, midpoint)}${ellipsis}`).width <= maxWidth) {
      low = midpoint;
    } else {
      high = midpoint - 1;
    }
  }

  return `${text.slice(0, low)}${ellipsis}`;
};

export const getFittedCanvasFontSize = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  preferredSize: number,
  minimumSize: number,
) => {
  for (let fontSize = preferredSize; fontSize > minimumSize; fontSize -= 1) {
    ctx.font = getCanvasFont(fontSize);
    if (ctx.measureText(text).width <= maxWidth) return fontSize;
  }

  return minimumSize;
};
