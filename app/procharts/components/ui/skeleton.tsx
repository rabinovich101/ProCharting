import type { CSSProperties } from 'react';

import { cn } from '@/lib/utils';

/**
 * Loading placeholder — design/DESIGN.md § States, drawn in
 * `design/gallery/components/loading-states.html`.
 *
 * Content-shaped by contract: the caller passes the width and height of the thing
 * this stands in for, so the component owns a radius and a fill but never a
 * dimension. That is what keeps a row from reflowing when its value lands.
 *
 * The 140ms anti-strobe delay lives in the CSS (`--motion-skeleton-in`), not here —
 * callers must not wrap this in a debounce of their own.
 */
export interface SkeletonProps {
  /** Radius only. `text` for a line or numeric cell, `circle` for a logo slot. */
  variant?: 'block' | 'text' | 'circle';
  width?: number | string;
  height?: number | string;
  className?: string;
  style?: CSSProperties;
}

export function Skeleton({ variant = 'block', width, height, className, style }: SkeletonProps) {
  return (
    <span
      aria-hidden="true"
      className={cn('skeleton', variant !== 'block' && `skeleton-${variant}`, className)}
      style={{ width, height, ...style }}
    />
  );
}
