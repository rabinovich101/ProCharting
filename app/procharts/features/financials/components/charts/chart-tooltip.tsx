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

import type {
  DotPlotPointInput,
  SeriesTooltipRowProps,
} from '@/features/financials/components/charts/chart-types';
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
  /**
   * The hovered column or slot. A column chart's tooltip passes it: the box fades in on first show
   * and again whenever it changes, as TradingView's does. Left out, the box shows at once, as the
   * donut and sunburst tooltips do (TradingView's pie tooltip has no fade).
   */
  hoverKey?: string | number | null;
  children: ReactNode;
}

/**
 * The chart tooltip: the page's floating layer. It renders in the terminal root, where the --fin-*
 * tokens resolve, so the scroller that holds the chart cannot clip it, and it is fixed, so it never
 * joins the layout under `.chart-stage`.
 */
export function ChartTooltip({
  boxRef,
  anchor,
  isList = false,
  hoverKey,
  children,
}: ChartTooltipProps) {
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
  const fades = hoverKey !== undefined;
  return createPortal(
    // A new key mounts a new layer, which restarts the fade.
    <div
      key={fades ? String(hoverKey) : undefined}
      ref={tipRef}
      className={fades ? 'fin-tip is-fading' : 'fin-tip'}
    >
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

/**
 * One series row: dot and label, then the figure, its unit and its bracketed share. A row with
 * no dot (the Earnings tab's Date and Surprise) and a beat or miss tone are the Earnings rows.
 */
export function SeriesTooltipRow({
  label,
  colorVar,
  text,
  unit,
  shareText = null,
  tone = null,
}: SeriesTooltipRowProps) {
  return (
    <>
      <span className={tone ? `label ${tone}` : 'label'}>
        {colorVar === null ? null : (
          <span className="fin-dot" style={{ '--s': `var(${colorVar})` } as CSSProperties} />
        )}
        {label}
      </span>
      <span className={tone ? `value ${tone}` : 'value'}>
        {text}
        {unit === null ? null : <span className="fin-unit">{unit}</span>}
        {shareText === null ? null : ` (${shareText})`}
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
              <span className="num">({tooltip.surprisePercentText})</span>
            </>
          )}
        </span>
      )}
    </>
  );
}
