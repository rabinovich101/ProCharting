'use client';

import { useId, useRef, type CSSProperties, type PointerEvent } from 'react';

import {
  ChartTooltip,
  SeriesTooltipRow,
} from '@/features/financials/components/charts/chart-tooltip';
import { useDismissibleHover } from '@/features/financials/components/charts/use-chart-hover';
import { usePhoneWindow } from '@/features/financials/hooks/use-phone-window';
import {
  buildFundArcLabelPath,
  describeFundExposure,
  FUND_SUNBURST,
  FUND_SUNBURST_ARC_LABEL_MIN_LENGTH,
  FUND_SUNBURST_BOX_HEIGHT,
  FUND_SUNBURST_LABEL_LEADING,
  FUND_SUNBURST_PHONE_LABEL_LEADING,
  layoutFundSunburstLabels,
  type FundExposureModel,
} from '@/features/financials/lib/fund/fund-exposure';
import { TOOLTIP_OFFSET } from '@/features/financials/lib/chart-frame';
import { cn } from '@/lib/utils';

const CENTER = FUND_SUNBURST.size / 2;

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
  const ariaLabel = describeFundExposure(model);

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
        height={FUND_SUNBURST_BOX_HEIGHT}
        viewBox={`0 0 ${FUND_SUNBURST.size} ${FUND_SUNBURST_BOX_HEIGHT}`}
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
          .filter(
            (arc) => arc.ring === 'inner' && arc.length >= FUND_SUNBURST_ARC_LABEL_MIN_LENGTH,
          )
          .map((arc) => {
            const pathId = `${idBase}-${arc.id}`;
            return (
              <g key={arc.id}>
                <defs>
                  <path id={pathId} d={buildFundArcLabelPath(arc)} />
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
        hoverKey={hover?.id ?? null}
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
