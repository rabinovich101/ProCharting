export const DEFAULT_PYTHON_STRATEGY_SOURCE = `# Python beta — AST-only ProCharting SDK
from procharting import strategy, ema, crossover, crossunder, enter_long, exit_long

strategy(
    "EMA crossover",
    initial_capital=10000,
    commission=0.10,
    slippage=0.05,
    position_size=100,
)

fast = ema(close, 12)
slow = ema(close, 26)

enter_long(crossover(fast, slow))
exit_long(crossunder(fast, slow))`;

export const PYTHON_STRATEGY_GUIDE = [
  {
    heading: 'Safe Python subset',
    body: 'Python beta is parsed into ProScript by an isolated AST-only service. User code is never executed. Files, network, packages, attributes, loops, functions, classes, comprehensions, reflection, and arbitrary imports are rejected.',
  },
  {
    heading: 'Approved SDK',
    body: 'Import only from procharting: strategy, sma, ema, rsi, rma, highest, lowest, atr, percentile, crossover, crossunder, enter_long, exit_long, enter_short, exit_short, stop_loss, and trailing_stop.',
  },
  {
    heading: 'Series and rules',
    body: 'Define indicators with simple assignments over open, high, low, close, volume, and bar_index. Pass bounded boolean conditions to the four enter/exit functions. stop_loss(3) means 3%; stop_loss(2 * atr14) uses a sampled series distance.',
  },
  {
    heading: 'Beta limits',
    body: 'Python strategies currently run on explicitly selected symbols only. They use the same deterministic ProScript execution, cached candles, capital model, metrics, and trade ledger as native ProScript.',
  },
] as const;
