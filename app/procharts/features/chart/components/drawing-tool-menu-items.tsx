/**
 * The three leaf items the drawing-tool rail renders in a loop: one emoji/sticker cell in
 * the icon picker, one entry in a drawing-tool dropdown, and one entry in the cursor menu.
 *
 * Each was a `renderXxx` closure in `ChartWorkspace`; the props are exactly the
 * component-scope names each body closed over, so the bodies are unchanged apart from the
 * list `key`, which now sits on the component element at the call site. None of the three
 * owns state — they call setters that still live in `ChartWorkspace` — so a click still
 * re-renders the workspace and still marks the chart dirty.
 */
import type { CursorToolId } from '@/features/chart/state/chart-workspace-store';
import type { CursorMenuEntry, DrawingMenuEntry, DrawingToolId } from '@/features/chart/types/drawing-tools';
import {
  CURSOR_FAVORITE_FILLED_ICON,
  CURSOR_FAVORITE_OUTLINE_ICON,
  CURSOR_TOOL_ICONS,
  CURSOR_TOOL_LABELS,
  FIB_TOOL_ICONS,
  FORECAST_TOOL_ICONS,
  PATTERN_TOOL_ICONS,
  SHAPE_TOOL_ICONS,
  TEXT_TOOL_ICONS,
} from '../data/drawing-tool-catalog';
import { twemojiSvgUrl } from '../data/emoji-data';

interface EmojiGlyphCellProps {
  char: string;
  name: string;
  size: number;
  activeDrawingTool: DrawingToolId | null;
  selectedIconDrawingValue: string;
  selectIconDrawingItem: (value: string, size: number) => void;
}

export function EmojiGlyphCell({
  char,
  name,
  size,
  activeDrawingTool,
  selectedIconDrawingValue,
  selectIconDrawingItem,
}: EmojiGlyphCellProps) {
  const active = activeDrawingTool === 'emoji' && selectedIconDrawingValue === char;
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={active}
      aria-label={name}
      title={name}
      className="icon-tool-item"
      data-active={active}
      onClick={() => selectIconDrawingItem(char, size)}
    >
      <img
        className="icon-tool-img"
        src={twemojiSvgUrl(char)}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        draggable={false}
      />
    </button>
  );
}

interface DrawingMenuEntryItemProps {
  entry: DrawingMenuEntry;
  activeDrawingTool: DrawingToolId | null;
  selectDrawingTool: (tool: DrawingToolId, options?: { forceActive?: boolean }) => void;
}

export function DrawingMenuEntryItem({ entry, activeDrawingTool, selectDrawingTool }: DrawingMenuEntryItemProps) {
  if (entry.type === 'section') {
    return (
      <span className="drawing-tool-menu-section" role="presentation">
        {entry.label}
      </span>
    );
  }

  const active = entry.tool !== undefined && activeDrawingTool === entry.tool;
  const handleEntryClick = () => {
    if (entry.disabled) return;
    if (entry.tool) {
      selectDrawingTool(entry.tool);
    }
  };

  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={active}
      aria-disabled={entry.disabled ? 'true' : undefined}
      className="drawing-tool-menu-item"
      data-active={active}
      data-disabled={entry.disabled === true}
      onClick={handleEntryClick}
    >
      <span className={`drawing-tool-icon ${entry.icon}`} aria-hidden="true">
        {FIB_TOOL_ICONS[entry.icon] ??
          PATTERN_TOOL_ICONS[entry.icon] ??
          FORECAST_TOOL_ICONS[entry.icon] ??
          SHAPE_TOOL_ICONS[entry.icon] ??
          TEXT_TOOL_ICONS[entry.icon] ??
          null}
      </span>
      <span>{entry.label}</span>
      {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
    </button>
  );
}

interface CursorMenuEntryItemProps {
  entry: CursorMenuEntry;
  cursorTool: CursorToolId;
  favoriteCursorTools: Partial<Record<CursorToolId, boolean>>;
  selectCursorTool: (tool: CursorToolId) => void;
  toggleCursorToolFavorite: (tool: CursorToolId) => void;
}

export function CursorMenuEntryItem({
  entry,
  cursorTool,
  favoriteCursorTools,
  selectCursorTool,
  toggleCursorToolFavorite,
}: CursorMenuEntryItemProps) {
  if (entry.type === 'divider') {
    return (
      <div className="cursor-menu-divider" role="separator">
        <div className="cursor-menu-divider-line" />
      </div>
    );
  }

  const selected = cursorTool === entry.id;
  const favorite = favoriteCursorTools[entry.id] === true;
  const favoriteLabel = favorite ? 'Remove from favorites' : 'Add to favorites';

  return (
    <div
      role="menuitemradio"
      aria-checked={selected}
      aria-label={CURSOR_TOOL_LABELS[entry.id]}
      tabIndex={0}
      className="cursor-menu-item"
      data-selected={selected}
      onClick={() => selectCursorTool(entry.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          selectCursorTool(entry.id);
        }
      }}
    >
      <span className="cursor-menu-item-icon" aria-hidden="true">
        {CURSOR_TOOL_ICONS[entry.id]}
      </span>
      <span className="cursor-menu-item-label">{CURSOR_TOOL_LABELS[entry.id]}</span>
      <button
        type="button"
        className="cursor-menu-item-favorite"
        data-favorite={favorite}
        aria-label={favoriteLabel}
        title={favoriteLabel}
        tabIndex={-1}
        onClick={(event) => {
          event.stopPropagation();
          toggleCursorToolFavorite(entry.id);
        }}
      >
        {favorite ? CURSOR_FAVORITE_FILLED_ICON : CURSOR_FAVORITE_OUTLINE_ICON}
      </button>
    </div>
  );
}
