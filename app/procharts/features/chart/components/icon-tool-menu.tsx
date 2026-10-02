import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react';

import type { DrawingToolId, IconToolTab } from '@/features/chart/types/drawing-tools';
import type { ThemeName } from '@/features/chart/types/rendering';

import { ICON_TOOL_TABS } from '../data/drawing-tool-catalog';
import { twemojiSvgUrl } from '../data/emoji-data';
import { EMOJI_CATEGORIES } from '../data/emoji-picker-data';
import { ICON_TOKEN_PREFIX, iconSvgDataUrl } from '../data/icon-data';
import { ICON_CATEGORIES, STICKER_EMOJIS } from '../data/icon-picker-data';
import { EmojiGlyphCell } from './drawing-tool-menu-items';

interface IconToolMenuProps {
  theme: ThemeName;
  activeIconToolTab: IconToolTab;
  setActiveIconToolTab: Dispatch<SetStateAction<IconToolTab>>;
  activeEmojiCategory: string;
  activeIconCategory: string;
  activeDrawingTool: DrawingToolId | null;
  selectedIconDrawingValue: string;
  selectIconDrawingItem: (value: string, size: number) => void;
  selectIconCategory: (catId: string) => void;
  handleIconToolScroll: () => void;
  iconToolScrollRef: RefObject<HTMLDivElement | null>;
}

/**
 * The Icons flyout on the drawing rail: the emoji / stickers / icons picker. State stays in
 * `ChartWorkspace` and `setActiveIconToolTab` arrives as a prop, so switching tabs still
 * re-renders the workspace and the render loop's "any render marks dirty" catch-all keeps
 * firing. See docs/architecture/chart-canvas.md §"Chart Render Loop Contract".
 */
export function IconToolMenu({
  theme,
  activeIconToolTab,
  setActiveIconToolTab,
  activeEmojiCategory,
  activeIconCategory,
  activeDrawingTool,
  selectedIconDrawingValue,
  selectIconDrawingItem,
  selectIconCategory,
  handleIconToolScroll,
  iconToolScrollRef,
}: IconToolMenuProps) {
  const renderEmojiGlyphCell = (char: string, name: string, size: number) => (
    <EmojiGlyphCell
      key={char}
      char={char}
      name={name}
      size={size}
      activeDrawingTool={activeDrawingTool}
      selectedIconDrawingValue={selectedIconDrawingValue}
      selectIconDrawingItem={selectIconDrawingItem}
    />
  );
  // Icons paint with the theme foreground; emoji/stickers are full-colour Twemoji.
  const iconPickerColor = theme === 'dark' ? '#d1d4dc' : '#131722';
  let categoryBar: ReactNode = null;
  let scrollBody: ReactNode = null;

  if (activeIconToolTab === 'emojis') {
    // Top bar = scroll-to anchors; the body is one continuous, section-headed scroll (TradingView).
    categoryBar = (
      <div className="icon-tool-categories" role="tablist" aria-label="Emoji categories">
        {EMOJI_CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={activeEmojiCategory === c.id}
            aria-label={c.label}
            title={c.label}
            className="icon-tool-category"
            data-active={activeEmojiCategory === c.id}
            onClick={() => selectIconCategory(c.id)}
          >
            <img
              className="icon-tool-category-img"
              src={twemojiSvgUrl(c.icon)}
              alt=""
              aria-hidden="true"
              draggable={false}
            />
          </button>
        ))}
      </div>
    );
    scrollBody = EMOJI_CATEGORIES.map((c) => (
      <section key={c.id} className="icon-tool-section" data-cat={c.id}>
        <div className="icon-tool-section-label">{c.label}</div>
        <div className="icon-tool-grid" role="group" aria-label={c.label}>
          {c.emojis.map((emoji) => renderEmojiGlyphCell(emoji.c, emoji.n, 28))}
        </div>
      </section>
    ));
  } else if (activeIconToolTab === 'stickers') {
    scrollBody = (
      <section className="icon-tool-section" data-cat="stickers">
        <div className="icon-tool-section-label">Stickers</div>
        <div className="icon-tool-grid icon-tool-grid-stickers" role="group" aria-label="Stickers">
          {STICKER_EMOJIS.map((emoji) => renderEmojiGlyphCell(emoji.c, emoji.n, 44))}
        </div>
      </section>
    );
  } else {
    categoryBar = (
      <div className="icon-tool-categories" role="tablist" aria-label="Icon categories">
        {ICON_CATEGORIES.map((c) => {
          const rep = c.glyphs.find((g) => g.id === c.icon) ?? c.glyphs[0];
          return (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={activeIconCategory === c.id}
              aria-label={c.label}
              title={c.label}
              className="icon-tool-category"
              data-active={activeIconCategory === c.id}
              onClick={() => selectIconCategory(c.id)}
            >
              <img
                className="icon-tool-category-svg"
                src={iconSvgDataUrl(rep.svg, iconPickerColor)}
                alt=""
                aria-hidden="true"
                draggable={false}
              />
            </button>
          );
        })}
      </div>
    );
    scrollBody = ICON_CATEGORIES.map((c) => (
      <section key={c.id} className="icon-tool-section" data-cat={c.id}>
        <div className="icon-tool-section-label">{c.label}</div>
        <div className="icon-tool-grid" role="group" aria-label={c.label}>
          {c.glyphs.map((glyph) => {
            const token = `${ICON_TOKEN_PREFIX}${glyph.id}`;
            const active = activeDrawingTool === 'emoji' && selectedIconDrawingValue === token;
            return (
              <button
                key={glyph.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                aria-label={glyph.name}
                title={glyph.name}
                className="icon-tool-item icon-tool-item-vector"
                data-active={active}
                onClick={() => selectIconDrawingItem(token, 28)}
              >
                <img
                  className="icon-tool-svg"
                  src={iconSvgDataUrl(glyph.svg, iconPickerColor)}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                />
              </button>
            );
          })}
        </div>
      </section>
    ));
  }

  return (
    <div className="drawing-tool-menu icon-tools-menu" role="menu" aria-label="Icons">
      {categoryBar}
      <div className="icon-tool-scroll" ref={iconToolScrollRef} onScroll={handleIconToolScroll}>
        {scrollBody}
      </div>
      <div className="icon-tool-tabs" role="tablist" aria-label="Icon types">
        {ICON_TOOL_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={activeIconToolTab === tab.value}
            className="icon-tool-tab"
            data-active={activeIconToolTab === tab.value}
            onClick={() => setActiveIconToolTab(tab.value)}
          >
            {tab.label}
          </button>
        ))}
      </div>
    </div>
  );
}
