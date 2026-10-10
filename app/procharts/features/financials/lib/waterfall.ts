/**
 * Waterfall steps (design/gallery/components/financials-charts.html § waterfall): the running
 * total each bar spans, its colour role, the column it stands in, the hatched negative subtotals
 * and the dashed connectors between columns. Pure, so the specimens are unit-tested.
 */
import type { WaterfallStepKind } from '@/features/financials/types';

/** `start`: a level or an increase; `add`: an increase stacked on the step before (Capital structure's debt). */
export type WaterfallRole = 'start' | 'add' | 'subtract' | 'total';

export const WATERFALL_ROLE_COLORS: Record<WaterfallRole, string> = {
  start: '--viz-start',
  add: '--viz-add',
  subtract: '--viz-subtract',
  total: '--viz-total',
};

export interface WaterfallStepInput {
  id: string;
  kind: WaterfallStepKind;
  /** Signed delta for increase/decrease, the level for start/subtotal. */
  value: number | null;
  /** Stands in the previous step's column, on top of it. */
  stacksOnPrevious?: boolean;
}

export interface WaterfallPlacement {
  column: number;
  role: WaterfallRole;
}

export interface WaterfallBar {
  id: string;
  column: number;
  role: WaterfallRole;
  /** The running total the bar starts from: 0 for a level. */
  from: number;
  /** The running total after the step. */
  to: number;
  /** A negative subtotal is crossed by the −45° hatch. */
  isHatched: boolean;
}

/** A dashed line at `level` from the centre of `column` to the centre of the next one. */
export interface WaterfallConnector {
  column: number;
  level: number;
}

export interface WaterfallLayout {
  columnCount: number;
  /** Aligned to the input steps. */
  placements: WaterfallPlacement[];
  /** Steps whose running totals are known; a missing value leaves the totals after it unknown. */
  bars: WaterfallBar[];
  connectors: WaterfallConnector[];
}

const resolveRole = (kind: WaterfallStepKind, isStacked: boolean): WaterfallRole => {
  if (kind === 'decrease') return 'subtract';
  if (kind === 'subtotal') return 'total';
  return kind === 'increase' && isStacked ? 'add' : 'start';
};

/**
 * Revenue to profit: Revenue (level) − COGS = Gross profit (level) − Op expenses = Op income
 * (level, hatched when negative) + Non-Op + Taxes & Other = Net income. Capital structure: Market
 * cap (level) with Debt stacked on it, Cash hanging from that total, Enterprise value (level).
 * A connector carries each column's closing total to the next column with a bar.
 */
export const buildWaterfallSteps = (steps: readonly WaterfallStepInput[]): WaterfallLayout => {
  const placements: WaterfallPlacement[] = [];
  const bars: WaterfallBar[] = [];
  const closingLevels: (number | null)[] = [];
  let column = -1;
  let running: number | null = 0;
  for (const [index, step] of steps.entries()) {
    const isStacked = index > 0 && step.stacksOnPrevious === true;
    if (!isStacked) column += 1;
    const role = resolveRole(step.kind, isStacked);
    placements.push({ column, role });
    const isLevel = step.kind === 'start' || step.kind === 'subtotal';
    const from: number | null = isLevel ? 0 : running;
    const value = step.value !== null && Number.isFinite(step.value) ? step.value : null;
    const to: number | null =
      value === null || from === null ? null : isLevel ? value : from + value;
    running = to;
    closingLevels[column] = to;
    if (from === null || to === null) continue;
    bars.push({
      id: step.id,
      column,
      role,
      from,
      to,
      isHatched: step.kind === 'subtotal' && to < 0,
    });
  }
  const barColumns = new Set(bars.map((bar) => bar.column));
  const connectors: WaterfallConnector[] = [];
  for (let index = 0; index < column; index += 1) {
    const level = closingLevels[index];
    if (level === null || level === undefined || !barColumns.has(index + 1)) continue;
    connectors.push({ column: index, level });
  }
  return { columnCount: column + 1, placements, bars, connectors };
};
