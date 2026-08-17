/**
 * Layout for the text-family drawings (text, note, callout, comment, signpost, pin, price
 * label, table, image/post/idea cards): `getTextDrawingRenderModel` turns a drawing plus its
 * screen-space anchors into the boxes, polygons, text blocks, images and hit targets the
 * canvas painter and the inline editor both read.
 *
 * Everything here is pure geometry over a `ChartDrawing`, with no component state, so the
 * measurement context cache is module-scoped the way `resolvedUiFontStack` is in
 * `lib/canvas-text.ts`. Only the entry point, the table limits and the four card constants
 * with callers left in `ChartWorkspace` are exported; the measuring helpers stay private.
 */
import { getUiFontStack } from '@/features/chart/lib/canvas-text';
import { hexToRgba } from '@/features/chart/lib/color';
import { clamp } from '@/features/chart/lib/math';
import { formatPrice } from '@/features/chart/lib/price-format';
import { getIconGlyphById, ICON_TOKEN_PREFIX, iconSvgDataUrl } from '@/features/chart/data/icon-data';
import { twemojiSvgUrl } from '@/features/chart/data/emoji-data';
import { DEFAULT_EMOJI_DRAWING_VALUE } from '@/features/chart/data/drawing-tool-catalog';
import type { ChartDrawing } from '@/features/chart/types/drawings';

export const TEXT_TABLE_DEFAULT_ROWS = 3;
export const TEXT_TABLE_DEFAULT_COLS = 3;
export const TEXT_TABLE_MAX_ROWS = 10;
export const TEXT_TABLE_MAX_COLS = 10;
const EMOJI_DRAWING_FONT_STACK =
  '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", system-ui, -apple-system, BlinkMacSystemFont, sans-serif';
// Resolves an icon-tool drawing's stored token to an image source. Emoji/sticker
// glyphs render through Twemoji (consistent across platforms); `icon:` tokens
// render the recolorable vector set. The native emoji char doubles as the
// fallback drawn while the Twemoji SVG is still loading.
const resolveIconDrawingImage = (drawing: ChartDrawing): { src: string; fallbackText: string | null } => {
  const token = (drawing.text || '').trim();
  if (token.startsWith(ICON_TOKEN_PREFIX)) {
    const glyph = getIconGlyphById(token.slice(ICON_TOKEN_PREFIX.length));
    if (glyph) {
      return { src: iconSvgDataUrl(glyph.svg, drawing.textColor || '#2962ff'), fallbackText: null };
    }
  }
  const emoji = token.length > 0 ? token : DEFAULT_EMOJI_DRAWING_VALUE;
  return { src: twemojiSvgUrl(emoji), fallbackText: emoji };
};
const TEXT_DRAWING_CARD_BG = '#ffffff';
export const TEXT_DRAWING_CARD_BORDER = '#d1d4dc';
export const TEXT_DRAWING_CARD_TEXT = '#131722';
export const TEXT_DRAWING_PLACEHOLDER = 'Add text';
export const TEXT_DRAWING_LINE_HEIGHT_RATIO = 1.35;
const TEXT_DRAWING_MAX_LINE_WIDTH = 400;

let textDrawingMeasureCtx: CanvasRenderingContext2D | null = null;
const measureTextDrawingWidth = (text: string, font: string) => {
  if (typeof document === 'undefined') return text.length * 7;
  if (!textDrawingMeasureCtx) {
    textDrawingMeasureCtx = document.createElement('canvas').getContext('2d');
  }
  if (!textDrawingMeasureCtx) return text.length * 7;
  textDrawingMeasureCtx.font = font;
  return textDrawingMeasureCtx.measureText(text).width;
};

const buildTextDrawingFont = (drawing: ChartDrawing, sizeOverride?: number) =>
  `${drawing.textItalic ? 'italic ' : ''}${drawing.textBold ? '700' : '400'} ${sizeOverride ?? drawing.textSize}px ${getUiFontStack()}`;

export interface TextDrawingPoint {
  x: number;
  y: number;
}

