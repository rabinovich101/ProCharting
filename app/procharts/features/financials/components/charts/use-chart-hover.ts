'use client';

import { useEffect, useState, type PointerEvent } from 'react';

/**
 * Hover state that a scroll or resize drops: the tooltip is a fixed layer and would stay behind
 * when the page moves under the pointer.
 */
export const useDismissibleHover = <Hover>(): [Hover | null, (hover: Hover | null) => void] => {
  const [hover, setHover] = useState<Hover | null>(null);
  const isHovering = hover !== null;

  useEffect(() => {
    if (!isHovering) return;
    const handleHoverDismiss = () => setHover(null);
    window.addEventListener('scroll', handleHoverDismiss, { capture: true, passive: true });
    window.addEventListener('resize', handleHoverDismiss);
    return () => {
      window.removeEventListener('scroll', handleHoverDismiss, { capture: true });
      window.removeEventListener('resize', handleHoverDismiss);
    };
  }, [isHovering]);

  return [hover, setHover];
};

interface ChartHoverInput {
  /** Column width. */
  pitch: number;
  /** Left edge of the plot in the box (a left axis column pushes it right). */
  plotLeft: number;
  plotWidth: number;
  /** Slots before this one are empty (a large chart's short oldest page). */
  firstSlot: number;
  slotCount: number;
}

/** The column slot under the pointer; `null` over the axis columns and empty slots. */
export const useChartHover = ({
  pitch,
  plotLeft,
  plotWidth,
  firstSlot,
  slotCount,
}: ChartHoverInput) => {
  const [hoveredSlot, setHoveredSlot] = useDismissibleHover<number>();

  const handlePointerMove = (event: PointerEvent<Element>) => {
    if (pitch <= 0) return;
    const offsetX = event.clientX - event.currentTarget.getBoundingClientRect().left - plotLeft;
    const slot = Math.floor(offsetX / pitch);
    const isOverColumn = offsetX < plotWidth && slot >= firstSlot && slot < slotCount;
    setHoveredSlot(isOverColumn ? slot : null);
  };

  const handlePointerLeave = () => setHoveredSlot(null);

  return { hoveredSlot, handlePointerMove, handlePointerLeave };
};
