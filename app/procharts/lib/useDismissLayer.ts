'use client';

import { useEffect, useRef } from 'react';

/**
 * One shared dismiss stack for "click outside / press Escape to close" surfaces.
 *
 * The problem this solves: the workspace had three independent `keydown`
 * listeners that all acted on the same Escape. Closing a legend context menu
 * also ran the workspace-wide sweep, which disarms the active drawing tool,
 * deselects the current drawing and clears the quick-search query. Dismissing a
 * small popup is not supposed to reset unrelated state.
 *
 * Escape is therefore routed by layer, not broadcast: only the *frontmost*
 * layers see it. `base` is the workspace sweep, `popup` is a menu or flyout, and
 * `modal` is a dialog that must win outright. Ties within a priority all fire —
 * two open popups both close, which is what the old code did and what users
 * expect — but a popup being open stops the base sweep from running at all.
 *
 * Outside-pointer is deliberately NOT routed. Every layer gets it, because those
 * handlers already scope themselves to their own container and closing several
 * unrelated surfaces on one outside click is correct.
 */
export type DismissLayerPriority = 'base' | 'popup' | 'modal';

const PRIORITY_RANK: Record<DismissLayerPriority, number> = { base: 0, popup: 10, modal: 20 };

type LayerRecord = {
  rank: number;
  onEscape?: (event: KeyboardEvent) => void;
  onOutsidePointer?: (event: PointerEvent) => void;
};

const layers = new Set<LayerRecord>();

const handleKeyDown = (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return;

  let topRank = -1;
  for (const layer of layers) {
    if (layer.onEscape && layer.rank > topRank) topRank = layer.rank;
  }
  if (topRank < 0) return;

  // Snapshot: a handler may unregister its own layer while we iterate.
  for (const layer of [...layers]) {
    if (layer.onEscape && layer.rank === topRank) layer.onEscape(event);
  }
};

const handlePointerDown = (event: PointerEvent) => {
  for (const layer of [...layers]) layer.onOutsidePointer?.(event);
};

const addLayer = (layer: LayerRecord) => {
  if (layers.size === 0) {
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
  }
  layers.add(layer);
};

const removeLayer = (layer: LayerRecord) => {
  layers.delete(layer);
  if (layers.size === 0) {
    document.removeEventListener('keydown', handleKeyDown);
    document.removeEventListener('pointerdown', handlePointerDown);
  }
};

export type UseDismissLayerOptions = {
  /** When false the layer is not registered and cannot receive Escape. */
  active?: boolean;
  priority?: DismissLayerPriority;
  onEscape?: (event: KeyboardEvent) => void;
  onOutsidePointer?: (event: PointerEvent) => void;
};

export const useDismissLayer = ({
  active = true,
  priority = 'popup',
  onEscape,
  onOutsidePointer,
}: UseDismissLayerOptions) => {
  // Handlers are read through a ref so a fresh closure each render does not
  // re-register the layer — re-registration mid-keypress is how ordering bugs
  // of exactly this kind get reintroduced.
  const handlersRef = useRef({ onEscape, onOutsidePointer });
  handlersRef.current = { onEscape, onOutsidePointer };

  useEffect(() => {
    if (!active) return;

    // Presence is captured at registration, not per-event: a layer that only
    // handles outside-pointer must not count as the frontmost Escape handler,
    // or it would swallow Escape from the layers below it.
    const layer: LayerRecord = { rank: PRIORITY_RANK[priority] };
    if (handlersRef.current.onEscape) {
      layer.onEscape = (event) => handlersRef.current.onEscape?.(event);
    }
    if (handlersRef.current.onOutsidePointer) {
      layer.onOutsidePointer = (event) => handlersRef.current.onOutsidePointer?.(event);
    }

    addLayer(layer);
    return () => removeLayer(layer);
  }, [active, priority]);
};
