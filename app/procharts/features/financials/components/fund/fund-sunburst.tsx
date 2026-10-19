'use client';

import { useId, useRef, type CSSProperties, type PointerEvent } from 'react';

import {
  ChartTooltip,
  SeriesTooltipRow,
} from '@/features/financials/components/charts/chart-tooltip';
import { useDismissibleHover } from '@/features/financials/components/charts/use-chart-hover';
import { usePhoneWindow } from '@/features/financials/hooks/use-phone-window';
import {
  FUND_SUNBURST,
  FUND_SUNBURST_LABEL_LEADING,
  FUND_SUNBURST_PHONE_LABEL_LEADING,
  layoutFundSunburstLabels,
  type FundExposureModel,
  type FundSunburstArc,
} from '@/features/financials/lib/fund/fund-exposure';
import { TOOLTIP_OFFSET } from '@/features/financials/lib/chart-frame';
import { cn } from '@/lib/utils';

/** The box holds the labels that hang 24px under the ring. */
const BOX_HEIGHT = 344;
const CENTER = FUND_SUNBURST.size / 2;
/** A group's name runs along its inner arc when the arc spans at least a quarter of the circle. */
const ARC_LABEL_MIN_LENGTH = 25;
/** The arc label's baseline: inside the inner ring, under the glyphs on the lower half. */
const ARC_LABEL_RADIUS_LOWER = 120.5;
const ARC_LABEL_RADIUS_UPPER = 110.5;

/** A point on a circle, `share` in hundredths clockwise from 12 o'clock. */
const pointAt = (radius: number, share: number) => {
  const angle = (share / 100) * 2 * Math.PI;
  return {
    x: Math.round((CENTER + Math.sin(angle) * radius) * 10) / 10,
    y: Math.round((CENTER - Math.cos(angle) * radius) * 10) / 10,
  };
};

/**
 * A half-circle path centred on the arc's middle, drawn so its text stays upright: through the
 * bottom from left to right on the lower half (SPY's "Stocks"), through the top on the upper.
 */
const buildArcLabelPath = (arc: FundSunburstArc): string => {
  const middle = arc.start + arc.length / 2;
  const isLower = middle > 25 && middle < 75;
  const radius = isLower ? ARC_LABEL_RADIUS_LOWER : ARC_LABEL_RADIUS_UPPER;
  const from = pointAt(radius, isLower ? middle + 25 : middle - 25);
  const to = pointAt(radius, isLower ? middle - 25 : middle + 25);
  return `M ${from.x} ${from.y} A ${radius} ${radius} 0 0 ${isLower ? 0 : 1} ${to.x} ${to.y}`;
};

interface FundSunburstProps {
  model: FundExposureModel;
}

/**
 * The exposure sunburst (financials-profile.html § What's in the fund): the group ring inside in a
 * tint of each group's colour, the member ring outside in the full colour, "Exposure type" in the
 * centre, the group's name along a large inner arc and the three largest members named outside.
 * Hovering a member arc darkens it and shows its weight; leaving the arc drops both.
 */
export function FundSunburst({ model }: FundSunburstProps) {
  const idBase = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useDismissibleHover<{ id: string; x: number; y: number }>();
  const groupsById = new Map(model.groups.map((group) => [group.id, group]));
  const members = new Map(
    model.groups.flatMap((group) => group.members.map((member) => [member.id, { group, member }])),
  );
  const hovered = hover === null ? null : (members.get(hover.id) ?? null);
  // At phone width globals.css draws the box at 200 (× 0.625); the labels keep a 16px line.
  const leading = usePhoneWindow()
    ? FUND_SUNBURST_PHONE_LABEL_LEADING
    : FUND_SUNBURST_LABEL_LEADING;
  const labels = layoutFundSunburstLabels(model, leading);
  const ariaLabel = `Exposure type: ${model.groups
    .map((group) => `${group.label.toLowerCase()} ${group.text}`)
    .join(', ')}`;

  const handlePointerMove = (id: string) => (event: PointerEvent<SVGCircleElement>) => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!box) return;
    setHover({ id, x: event.clientX - box.left, y: event.clientY - box.top });
  };

  return (
    <div ref={boxRef} className="fin-sunburst" onPointerLeave={() => setHover(null)}>
      <svg
        className="fin-chart"
        width={FUND_SUNBURST.size}
        height={BOX_HEIGHT}
        viewBox={`0 0 ${FUND_SUNBURST.size} ${BOX_HEIGHT}`}
        role="img"
        aria-label={ariaLabel}
      >
        {model.arcs.map((arc) => {
          const ring = arc.ring === 'inner' ? FUND_SUNBURST.inner : FUND_SUNBURST.outer;
          const colorVar = groupsById.get(arc.group)?.colorVar ?? '--viz-series-3';
          return (
            <circle
              key={`${arc.ring}:${arc.id}`}
              className={cn(
                'fin-donut-seg',
                arc.ring === 'inner' && 'is-tint',
                hover?.id === arc.id && 'is-hover',
              )}
              cx={CENTER}
              cy={CENTER}
              r={ring.radius}
              strokeWidth={ring.width}
              pathLength={100}
              strokeDasharray={`${arc.length.toFixed(3)} ${(100 - arc.length).toFixed(3)}`}
              strokeDashoffset={(-arc.start).toFixed(3)}
              transform={`rotate(-90 ${CENTER} ${CENTER})`}
              style={{ '--s': `var(${colorVar})` } as CSSProperties}
              onPointerMove={arc.ring === 'outer' ? handlePointerMove(arc.id) : undefined}
              onPointerLeave={arc.ring === 'outer' ? () => setHover(null) : undefined}
            />
          );
        })}
        {model.arcs
          .filter((arc) => arc.ring === 'inner' && arc.length >= ARC_LABEL_MIN_LENGTH)
          .map((arc) => {
            const pathId = `${idBase}-${arc.id}`;
            return (
              <g key={arc.id}>
                <defs>
                  <path id={pathId} d={buildArcLabelPath(arc)} />
                </defs>
                <text className="is-arc" textAnchor="middle">
                  <textPath href={`#${pathId}`} startOffset="50%">
                    {groupsById.get(arc.group)?.label}
                  </textPath>
                </text>
              </g>
            );
          })}
        <text
          className="fin-donut-center is-strong"
          x={CENTER}
          y={CENTER}
          textAnchor="middle"
          dominantBaseline="central"
        >
          Exposure type
        </text>
        {labels.flatMap((label) =>
          label.lines.map((line, index) => (
            <text
              key={`${label.id}:${index}`}
              className="is-label"
              x={label.x}
              y={label.y + index * leading}
              textAnchor={label.anchor === 'start' ? undefined : label.anchor}
            >
              {line}
            </text>
          )),
        )}
      </svg>
      <ChartTooltip
        boxRef={boxRef}
        anchor={hover === null ? null : { x: hover.x, y: hover.y - TOOLTIP_OFFSET }}
      >
        {hovered === null ? null : (
          <SeriesTooltipRow
            label={hovered.member.name}
            colorVar={hovered.group.colorVar}
            text={hovered.member.text}
            unit={null}
          />
        )}
      </ChartTooltip>
    </div>
  );
}