export interface TextDrawingRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextDrawingTextBlock {
  lines: string[];
  x: number;
  y: number;
  lineHeight: number;
  font: string;
  color: string;
  align: 'left' | 'center';
  placeholder: boolean;
}

export interface TextDrawingRenderModel {
  boxes: Array<TextDrawingRect & { r: number; fill: string | null; stroke: string | null; strokeWidth?: number; shadow?: boolean }>;
  polygons: Array<{ points: TextDrawingPoint[]; fill: string | null; stroke: string | null }>;
  lines: Array<{ start: TextDrawingPoint; end: TextDrawingPoint; color: string; width: number; dash?: number[] }>;
  circles: Array<{ x: number; y: number; r: number; fill: string | null; stroke: string | null; strokeWidth?: number }>;
  texts: TextDrawingTextBlock[];
  images: Array<
    TextDrawingRect & { src: string; fallbackText: string | null; fallbackFont?: string; fallbackColor?: string }
  >;
  gridLines: Array<{ start: TextDrawingPoint; end: TextDrawingPoint }>;
  hitRects: TextDrawingRect[];
  hitSegments: Array<{ start: TextDrawingPoint; end: TextDrawingPoint }>;
  selectionRect: TextDrawingRect | null;
  editorRect: TextDrawingRect | null;
  editorTextIndex: number | null;
  tableCellRects: TextDrawingRect[][] | null;
}

export interface TextDrawingModelOptions {
  mutedTextColor: string;
  popupVisible?: boolean;
  editingCell?: { row: number; col: number } | null;
}

const splitTextDrawingLines = (text: string) => {
  const lines = text.replace(/\r/g, '').split('\n');
  return lines.length > 0 ? lines : [''];
};

const measureTextDrawingBlock = (lines: string[], font: string, textSize: number) => {
  const lineHeight = Math.round(textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO);
  const width = Math.min(
    TEXT_DRAWING_MAX_LINE_WIDTH,
    Math.max(...lines.map((line) => measureTextDrawingWidth(line, font)), 8)
  );
  return { width, height: lines.length * lineHeight, lineHeight };
};

const nearestPointOnTextDrawingRect = (rect: TextDrawingRect, point: TextDrawingPoint): TextDrawingPoint => ({
  x: clamp(point.x, rect.x, rect.x + rect.w),
  y: clamp(point.y, rect.y, rect.y + rect.h),
});

