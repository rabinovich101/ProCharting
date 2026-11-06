import { useId, type CSSProperties } from 'react';

import { roundCoordinate, type BarBox } from '@/features/financials/lib/scale';

interface BarMarkProps {
  box: BarBox;
  /** The series colour: `--s`. */
  style: CSSProperties;
}

/**
 * One bar (`readBarBox`) as TradingView's DetailsChart bar box, `border-radius` on the end away
 * from zero: a `<rect>` rounded on both ends and run past the square end by its radius, clipped
 * to the box. Chromium draws a rect with `rx` as a rounded rect, which GPU raster covers
 * analytically, as it does TradingView's CSS box; a path's curves take quantized coverage there
 * (97 / 152 / 101 against 54 / 177 / 55 on a corner). A square bar is a plain rect.
 */
export function BarMark({ box, style }: BarMarkProps) {
  const clipId = `fin-bar-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const x = roundCoordinate(box.left);
  const width = roundCoordinate(roundCoordinate(box.right) - x);
  const top = roundCoordinate(Math.min(box.start, box.stop));
  const height = roundCoordinate(roundCoordinate(Math.max(box.start, box.stop)) - top);
  if (box.radius <= 0) {
    return <rect className="fin-mark" style={style} x={x} y={top} width={width} height={height} />;
  }
  const radius = roundCoordinate(box.radius);
  return (
    <>
      <clipPath id={clipId}>
        <rect x={x} y={top} width={width} height={height} />
      </clipPath>
      <rect
        className="fin-mark"
        style={style}
        clipPath={`url(#${clipId})`}
        x={x}
        y={box.isPositive ? top : roundCoordinate(top - radius)}
        width={width}
        height={roundCoordinate(height + radius)}
        rx={radius}
      />
    </>
  );
}
