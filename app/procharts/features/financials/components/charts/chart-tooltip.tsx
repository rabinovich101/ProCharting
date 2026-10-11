'use client';

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

import { BracketedFigure } from '@/features/financials/components/charts/chart-legend';
import type { DotPlotPointInput } from '@/features/financials/components/charts/chart-types';
import { roundCoordinate } from '@/features/financials/lib/scale';

/**
 * Where the tooltip's notch points, in px from the plot box's top-left: a column's centre 4px
 * above the top rule, or a donut pointer 4px above the pointer.
 */
export interface TooltipAnchor {
  x: number;
  y: number;
}

interface ChartTooltipProps {
  boxRef: RefObject<Element | null>;
  /** `null` hides the tooltip. */
  anchor: TooltipAnchor | null;
  /** The earnings list (`.is-list`): one column of "Key value" lines. */
  isList?: boolean;
  children: ReactNode;
}

/**
 * The chart tooltip: the page's floating layer. It renders in the terminal root, where the --fin-*
 * tokens resolve, so the scroller that holds the chart cannot clip it, and it is fixed, so it never
 * joins the layout under `.chart-stage`.
 */
export function ChartTooltip({ boxRef, anchor, isList = false, children }: ChartTooltipProps) {
  const tipRef = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<Element | null>(null);

  useEffect(() => {
    setHost(boxRef.current?.closest('.chart-terminal') ?? document.body);
  }, [boxRef]);

  // The box hangs above the anchor (translate −50%, −100%), in viewport px. The layer is measured
  // at 0,0 first, so whatever box contains the fixed layer, the offset comes out right.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    const box = boxRef.current;
    if (!tip || !box || !anchor) return;
    tip.style.left = '0px';
    tip.style.top = '0px';
    const tipRect = tip.getBoundingClientRect();
    const boxRect = box.getBoundingClientRect();
    const tipCenterX = tipRect.left + tipRect.width / 2;
    tip.style.left = `${roundCoordinate(boxRect.left + anchor.x - tipCenterX)}px`;
    // A chart scrolled partly under the tab bar keeps its tooltip inside the scroller: the layer
    // sits above the topbar's stacking context and would otherwise cover the header.
    const scrollerTop = box.closest('.fin-scroll')?.getBoundingClientRect().top ?? 0;
    const top = Math.max(boxRect.top + anchor.y - tipRect.bottom, scrollerTop - tipRect.top);
    tip.style.top = `${roundCoordinate(top)}px`;
  });

  if (!host || !anchor) return null;
  return createPortal(
    <div ref={tipRef} className="fin-tip">
      <div
        className={isList ? 'fin-tooltip has-arrow is-list' : 'fin-tooltip has-arrow'}
        role="tooltip"
      >
        {children}
      </div>
    </div>,
    host,
  );
}

interface SeriesTooltipRowProps {
  label: string;
  colorVar: string;
  /** The printed figure, "—" when missing. */
  text: string;
  /** "USD" after the figure; `null` prints none (ratios, percents, a missing value). */
  unit: string | null;
  /** A share after the figure in brackets ("94.85%"), as a donut segment prints it. */
  shareText?: string | null;
}

/** One series row: dot and label, then the figure, its unit and its bracketed share. */
export function SeriesTooltipRow({
  label,
  colorVar,
  text,
  unit,
  shareText = null,
}: SeriesTooltipRowProps) {
  return (
    <>
      <span className="label">
        <span className="fin-dot" style={{ '--s': `var(${colorVar})` } as CSSProperties} />
        {label}
      </span>
      <span className="value">
        {text}
        {unit === null ? null : <span className="fin-unit">{unit}</span>}
        {shareText === null ? null : (
          <>
            {' '}
            <BracketedFigure text={shareText} />
          </>
        )}
      </span>
    </>
  );
}

interface EarningsTooltipListProps {
  tooltip: DotPlotPointInput['tooltip'];
  unit: string | null;
}

/**
 * The earnings list: Date / Actual / Estimate / Surprise, Surprise in the beat or miss colour with
 * its percent in brackets. A missing line is left out (an upcoming quarter shows Date and Estimate).
 */
export function EarningsTooltipList({ tooltip, unit }: EarningsTooltipListProps) {
  const unitMark = unit === null ? null : <span className="fin-unit">{unit}</span>;
  const surpriseClass = tooltip.isBeat === null ? undefined : tooltip.isBeat ? 'up' : 'down';
  return (
    <>
      {tooltip.dateText === null ? null : (
        <span>
          Date <span className="num">{tooltip.dateText}</span>
        </span>
      )}
      {tooltip.actualText === null ? null : (
        <span>
          Actual <span className="num">{tooltip.actualText}</span>
          {unitMark}
        </span>
      )}
      {tooltip.estimateText === null ? null : (
        <span>
          Estimate <span className="num">{tooltip.estimateText}</span>
          {unitMark}
        </span>
      )}
      {tooltip.surpriseText === null ? null : (
        <span className={surpriseClass}>
          Surprise <span className="num">{tooltip.surpriseText}</span>
          {unitMark}
          {tooltip.surprisePercentText === null ? null : (
            <>
              {' '}
              <span className="num">
                <BracketedFigure text={tooltip.surprisePercentText} />
              </span>
            </>
          )}
        </span>
      )}
    </>
  );
}
