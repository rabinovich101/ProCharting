/**
 * Authoring defaults for the Python half of the Publish indicator dialog.
 *
 * Mirrors `features/backtester/pythonStrategy.ts`: the same AST-only service
 * lowers both, and the two files differ only in which SDK surface they teach.
 */

export const DEFAULT_PYTHON_INDICATOR_SOURCE = `# Python beta — AST-only ProCharting SDK
from procharting import indicator, ema, plot

indicator("EMA ribbon", overlay=True)

fast = ema(close, 9)
slow = ema(close, 21)

plot(fast)
plot(slow)`;

export interface IndicatorSyntaxEntry {
  readonly label: string;
  readonly lines: readonly string[];
  readonly note?: string;
}

export const PROSCRIPT_INDICATOR_SYNTAX: readonly IndicatorSyntaxEntry[] = [
  {
    label: 'Name — this line names it',
    lines: ['indicator "Momentum"'],
    note: 'The only place a study is named. It is what the community library lists and what the chart legend shows; the footer under the editor reads it back as you type.',
  },
  {
    label: 'Chart placement',
    lines: ['overlay = true', 'overlay = false'],
    note: 'True draws on price; false opens an oscillator pane.',
  },
  {
    label: 'Series',
    lines: ['ma = sma(close, 20)', 'trend = ema(close, 9)', 'strength = rsi(close, 14)'],
  },
  {
    label: 'Output',
    lines: ['plot ma', 'plotshape buy triangle_up below', 'plotshape sell triangle_down above'],
    note: 'plot draws a line. plotshape reads the series as a condition and marks the bars where it is non-zero — triangle_up, triangle_down or cross, above or below the bar. Five of each at most.',
  },
];

export const PYTHON_INDICATOR_SYNTAX: readonly IndicatorSyntaxEntry[] = [
  {
    label: 'Approved imports',
    lines: ['from procharting import indicator, ema, plot'],
    note: 'Only indicator, plot, plot_shape, sma, ema, rsi, rma, highest, lowest, atr, percentile, crossover and crossunder.',
  },
  {
    label: 'Name — this line names it',
    lines: ['indicator("Momentum", overlay=False)'],
    note: 'The first argument is the only place a study is named — the community library lists it and the chart legend shows it. overlay=True draws on price; False opens an oscillator pane.',
  },
  {
    label: 'Series',
    lines: ['ma = sma(close, 20)', 'strength = rsi(close, 14)'],
    note: 'Plain assignments over open, high, low, close, volume and bar_index.',
  },
  {
    label: 'Output',
    lines: [
      'plot(ma)',
      'plot_shape(buy, shape="triangle_up")',
      'plot_shape(sell, shape="triangle_down", position="above")',
    ],
    note: 'A defined series name, never an inline expression. plot() draws a line; plot_shape() marks the bars where the series is non-zero. Five of each at most.',
  },
];

export const PYTHON_INDICATOR_GUIDE_NOTE =
  'Parsed by an isolated AST-only service and lowered to ProScript. Your code is never executed.';
