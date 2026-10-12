'use client';

import { useRef, type CSSProperties, type PointerEvent } from 'react';

import {
  ChartTooltip,
  SeriesTooltipRow,
} from '@/features/financials/components/charts/chart-tooltip';
import type { DonutChartProps } from '@/features/financials/components/charts/chart-types';
import { useDismissibleHover } from '@/features/financials/components/charts/use-chart-hover';
import { TOOLTIP_OFFSET } from '@/features/financials/lib/chart-frame';
import {
  findDonutHit,
  layoutDonutArcs,
  MIN_ARC_SHARE,
  resolveDonutGeometry,
  type DonutHit,
} from '@/features/financials/lib/donut';
import { roundCoordinate } from '@/features/financials/lib/scale';

/** The Valuation summary track's tooltip dot: TradingView's grey Market Cap swatch. */
const TRACK_COLOR_VAR = '--viz-estimate-mark';

/**
 * `DonutChartProps` with the Segment revenue donut's options: no centre text when `centerText` is
 * absent, no track when `hasTrack` is false, and the shortest drawn arc (`minArcShare`, default 1%).
 */
type DonutChartComponentProps = Omit<DonutChartProps, 'centerText'> & {
  centerText?: string;
  hasTrack?: boolean;
  minArcShare?: number;
};

interface DonutHover {
  hit: DonutHit;
  /** Pointer position in the donut box. */
  x: number;
  y: number;
}

/**
 * A donut (financials-charts.html § donuts): `segments` lays arcs end to end on one ring from 12
 * o'clock (Ownership, Dividend payout, Segment revenue); `rings` draws one arc per ring on a wide
 * track (Valuation summary), a negative share running counter-clockwise. A non-zero share draws at
 * least `minArcShare` (1%; the Segment revenue donuts draw exact shares with no track and no centre
 * text). The tooltip hangs 4px above the pointer over an arc (its value, unit and bracketed share),
 * or over the track when it has one. The legend beside it is the card's (`SideLegend`,
 * `ChartLegend`).
 */
export function DonutChart({
  title,
  layout,
  size,
  arcs,
  centerText,
  centerColorVar,
  track,
  hasTrack = true,
  minArcShare = MIN_ARC_SHARE,
}: DonutChartComponentProps) {
  const boxRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useDismissibleHover<DonutHover>();
  const geometry = resolveDonutGeometry(layout, size);
  const placed = layoutDonutArcs(arcs, layout, minArcShare);
  const center = geometry.center;

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const hit = findDonutHit(geometry, layout, placed, x - center, y - center, track !== undefined);
    setHover(hit ? { hit, x, y } : null);
  };

  const handlePointerLeave = () => setHover(null);

  const hoveredArc = hover?.hit.kind === 'arc' ? arcs[hover.hit.arc.index] : null;

  return (
    <>
      <svg
        ref={boxRef}
        className="fin-donut"
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={title}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        {hasTrack ? (
          <circle
            className="fin-donut-track"
            cx={center}
            cy={center}
            r={geometry.track.radius}
            strokeWidth={geometry.track.width}
          />
        ) : null}
        {placed.map((arc) => {
          const ring = geometry.rings[layout === 'rings' ? arc.index : 0];
          const input = arcs[arc.index];
          if (!ring || !input) return null;
          return (
            <circle
              key={arc.id}
              className="fin-donut-seg"
              style={{ '--s': `var(${input.colorVar})` } as CSSProperties}
              cx={center}
              cy={center}
              r={ring.radius}
              strokeWidth={ring.width}
              pathLength={100}
              strokeDasharray={`${roundCoordinate(arc.length)} 100`}
              strokeDashoffset={roundCoordinate(-arc.start) + 0}
              transform={`rotate(-90 ${center} ${center})`}
            />
          );
        })}
        {centerText === undefined ? null : (
          <text
            className={centerColorVar ? 'fin-donut-center is-series' : 'fin-donut-center'}
            style={
              centerColorVar ? ({ '--s': `var(${centerColorVar})` } as CSSProperties) : undefined
            }
            x={center}
            y={center}
            textAnchor="middle"
            dominantBaseline="central"
          >
            {centerText}
          </text>
        )}
      </svg>
      <ChartTooltip
        boxRef={boxRef}
        anchor={hover ? { x: hover.x, y: hover.y - TOOLTIP_OFFSET } : null}
      >
        {hoveredArc ? (
          <SeriesTooltipRow
            label={hoveredArc.label}
            colorVar={hoveredArc.swatchColorVar ?? hoveredArc.colorVar}
            text={hoveredArc.valueText}
            unit={hoveredArc.unit ?? null}
            shareText={hoveredArc.shareText ?? null}
          />
        ) : hover?.hit.kind === 'track' && track ? (
          <SeriesTooltipRow
            label={track.label}
            colorVar={TRACK_COLOR_VAR}
            text={track.valueText}
            unit={track.unit ?? null}
          />
        ) : null}
      </ChartTooltip>
    </>
  );
}
