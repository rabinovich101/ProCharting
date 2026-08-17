import type { RefObject } from 'react';

import {
  TEXT_DRAWING_CARD_TEXT,
  TEXT_DRAWING_LINE_HEIGHT_RATIO,
  TEXT_DRAWING_PLACEHOLDER,
  getTextDrawingRenderModel,
} from '@/features/chart/lib/text-drawing-model';
import type { ChartDrawing, ChartDrawingAnchor, DrawingTextEditorState } from '@/features/chart/types/drawings';
import { DRAWING_TOOL_LABELS } from '../data/drawing-tool-catalog';

interface DrawingTextEditorProps {
  paneIndex: number;
  /** `null` = the price pane; otherwise the id of the indicator pane hosting the drawing. */
  surfaceId?: string | null;
  drawingTextEditor: DrawingTextEditorState | null;
  drawings: ChartDrawing[];
  theme: 'dark' | 'light';
  drawingTextEditorInputRef: RefObject<HTMLTextAreaElement | null>;
  getDrawingPointForAnchor: (
    paneIndex: number,
    anchor: ChartDrawingAnchor,
    surfaceId?: string | null
  ) => { x: number; y: number } | null;
  updateDrawingTextEditorValue: (value: string) => void;
  closeDrawingTextEditor: () => void;
}

/**
 * The inline `<textarea>` overlaid on a text-family drawing while it is being edited.
 *
 * It owns no state: the draft value lives in `ChartWorkspace`'s `drawingTextEditor`, so
 * every keystroke re-renders the workspace and the chart's dirty gate still fires. Returns
 * `null` unless the editor is open on *this* pane and surface, which is what lets the price
 * pane and every indicator pane each render one unconditionally.
 */
export function DrawingTextEditor({
  paneIndex,
  surfaceId = null,
  drawingTextEditor,
  drawings,
  theme,
  drawingTextEditorInputRef,
  getDrawingPointForAnchor,
  updateDrawingTextEditorValue,
  closeDrawingTextEditor,
}: DrawingTextEditorProps) {
  if (!drawingTextEditor || drawingTextEditor.paneIndex !== paneIndex) return null;
  if ((drawingTextEditor.indicatorId ?? null) !== surfaceId) return null;

  const drawing = drawings.find((current) => current.id === drawingTextEditor.drawingId);
  if (!drawing) return null;

  const points = drawing.anchors
    .map((anchor) => getDrawingPointForAnchor(paneIndex, anchor, surfaceId))
    .filter((point): point is { x: number; y: number } => point !== null);
  if (points.length === 0) return null;

  const editingCell =
    drawingTextEditor.cellRow !== undefined && drawingTextEditor.cellCol !== undefined
      ? { row: drawingTextEditor.cellRow, col: drawingTextEditor.cellCol }
      : null;
  const model = getTextDrawingRenderModel(drawing, points, {
    mutedTextColor: theme === 'dark' ? '#787b86' : '#9598a1',
    popupVisible: true,
    editingCell,
  });
  if (!model.editorRect) return null;

  const value = editingCell
    ? drawing.tableCells?.[editingCell.row]?.[editingCell.col] ?? ''
    : drawing.text;
  const lineHeight = Math.round(drawing.textSize * TEXT_DRAWING_LINE_HEIGHT_RATIO);
  const editorColor = drawing.kind === 'table' ? TEXT_DRAWING_CARD_TEXT : drawing.textColor;
  const align = drawing.kind === 'callout' || drawing.kind === 'signpost' ? 'center' : 'left';
  const width = editingCell ? model.editorRect.w : Math.max(model.editorRect.w + 30, 140);
  const height = editingCell ? model.editorRect.h : model.editorRect.h + lineHeight;
  const left = align === 'center' && !editingCell ? model.editorRect.x - (width - model.editorRect.w) / 2 : model.editorRect.x;

  return (
    <textarea
      ref={drawingTextEditorInputRef}
      className="drawing-text-editor"
      aria-label={`${DRAWING_TOOL_LABELS[drawing.kind]} text`}
      autoFocus
      spellCheck={false}
      placeholder={TEXT_DRAWING_PLACEHOLDER}
      value={value}
      style={{
        left,
        top: model.editorRect.y - 1,
        width,
        height,
        color: editorColor,
        caretColor: editorColor,
        fontStyle: drawing.textItalic ? 'italic' : 'normal',
        fontWeight: drawing.textBold ? 700 : 400,
        fontSize: drawing.textSize,
        lineHeight: `${lineHeight}px`,
        textAlign: align,
      }}
      onChange={(event) => updateDrawingTextEditorValue(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          closeDrawingTextEditor();
        }
      }}
      onBlur={() => closeDrawingTextEditor()}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    />
  );
}
