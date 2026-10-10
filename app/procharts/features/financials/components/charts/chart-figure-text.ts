/**
 * The figures a card chart prints in its tooltip, and the same figures as the chart's accessible
 * name, so keyboard and screen-reader users read what the pointer reads: "Dividend history,
 * annual. 2021: Dividends per share (FY) 0.85 USD, Dividend yield (FY) 0.58%; 2022: …".
 */
import type {
  CardChartSeries,
  ChartColumn,
  DonutArcInput,
  DonutChartProps,
  DotPlotPointInput,
  WaterfallChartProps,
  WaterfallChartStep,
} from '@/features/financials/components/charts/chart-types';
import { formatChartValue, hasChartValueUnit } from '@/features/financials/lib/scale';
import { NO_VALUE, formatCompactFigure } from '@/lib/financial-number-format';

/** A printed figure and the unit after it; `null` prints none. */
export interface ChartFigureText {
  text: string;
  unit: string | null;
}

const joinFigure = ({ text, unit }: ChartFigureText) => (unit === null ? text : `${text} ${unit}`);

/** The title, then the figures; the title alone when there are none. */
export const labelChartWithFigures = (title: string, figures: string): string =>
  figures === '' ? title : `${title}. ${figures}`;

/** A card series at one column: money and per-share carry the currency, a missing value none. */
export const readSeriesFigure = (
  entry: CardChartSeries,
  column: number,
  currency: string | null,
): ChartFigureText => {
  const value = entry.values[column] ?? null;
  const hasValue = value !== null && Number.isFinite(value);
  return {
    text: formatChartValue(value, entry.valueKind),
    unit: hasValue && hasChartValueUnit(entry.valueKind) ? currency : null,
  };
};

/**
 * A waterfall step. Revenue to profit prints a decrease signed ("−191.12 M"); Capital structure
 * prints the cash it subtracts as the amount held ("508.76 M").
 */
export const readWaterfallStepFigure = (
  step: WaterfallChartStep,
  variant: WaterfallChartProps['variant'],
  currency: string | null,
): ChartFigureText => {
  const { value } = step;
  if (value === null || !Number.isFinite(value)) return { text: NO_VALUE, unit: null };
  return {
    text: formatCompactFigure(variant === 'split' ? Math.abs(value) : value, {
      fixedSmallFigures: true,
    }),
    unit: currency,
  };
};

/** "2025: Revenue 455.71 M USD, Net income −38.23 M USD, Net margin −8.39%; …" */
export const describeBarLineFigures = (
  columns: readonly ChartColumn[],
  series: readonly CardChartSeries[],
  currency: string | null,
): string =>
  columns
    .map((column, index) => {
      const figures = series.map(
        (entry) => `${entry.tooltipLabel} ${joinFigure(readSeriesFigure(entry, index, currency))}`,
      );
      return `${column.label}: ${figures.join(', ')}`;
    })
    .join('; ');

/**
 * "Q2 '26: Date Aug 6, 2026, Actual 0.06 USD, Estimate 0.02 USD, Surprise 0.04 USD (296.48%); …".
 * A line the tooltip leaves out is left out, and so is a quarter with none.
 */
export const describeDotPlotFigures = (
  points: readonly DotPlotPointInput[],
  unit: string | null,
): string =>
  points
    .flatMap((point) => {
      const { dateText, actualText, estimateText, surpriseText, surprisePercentText } =
        point.tooltip;
      const withUnit = (text: string) => joinFigure({ text, unit });
      const lines = [
        dateText === null ? null : `Date ${dateText}`,
        actualText === null ? null : `Actual ${withUnit(actualText)}`,
        estimateText === null ? null : `Estimate ${withUnit(estimateText)}`,
        surpriseText === null
          ? null
          : `Surprise ${withUnit(surpriseText)}${
              surprisePercentText === null ? '' : ` (${surprisePercentText})`
            }`,
      ].filter((line) => line !== null);
      return lines.length === 0 ? [] : [`${point.label}: ${lines.join(', ')}`];
    })
    .join('; ');

/** "Revenue 455.71 M USD, COGS −318.80 M USD, …": every step as its tooltip prints it. */
export const describeWaterfallFigures = (
  steps: readonly WaterfallChartStep[],
  variant: WaterfallChartProps['variant'],
  currency: string | null,
): string =>
  steps
    .map(
      (step) =>
        `${step.tooltipLabel} ${joinFigure(readWaterfallStepFigure(step, variant, currency))}`,
    )
    .join(', ');

/** A donut arc or track as its tooltip prints it: "Free Float shares 80.53 M (94.85%)". */
const describeDonutFigure = ({
  label,
  valueText,
  unit,
  shareText,
}: Pick<DonutArcInput, 'label' | 'valueText' | 'unit' | 'shareText'>) =>
  `${label} ${joinFigure({ text: valueText, unit: unit ?? null })}${shareText ? ` (${shareText})` : ''}`;

/** "Market Cap 8.99 B USD, Revenue (TTM) 455.71 M USD, …": the track, then every arc. */
export const describeDonutFigures = (
  arcs: readonly DonutArcInput[],
  track?: DonutChartProps['track'],
): string => [...(track ? [track] : []), ...arcs].map(describeDonutFigure).join(', ');