export const getTextDrawingRenderModel = (
  drawing: ChartDrawing,
  points: TextDrawingPoint[],
  options: TextDrawingModelOptions
): TextDrawingRenderModel => {
  const model: TextDrawingRenderModel = {
    boxes: [],
    polygons: [],
    lines: [],
    circles: [],
    texts: [],
    images: [],
    gridLines: [],
    hitRects: [],
    hitSegments: [],
    selectionRect: null,
    editorRect: null,
    editorTextIndex: null,
    tableCellRects: null,
  };
  const [p0, p1] = points;
  if (!p0) return model;

  const font = buildTextDrawingFont(drawing);
  const rawText =
    drawing.kind === 'emoji' && drawing.text.trim().length === 0 ? DEFAULT_EMOJI_DRAWING_VALUE : drawing.text;
  const hasText = rawText.trim().length > 0;
  const textLines = hasText ? splitTextDrawingLines(rawText) : [TEXT_DRAWING_PLACEHOLDER];

  if (drawing.kind === 'emoji') {
    // Emoji/sticker/icon glyphs render as square SVG images so they look identical
    // on every OS (Twemoji) and stay crisp at any size (vector icons).
    const size = Math.max(drawing.textSize, 10);
    const half = size / 2;
    const pad = 4;
    const { src, fallbackText } = resolveIconDrawingImage(drawing);
    const box: TextDrawingRect = {
      x: p0.x - half - pad,
      y: p0.y - half - pad,
      w: size + pad * 2,
      h: size + pad * 2,
    };
    model.images.push({
      x: p0.x - half,
      y: p0.y - half,
      w: size,
      h: size,
      src,
      fallbackText,
      fallbackFont: `${drawing.textBold ? '700' : '400'} ${size}px ${EMOJI_DRAWING_FONT_STACK}`,
      fallbackColor: drawing.textColor,
    });
    model.hitRects.push(box);
    model.selectionRect = box;
    return model;
  }

  if (drawing.kind === 'text') {
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const pad = 5;
    const box: TextDrawingRect = {
      x: p0.x - pad,
      y: p0.y - pad,
      w: block.width + pad * 2,
      h: block.height + pad * 2,
    };
    model.texts.push({
      lines: textLines,
      x: p0.x,
      y: p0.y,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : options.mutedTextColor,
      align: 'left',
      placeholder: !hasText,
    });
    model.hitRects.push(box);
    model.selectionRect = box;
    model.editorRect = { x: p0.x, y: p0.y, w: Math.max(block.width, 120), h: block.height };
    model.editorTextIndex = 0;
    return model;
  }

  if (drawing.kind === 'note') {
    const labelPoint = p1 ?? { x: p0.x + 36, y: p0.y };
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const padX = 9;
    const padY = 7;
    const box: TextDrawingRect = {
      x: labelPoint.x,
      y: labelPoint.y - block.height / 2 - padY,
      w: block.width + padX * 2,
      h: block.height + padY * 2,
    };
    model.lines.push({
      start: p0,
      end: nearestPointOnTextDrawingRect(box, p0),
      color: TEXT_DRAWING_CARD_BORDER,
      width: 1,
    });
    model.circles.push({ x: p0.x, y: p0.y, r: 2.4, fill: drawing.color, stroke: null });
    model.boxes.push({ ...box, r: 4, fill: TEXT_DRAWING_CARD_BG, stroke: TEXT_DRAWING_CARD_BORDER, shadow: true });
    model.texts.push({
      lines: textLines,
      x: box.x + padX,
      y: box.y + padY,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : options.mutedTextColor,
      align: 'left',
      placeholder: !hasText,
    });
    model.hitRects.push(box);
    model.hitSegments.push({ start: p0, end: labelPoint });
    model.selectionRect = box;
    model.editorRect = { x: box.x + padX, y: box.y + padY, w: Math.max(block.width, 110), h: block.height };
    model.editorTextIndex = model.texts.length - 1;
    return model;
  }

  if (drawing.kind === 'price-note') {
    const labelPoint = p1 ?? { x: p0.x + 40, y: p0.y - 24 };
    const priceText = formatPrice(drawing.anchors[0]?.price ?? 0);
    const userText = rawText.trim().replace(/\s*\n\s*/g, ' ');
    const pillText = userText.length > 0 ? `${priceText}  ${userText}` : priceText;
    const pillFont = buildTextDrawingFont(drawing);
    const textWidth = measureTextDrawingWidth(pillText, pillFont);
    const padX = 9;
    const dotRadius = 3;
    const pillHeight = drawing.textSize + 13;
    const pill: TextDrawingRect = {
      x: labelPoint.x,
      y: labelPoint.y - pillHeight / 2,
      w: textWidth + padX * 2 + dotRadius * 2 + 6,
      h: pillHeight,
    };
    model.lines.push({
      start: p0,
      end: nearestPointOnTextDrawingRect(pill, p0),
      color: drawing.color,
      width: 1,
    });
    model.circles.push({ x: p0.x, y: p0.y, r: 3, fill: null, stroke: drawing.color, strokeWidth: 1.4 });
    model.boxes.push({ ...pill, r: 4, fill: drawing.color, stroke: null });
    model.circles.push({
      x: pill.x + padX + dotRadius,
      y: pill.y + pill.h / 2,
      r: dotRadius,
      fill: '#ffffff',
      stroke: null,
    });
    model.texts.push({
      lines: [pillText],
      x: pill.x + padX + dotRadius * 2 + 6,
      y: pill.y + (pill.h - drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO) / 2,
      lineHeight: Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO),
      font: pillFont,
      color: '#ffffff',
      align: 'left',
      placeholder: false,
    });
    model.hitRects.push(pill);
    model.hitSegments.push({ start: p0, end: labelPoint });
    model.selectionRect = pill;
    return model;
  }

  if (drawing.kind === 'pin') {
    const balloonCenter = { x: p0.x, y: p0.y - 13 };
    const balloonRadius = 9;
    model.polygons.push({
      points: [
        { x: p0.x, y: p0.y },
        { x: p0.x - 5, y: balloonCenter.y + 6 },
        { x: p0.x + 5, y: balloonCenter.y + 6 },
      ],
      fill: drawing.color,
      stroke: null,
    });
    model.circles.push({ x: balloonCenter.x, y: balloonCenter.y, r: balloonRadius, fill: drawing.color, stroke: null });
    model.circles.push({ x: balloonCenter.x, y: balloonCenter.y, r: 3, fill: '#ffffff', stroke: null });
    const balloonBox: TextDrawingRect = {
      x: balloonCenter.x - balloonRadius,
      y: balloonCenter.y - balloonRadius,
      w: balloonRadius * 2,
      h: balloonRadius * 2 + 13,
    };
    model.hitRects.push(balloonBox);
    model.selectionRect = balloonBox;

    if (options.popupVisible) {
      const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
      const padX = 10;
      const padY = 8;
      const popup: TextDrawingRect = {
        x: balloonCenter.x - Math.max(block.width + padX * 2, 130) * 0.3,
        y: balloonCenter.y - balloonRadius - block.height - padY * 2 - 8,
        w: Math.max(block.width + padX * 2, 130),
        h: block.height + padY * 2,
      };
      model.boxes.push({ ...popup, r: 6, fill: TEXT_DRAWING_CARD_BG, stroke: TEXT_DRAWING_CARD_BORDER, shadow: true });
      model.texts.push({
        lines: textLines,
        x: popup.x + padX,
        y: popup.y + padY,
        lineHeight: block.lineHeight,
        font,
        color: hasText ? drawing.textColor : options.mutedTextColor,
        align: 'left',
        placeholder: !hasText,
      });
      model.hitRects.push(popup);
      model.editorRect = { x: popup.x + padX, y: popup.y + padY, w: popup.w - padX * 2, h: block.height };
      model.editorTextIndex = model.texts.length - 1;
    }
    return model;
  }

  if (drawing.kind === 'table') {
    const corner = p1 ?? { x: p0.x + 160, y: p0.y + 90 };
    const rect: TextDrawingRect = {
      x: Math.min(p0.x, corner.x),
      y: Math.min(p0.y, corner.y),
      w: Math.max(24, Math.abs(corner.x - p0.x)),
      h: Math.max(24, Math.abs(corner.y - p0.y)),
    };
    const rows = clamp(drawing.tableRows ?? TEXT_TABLE_DEFAULT_ROWS, 1, TEXT_TABLE_MAX_ROWS);
    const cols = clamp(drawing.tableCols ?? TEXT_TABLE_DEFAULT_COLS, 1, TEXT_TABLE_MAX_COLS);
    model.boxes.push({ ...rect, r: 2, fill: TEXT_DRAWING_CARD_BG, stroke: TEXT_DRAWING_CARD_BORDER });
    const cellWidth = rect.w / cols;
    const cellHeight = rect.h / rows;
    for (let col = 1; col < cols; col += 1) {
      model.gridLines.push({
        start: { x: rect.x + col * cellWidth, y: rect.y },
        end: { x: rect.x + col * cellWidth, y: rect.y + rect.h },
      });
    }
    for (let row = 1; row < rows; row += 1) {
      model.gridLines.push({
        start: { x: rect.x, y: rect.y + row * cellHeight },
        end: { x: rect.x + rect.w, y: rect.y + row * cellHeight },
      });
    }
    const cellRects: TextDrawingRect[][] = [];
    const cellPad = 6;
    for (let row = 0; row < rows; row += 1) {
      const rowRects: TextDrawingRect[] = [];
      for (let col = 0; col < cols; col += 1) {
        const cellRect: TextDrawingRect = {
          x: rect.x + col * cellWidth,
          y: rect.y + row * cellHeight,
          w: cellWidth,
          h: cellHeight,
        };
        rowRects.push(cellRect);
        const cellText = drawing.tableCells?.[row]?.[col] ?? '';
        const isEditingCell = options.editingCell?.row === row && options.editingCell?.col === col;
        if (cellText.trim().length > 0 && !isEditingCell) {
          model.texts.push({
            lines: splitTextDrawingLines(cellText),
            x: cellRect.x + cellPad,
            y: cellRect.y + cellPad,
            lineHeight: Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO),
            font,
            color: drawing.textColor,
            align: 'left',
            placeholder: false,
          });
        }
        if (isEditingCell) {
          model.editorRect = {
            x: cellRect.x + cellPad,
            y: cellRect.y + cellPad,
            w: cellRect.w - cellPad * 2,
            h: cellRect.h - cellPad * 2,
          };
        }
      }
      cellRects.push(rowRects);
    }
    model.tableCellRects = cellRects;
    model.hitRects.push(rect);
    model.selectionRect = rect;
    return model;
  }

  if (drawing.kind === 'callout') {
    const bubbleCenter = p1 ?? { x: p0.x + 70, y: p0.y - 50 };
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const padX = 12;
    const padY = 9;
    const bubble: TextDrawingRect = {
      x: bubbleCenter.x - Math.max(block.width + padX * 2, 76) / 2,
      y: bubbleCenter.y - (block.height + padY * 2) / 2,
      w: Math.max(block.width + padX * 2, 76),
      h: block.height + padY * 2,
    };
    const tailBase = nearestPointOnTextDrawingRect(bubble, p0);
    const tailDeltaX = p0.x - tailBase.x;
    const tailDeltaY = p0.y - tailBase.y;
    const tailLength = Math.hypot(tailDeltaX, tailDeltaY) || 1;
    const perpX = (-tailDeltaY / tailLength) * 7;
    const perpY = (tailDeltaX / tailLength) * 7;
    if (tailLength > 4) {
      model.polygons.push({
        points: [
          { x: p0.x, y: p0.y },
          { x: tailBase.x + perpX, y: tailBase.y + perpY },
          { x: tailBase.x - perpX, y: tailBase.y - perpY },
        ],
        fill: drawing.color,
        stroke: null,
      });
    }
    model.boxes.push({
      ...bubble,
      r: 6,
      fill: hexToRgba(drawing.color, drawing.opacity),
      stroke: drawing.color,
      strokeWidth: 1,
    });
    model.texts.push({
      lines: textLines,
      x: bubble.x + bubble.w / 2,
      y: bubble.y + padY,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : 'rgba(255, 255, 255, 0.75)',
      align: 'center',
      placeholder: !hasText,
    });
    model.hitRects.push(bubble);
    model.hitSegments.push({ start: p0, end: tailBase });
    model.circles.push({ x: p0.x, y: p0.y, r: 2.4, fill: drawing.color, stroke: null });
    model.selectionRect = bubble;
    model.editorRect = { x: bubble.x + padX, y: bubble.y + padY, w: bubble.w - padX * 2, h: block.height };
    model.editorTextIndex = model.texts.length - 1;
    return model;
  }

  if (drawing.kind === 'comment') {
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const padX = 12;
    const padY = 8;
    const pill: TextDrawingRect = {
      x: p0.x - 6,
      y: p0.y - 10 - (block.height + padY * 2),
      w: Math.max(block.width + padX * 2, 60),
      h: block.height + padY * 2,
    };
    model.polygons.push({
      points: [
        { x: p0.x, y: p0.y },
        { x: p0.x + 4, y: pill.y + pill.h - 1 },
        { x: p0.x + 16, y: pill.y + pill.h - 1 },
      ],
      fill: drawing.color,
      stroke: null,
    });
    model.boxes.push({ ...pill, r: Math.min(12, pill.h / 2), fill: drawing.color, stroke: null });
    model.texts.push({
      lines: textLines,
      x: pill.x + padX,
      y: pill.y + padY,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : 'rgba(255, 255, 255, 0.75)',
      align: 'left',
      placeholder: !hasText,
    });
    model.hitRects.push(pill);
    model.hitRects.push({ x: p0.x - 4, y: pill.y + pill.h - 2, w: 22, h: p0.y - (pill.y + pill.h) + 4 });
    model.selectionRect = pill;
    model.editorRect = { x: pill.x + padX, y: pill.y + padY, w: Math.max(block.width, 90), h: block.height };
    model.editorTextIndex = model.texts.length - 1;
    return model;
  }

  if (drawing.kind === 'price-label') {
    const labelPoint = p1 ?? { x: p0.x + 34, y: p0.y - 30 };
    const priceText = formatPrice(drawing.anchors[0]?.price ?? 0);
    const labelFont = `${drawing.textItalic ? 'italic ' : ''}700 ${drawing.textSize}px ${getUiFontStack()}`;
    const textWidth = measureTextDrawingWidth(priceText, labelFont);
    const padX = 9;
    const labelHeight = drawing.textSize + 13;
    const box: TextDrawingRect = {
      x: labelPoint.x - (textWidth + padX * 2) / 2,
      y: labelPoint.y - labelHeight / 2,
      w: textWidth + padX * 2,
      h: labelHeight,
    };
    model.lines.push({
      start: p0,
      end: nearestPointOnTextDrawingRect(box, p0),
      color: drawing.color,
      width: 1,
    });
    model.circles.push({ x: p0.x, y: p0.y, r: 3, fill: null, stroke: drawing.color, strokeWidth: 1.4 });
    model.boxes.push({ ...box, r: 5, fill: drawing.color, stroke: null });
    model.texts.push({
      lines: [priceText],
      x: box.x + box.w / 2,
      y: box.y + (box.h - drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO) / 2,
      lineHeight: Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO),
      font: labelFont,
      color: '#ffffff',
      align: 'center',
      placeholder: false,
    });
    model.hitRects.push(box);
    model.hitSegments.push({ start: p0, end: labelPoint });
    model.selectionRect = box;
    return model;
  }

  if (drawing.kind === 'signpost') {
    const stemTop = { x: p0.x, y: p0.y - 44 };
    const block = measureTextDrawingBlock(textLines, font, drawing.textSize);
    const textRect: TextDrawingRect = {
      x: p0.x - block.width / 2 - 4,
      y: stemTop.y - block.height - 6,
      w: block.width + 8,
      h: block.height + 4,
    };
    model.lines.push({ start: p0, end: stemTop, color: drawing.color, width: 1 });
    model.circles.push({ x: p0.x, y: p0.y, r: 2.4, fill: drawing.color, stroke: null });
    model.texts.push({
      lines: textLines,
      x: p0.x,
      y: textRect.y + 2,
      lineHeight: block.lineHeight,
      font,
      color: hasText ? drawing.textColor : options.mutedTextColor,
      align: 'center',
      placeholder: !hasText,
    });
    model.hitRects.push(textRect);
    model.hitSegments.push({ start: p0, end: stemTop });
    model.selectionRect = textRect;
    model.editorRect = { x: textRect.x + 4, y: textRect.y + 2, w: Math.max(block.width, 110), h: block.height };
    model.editorTextIndex = model.texts.length - 1;
    return model;
  }

  if (drawing.kind === 'flag-mark') {
    const poleTop = { x: p0.x, y: p0.y - 20 };
    model.lines.push({ start: p0, end: poleTop, color: drawing.color, width: 1.6 });
    model.polygons.push({
      points: [
        { x: p0.x, y: poleTop.y },
        { x: p0.x + 14, y: poleTop.y + 4.5 },
        { x: p0.x, y: poleTop.y + 9 },
      ],
      fill: drawing.color,
      stroke: null,
    });
    const flagBox: TextDrawingRect = { x: p0.x - 3, y: poleTop.y - 2, w: 19, h: 24 };
    model.hitRects.push(flagBox);
    model.selectionRect = flagBox;
    return model;
  }

  if (drawing.kind === 'image') {
    const corner = p1 ?? { x: p0.x + 120, y: p0.y + 90 };
    const rect: TextDrawingRect = {
      x: Math.min(p0.x, corner.x),
      y: Math.min(p0.y, corner.y),
      w: Math.max(16, Math.abs(corner.x - p0.x)),
      h: Math.max(16, Math.abs(corner.y - p0.y)),
    };
    model.hitRects.push(rect);
    model.selectionRect = rect;
    return model;
  }

  if (drawing.kind === 'post' || drawing.kind === 'idea') {
    const isIdea = drawing.kind === 'idea';
    const title = isIdea
      ? hasText
        ? splitTextDrawingLines(rawText)[0]!
        : 'Idea'
      : drawing.contentMeta && drawing.contentMeta.length > 0
        ? drawing.contentMeta
        : 'Post';
    const subtitle = isIdea
      ? drawing.contentMeta ?? ''
      : (drawing.contentUrl ?? '').replace(/^https?:\/\//, '').slice(0, 42);
    const titleFont = `${drawing.textItalic ? 'italic ' : ''}700 ${drawing.textSize}px ${getUiFontStack()}`;
    const subtitleSize = Math.max(10, drawing.textSize - 3);
    const subtitleFont = `400 ${subtitleSize}px ${getUiFontStack()}`;
    const padX = 12;
    const padY = 9;
    const glyphWidth = 26;
    const titleLineHeight = Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO);
    const subtitleLineHeight = Math.round(subtitleSize * TEXT_DRAWING_LINE_HEIGHT_RATIO);
    const textWidth = Math.min(
      260,
      Math.max(measureTextDrawingWidth(title, titleFont), measureTextDrawingWidth(subtitle, subtitleFont), 64)
    );
    const card: TextDrawingRect = {
      x: p0.x,
      y: p0.y,
      w: glyphWidth + textWidth + padX * 2,
      h: titleLineHeight + (subtitle ? subtitleLineHeight : 0) + padY * 2,
    };
    model.boxes.push({ ...card, r: 8, fill: TEXT_DRAWING_CARD_BG, stroke: TEXT_DRAWING_CARD_BORDER, shadow: true });
    model.texts.push({
      lines: [isIdea ? '💡' : 'X'],
      x: card.x + padX,
      y: card.y + padY + (subtitle ? subtitleLineHeight / 2 : 0),
      lineHeight: titleLineHeight,
      font: `700 ${drawing.textSize + 2}px ${getUiFontStack()}`,
      color: '#0f1419',
      align: 'left',
      placeholder: false,
    });
    const titleIndex = model.texts.length;
    model.texts.push({
      lines: [title],
      x: card.x + padX + glyphWidth,
      y: card.y + padY,
      lineHeight: titleLineHeight,
      font: titleFont,
      color: isIdea && !hasText ? options.mutedTextColor : TEXT_DRAWING_CARD_TEXT,
      align: 'left',
      placeholder: isIdea && !hasText,
    });
    if (subtitle) {
      model.texts.push({
        lines: [subtitle],
        x: card.x + padX + glyphWidth,
        y: card.y + padY + titleLineHeight,
        lineHeight: subtitleLineHeight,
        font: subtitleFont,
        color: options.mutedTextColor,
        align: 'left',
        placeholder: false,
      });
    }
    model.hitRects.push(card);
    model.selectionRect = card;
    if (isIdea) {
      model.editorRect = {
        x: card.x + padX + glyphWidth,
        y: card.y + padY,
        w: Math.max(textWidth, 110),
        h: titleLineHeight,
      };
      model.editorTextIndex = titleIndex;
    }
    return model;
  }

  return model;
};
