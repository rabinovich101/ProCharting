export interface StrategyCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type StrategySide = 'long' | 'short';

export interface StrategySettings {
  initialCapital: number;
  commissionPercent: number;
  slippagePercent: number;
  positionSizePercent: number;
}

export interface StrategyTrade {
  side: StrategySide;
  entryTime: number;
  exitTime: number;
  entryIndex: number;
  exitIndex: number;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  entryCommission: number;
  exitCommission: number;
  totalCommission: number;
  grossPnl: number;
  netPnl: number;
  returnPercent: number;
  holdingBars: number;
  holdingMilliseconds: number;
  initialRiskAmount: number | null;
  rMultiple: number | null;
  exitReason: 'rule' | 'reversal' | 'stop' | 'end-of-data';
  entryRuleLine: number;
  exitRuleLine: number | null;
}

export interface StrategyEquityPoint {
  index: number;
  time: number;
  equity: number;
  drawdown: number;
  drawdownPercent: number;
  inMarket: boolean;
}

export const STRATEGY_METRICS_SCHEMA_VERSION = 2;
export const STRATEGY_RETURN_SKETCH_MAX_CENTROIDS = 33;

export type StrategyReturnQuantileCentroid = [mean: number, weight: number];

export interface StrategyReturnQuantileSketch {
  count: number;
  estimated: boolean;
  centroids: StrategyReturnQuantileCentroid[];
}

export interface StrategyTradeExtreme {
  netProfit: number;
  returnPercent: number;
}

export interface StrategySideStatistics {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  netProfit: number;
  grossProfit: number;
  grossLoss: number;
  returnPercentSum: number;
}

export interface StrategyTradeStatistics {
  returnPercentSum: number;
  winningReturnPercentSum: number;
  losingReturnPercentSum: number;
  largestWinner: StrategyTradeExtreme | null;
  largestLoser: StrategyTradeExtreme | null;
  returnQuantileSketch: StrategyReturnQuantileSketch;
  rMultipleSum: number;
  rMultipleTrades: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  holdingBarsSum: number;
  holdingMillisecondsSum: number;
  long: StrategySideStatistics;
  short: StrategySideStatistics;
}

export interface StrategyMetrics {
  metricsSchemaVersion: number;
  initialCapital: number;
  finalEquity: number;
  netProfit: number;
  netProfitPercent: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  totalCommission: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePercent: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number | null;
  buyAndHoldReturn: number;
  buyAndHoldReturnPercent: number;
  exposurePercent: number;
  tradeStatistics: StrategyTradeStatistics;
}

export interface StrategyRunResult {
  program: CompiledProScript;
  candles: StrategyCandle[];
  series: Record<string, Array<number | null>>;
  metrics: StrategyMetrics;
  trades: StrategyTrade[];
  equityCurve: StrategyEquityPoint[];
}

export type StrategyBacktestResult = StrategyRunResult;

/**
 * Server-job result that deliberately retains only aggregate scalar metrics.
 * Detailed candles, series, trades, equity points, and compiled source stay out
 * of durable batch results.
 */
export interface StrategyCompactRunResult {
  metrics: StrategyMetrics;
}

const compressStrategyReturnCentroids = (
  input: readonly StrategyReturnQuantileCentroid[],
  inheritedEstimate: boolean,
  maxCentroids = STRATEGY_RETURN_SKETCH_MAX_CENTROIDS,
): StrategyReturnQuantileSketch => {
  const centroids = input
    .filter(([mean, weight]) => Number.isFinite(mean) && Number.isFinite(weight) && weight > 0)
    .map(([mean, weight]): StrategyReturnQuantileCentroid => [mean, weight])
    .sort(([left], [right]) => left - right);
  const totalWeight = centroids.reduce((sum, [, weight]) => sum + weight, 0);
  const safeMaximum = Math.max(1, Math.floor(maxCentroids));

  if (centroids.length <= safeMaximum) {
    return {
      count: Math.max(0, Math.round(totalWeight)),
      estimated: inheritedEstimate,
      centroids,
    };
  }

  const targetWeight = totalWeight / safeMaximum;
  const compressed: StrategyReturnQuantileCentroid[] = [];
  let currentWeight = 0;
  let currentWeightedMean = 0;

  const flush = (): void => {
    if (currentWeight <= 0) return;
    compressed.push([currentWeightedMean / currentWeight, currentWeight]);
    currentWeight = 0;
    currentWeightedMean = 0;
  };

  for (const [mean, weight] of centroids) {
    let remaining = weight;
    while (remaining > Number.EPSILON) {
      const finalBucket = compressed.length >= safeMaximum - 1;
      const capacity = finalBucket ? remaining : Math.max(0, targetWeight - currentWeight);
      if (!finalBucket && capacity <= Number.EPSILON) {
        flush();
        continue;
      }
      const taken = finalBucket ? remaining : Math.min(remaining, capacity);
      currentWeightedMean += mean * taken;
      currentWeight += taken;
      remaining -= taken;
      if (!finalBucket && currentWeight >= targetWeight - Number.EPSILON) flush();
    }
  }
  flush();

  return {
    count: Math.max(0, Math.round(totalWeight)),
    estimated: true,
    centroids: compressed,
  };
};

export const createStrategyReturnQuantileSketch = (
  values: readonly number[],
  maxCentroids = STRATEGY_RETURN_SKETCH_MAX_CENTROIDS,
): StrategyReturnQuantileSketch =>
  compressStrategyReturnCentroids(
    values
      .filter((value) => Number.isFinite(value))
      .map((value): StrategyReturnQuantileCentroid => [value, 1]),
    false,
    maxCentroids,
  );

export const mergeStrategyReturnQuantileSketches = (
  sketches: readonly StrategyReturnQuantileSketch[],
  maxCentroids = STRATEGY_RETURN_SKETCH_MAX_CENTROIDS,
): StrategyReturnQuantileSketch =>
  compressStrategyReturnCentroids(
    sketches.flatMap((sketch) => sketch.centroids),
    sketches.some((sketch) => sketch.estimated),
    maxCentroids,
  );

export const readStrategyReturnQuantile = (
  sketch: StrategyReturnQuantileSketch,
  quantile: number,
): number | null => {
  const centroids = sketch.centroids
    .filter(([mean, weight]) => Number.isFinite(mean) && Number.isFinite(weight) && weight > 0)
    .sort(([left], [right]) => left - right);
  const totalWeight = centroids.reduce((sum, [, weight]) => sum + weight, 0);
  if (centroids.length === 0 || totalWeight <= 0) return null;

  const clamped = Math.min(1, Math.max(0, quantile));
  const rank = clamped * Math.max(0, totalWeight - 1);
  const valueAtRank = (target: number): number => {
    let cumulative = 0;
    for (const [mean, weight] of centroids) {
      cumulative += weight;
      if (target < cumulative) return mean;
    }
    return centroids[centroids.length - 1]?.[0] ?? 0;
  };
  const lowerRank = Math.floor(rank);
  const upperRank = Math.ceil(rank);
  const lower = valueAtRank(lowerRank);
  const upper = valueAtRank(upperRank);
  return lower + (upper - lower) * (rank - lowerRank);
};

type SeriesFunction = 'sma' | 'ema' | 'rsi' | 'rma' | 'atr' | 'highest' | 'lowest' | 'percentile';
type ComparisonOperator = '>' | '>=' | '<' | '<=' | '==' | '!=';
type ArithmeticOperator = '+' | '-' | '*' | '/';

/**
 * One grammar covers both values and conditions. A condition is simply an
 * expression read for truthiness: true when the value is finite and non-zero.
 * That keeps `close > sma50` and `up_trend ? pullback : na` in the same parser
 * and lets boolean intermediates be stored as ordinary 1/0 series.
 */
type Expression =
  | { kind: 'number'; value: number }
  | { kind: 'series'; name: string }
  | { kind: 'offset'; operand: Expression; bars: number }
  | { kind: 'call'; fn: SeriesFunction; args: Expression[] }
  | { kind: 'negate'; operand: Expression }
  | { kind: 'not'; operand: Expression }
  | { kind: 'arithmetic'; operator: ArithmeticOperator; left: Expression; right: Expression }
  | { kind: 'comparison'; operator: ComparisonOperator; left: Expression; right: Expression }
  | { kind: 'cross'; direction: 'over' | 'under'; left: Expression; right: Expression }
  | { kind: 'and'; left: Expression; right: Expression }
  | { kind: 'or'; left: Expression; right: Expression }
  | { kind: 'conditional'; test: Expression; whenTrue: Expression; whenFalse: Expression };

interface SeriesDefinition {
  name: string;
  expression: Expression;
  line: number;
}

interface StrategyRule {
  action: 'enter' | 'exit';
  side: StrategySide;
  condition: Expression;
  line: number;
}

/**
 * A protective exit measured in multiples of a frozen unit. `series` names an
 * indicator sampled once at entry (Pine's `atr_entry := atr_14[1]`); `percent`
 * measures against the fill price instead.
 */
export interface RiskExitDefinition {
  multiple: number;
  unit: { kind: 'series'; name: string } | { kind: 'percent' };
  line: number;
}

export interface CompiledProScript {
  version: 1;
  source: string;
  title: string;
  initialCapital: number;
  commissionPercent: number;
  slippagePercent: number;
  positionSizePercent: number;
  series: SeriesDefinition[];
  rules: StrategyRule[];
  stopLoss: RiskExitDefinition | null;
  trailingStop: RiskExitDefinition | null;
}

export const PROSCRIPT_SIGNALS = ['enterLong', 'exitLong', 'enterShort', 'exitShort'] as const;
export type ProScriptSignal = (typeof PROSCRIPT_SIGNALS)[number];

export interface ProScriptSignalEvaluation {
  time: number;
  matched: boolean;
  matchingRuleLines: number[];
  values: Record<string, number | null>;
}

export type ProScriptIndicatorPane = 'price' | 'oscillator';

interface ProScriptIndicatorPlot {
  series: string;
  line: number;
}

/** The marker vocabulary `plotshape` spends, mirroring `IndicatorMarker.shape`. */
export type ProScriptShapeKind = 'triangle_up' | 'triangle_down' | 'cross';
export type ProScriptShapePosition = 'above' | 'below';

/**
 * A `plotshape` statement. Unlike `plot`, the series is read as a condition:
 * the marker is drawn on the bars where it is finite and non-zero, which is the
 * same truthiness rule order rules use.
 */
export interface ProScriptIndicatorShape {
  series: string;
  shape: ProScriptShapeKind;
  position: ProScriptShapePosition;
  line: number;
}

export interface CompiledProScriptIndicator {
  version: 1;
  source: string;
  title: string;
  pane: ProScriptIndicatorPane;
  series: SeriesDefinition[];
  plots: ProScriptIndicatorPlot[];
  shapes: ProScriptIndicatorShape[];
}

export interface ProScriptIndicatorRunResult {
  program: CompiledProScriptIndicator;
  candles: StrategyCandle[];
  plots: Array<{
    label: string;
    values: Array<number | null>;
  }>;
  /** One entry per `plotshape`, already reduced to the bars that matched. */
  shapes: Array<{
    label: string;
    shape: ProScriptShapeKind;
    position: ProScriptShapePosition;
    indexes: number[];
  }>;
}

const BASE_SERIES = new Set(['open', 'high', 'low', 'close', 'volume', 'bar_index']);

/**
 * Argument shape per function. `constantArgs` lists positions that must be
 * written as plain numbers (window lengths and percentile ranks), matching
 * Pine's requirement that lookbacks be compile-time constants.
 */
const FUNCTION_SPECS: Record<
  SeriesFunction,
  { arity: number; lengthArgs: readonly number[]; rankArg?: number }
> = {
  sma: { arity: 2, lengthArgs: [1] },
  ema: { arity: 2, lengthArgs: [1] },
  rsi: { arity: 2, lengthArgs: [1] },
  rma: { arity: 2, lengthArgs: [1] },
  highest: { arity: 2, lengthArgs: [1] },
  lowest: { arity: 2, lengthArgs: [1] },
  atr: { arity: 1, lengthArgs: [0] },
  percentile: { arity: 3, lengthArgs: [1], rankArg: 2 },
};
const FUNCTION_NAMES = Object.keys(FUNCTION_SPECS) as SeriesFunction[];

const RESERVED_NAMES = new Set([
  ...BASE_SERIES,
  ...FUNCTION_NAMES,
  'strategy',
  'initial_capital',
  'commission',
  'slippage',
  'position_size',
  'stop_loss',
  'trailing_stop',
  'enter',
  'exit',
  'long',
  'short',
  'when',
  'and',
  'or',
  'not',
  'na',
  'crossover',
  'crossunder',
]);
const INDICATOR_RESERVED_NAMES = new Set([
  ...RESERVED_NAMES,
  'indicator',
  'overlay',
  'plot',
  'plotshape',
  'true',
  'false',
]);
const SHAPE_KINDS = new Set<ProScriptShapeKind>(['triangle_up', 'triangle_down', 'cross']);
const SHAPE_POSITIONS = new Set<ProScriptShapePosition>(['above', 'below']);
/** Where a marker sits when the statement does not say, by convention. */
const DEFAULT_SHAPE_POSITION: Record<ProScriptShapeKind, ProScriptShapePosition> = {
  triangle_up: 'below',
  triangle_down: 'above',
  cross: 'above',
};
const DEFAULT_SETTINGS: StrategySettings = {
  initialCapital: 10_000,
  commissionPercent: 0.1,
  slippagePercent: 0.05,
  positionSizePercent: 100,
};
const MAX_SOURCE_LENGTH = 20_000;
const MAX_SOURCE_LINES = 400;
const MAX_SERIES = 32;
const MAX_RULES = 16;
const MAX_INDICATOR_PLOTS = 5;
const MAX_INDICATOR_SHAPES = 5;
const MAX_LOOKBACK = 2_000;
const MAX_BARS = 100_000;

const STRATEGY_TIMEFRAME_MS: Record<string, number> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '8h': 8 * 60 * 60_000,
  '12h': 12 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
  '1w': 7 * 24 * 60 * 60_000,
};

const toEpochMilliseconds = (time: number): number =>
  Math.abs(time) < 10_000_000_000 ? time * 1000 : time;

const getCandleCloseTime = (time: number, timeframe: string): number => {
  const start = toEpochMilliseconds(time);
  if (timeframe === '1M') {
    const date = new Date(start);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  }

  const duration = STRATEGY_TIMEFRAME_MS[timeframe];
  return duration === undefined ? Number.POSITIVE_INFINITY : start + duration;
};

export const selectCompletedStrategyCandles = (
  candles: readonly StrategyCandle[],
  timeframe: string,
  now = Date.now(),
): readonly StrategyCandle[] => {
  const lastCandle = candles.at(-1);
  if (!lastCandle || getCandleCloseTime(lastCandle.time, timeframe) <= now) return candles;
  return candles.slice(0, -1);
};

export const DEFAULT_PROSCRIPT_SOURCE = `# ProScript v1 — EMA crossover
strategy "EMA crossover"
initial_capital = 10000
commission = 0.10%
slippage = 0.05%
position_size = 100%

fast = ema(close, 12)
slow = ema(close, 26)

enter long when crossover(fast, slow)
exit long when crossunder(fast, slow)
enter short when crossunder(fast, slow)
exit short when crossover(fast, slow)`;

export const DEFAULT_PROSCRIPT_INDICATOR_SOURCE = `# ProScript v1 — custom indicator
indicator "EMA ribbon"
overlay = true

fast = ema(close, 9)
slow = ema(close, 21)

plot fast
plot slow`;

export class ProScriptError extends Error {
  readonly line: number | null;

  constructor(message: string, line?: number) {
    super(line === undefined ? message : `Line ${line}: ${message}`);
    this.name = 'ProScriptError';
    this.line = line ?? null;
  }
}

interface Token {
  kind: 'identifier' | 'number' | 'operator' | 'punctuation' | 'arithmetic';
  value: string;
}

const PUNCTUATION = new Set(['(', ')', ',', '[', ']', '?', ':']);

const tokenizeCondition = (source: string, line: number): Token[] => {
  const tokens: Token[] = [];
  let index = 0;

  while (index < source.length) {
    const rest = source.slice(index);
    const whitespace = rest.match(/^\s+/);
    if (whitespace) {
      index += whitespace[0].length;
      continue;
    }

    const operator = rest.match(/^(>=|<=|==|!=|>|<)/);
    if (operator) {
      tokens.push({ kind: 'operator', value: operator[0] });
      index += operator[0].length;
      continue;
    }

    const punctuation = rest[0];
    if (PUNCTUATION.has(punctuation)) {
      tokens.push({ kind: 'punctuation', value: punctuation });
      index += 1;
      continue;
    }

    if (punctuation === '+' || punctuation === '-' || punctuation === '*' || punctuation === '/') {
      tokens.push({ kind: 'arithmetic', value: punctuation });
      index += 1;
      continue;
    }

    const number = rest.match(/^(?:\d+(?:\.\d*)?|\.\d+)/);
    if (number) {
      tokens.push({ kind: 'number', value: number[0] });
      index += number[0].length;
      continue;
    }

    const identifier = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (identifier) {
      tokens.push({ kind: 'identifier', value: identifier[0].toLowerCase() });
      index += identifier[0].length;
      continue;
    }

    throw new ProScriptError(`Unexpected token "${rest[0]}" in condition.`, line);
  }

  return tokens;
};

/**
 * Recursive-descent parser over the single expression grammar, loosest binding
 * first:
 *
 *   conditional := or ( "?" conditional ":" conditional )?
 *   or          := and ( "or" and )*
 *   and         := comparison ( "and" comparison )*
 *   comparison  := additive ( ( ">" | ">=" | "<" | "<=" | "==" | "!=" ) additive )?
 *   additive    := multiplicative ( ( "+" | "-" ) multiplicative )*
 *   multiplicative := unary ( ( "*" | "/" ) unary )*
 *   unary       := ( "-" | "not" ) unary | postfix
 *   postfix     := primary ( "[" integer "]" )*
 *   primary     := number | "na" | call | series | "(" conditional ")"
 */
class ExpressionParser {
  private index = 0;
  private readonly tokens: Token[];
  private readonly knownSeries: Set<string>;
  private readonly line: number;

  constructor(tokens: Token[], knownSeries: Set<string>, line: number) {
    this.tokens = tokens;
    this.knownSeries = knownSeries;
    this.line = line;
  }

  parse(emptyMessage = 'A rule needs a condition after "when".'): Expression {
    if (this.tokens.length === 0) throw new ProScriptError(emptyMessage, this.line);
    const expression = this.parseConditional();
    const unexpectedToken = this.peek();
    if (unexpectedToken) {
      throw new ProScriptError(
        `Unexpected token "${unexpectedToken.value}" in expression.`,
        this.line,
      );
    }
    return expression;
  }

  private parseConditional(): Expression {
    const test = this.parseOr();
    if (!this.matchPunctuation('?')) return test;
    const whenTrue = this.parseConditional();
    this.expectPunctuation(':');
    return { kind: 'conditional', test, whenTrue, whenFalse: this.parseConditional() };
  }

  private parseOr(): Expression {
    let left = this.parseAnd();
    while (this.matchIdentifier('or')) {
      left = { kind: 'or', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): Expression {
    let left = this.parseComparison();
    while (this.matchIdentifier('and')) {
      left = { kind: 'and', left, right: this.parseComparison() };
    }
    return left;
  }

  private parseComparison(): Expression {
    const left = this.parseAdditive();
    const operator = this.peek();
    if (operator?.kind !== 'operator') return left;
    this.index += 1;
    return {
      kind: 'comparison',
      operator: operator.value as ComparisonOperator,
      left,
      right: this.parseAdditive(),
    };
  }

  private parseAdditive(): Expression {
    let left = this.parseMultiplicative();
    for (;;) {
      const token = this.peek();
      if (token?.kind !== 'arithmetic' || (token.value !== '+' && token.value !== '-')) break;
      this.index += 1;
      left = {
        kind: 'arithmetic',
        operator: token.value as ArithmeticOperator,
        left,
        right: this.parseMultiplicative(),
      };
    }
    return left;
  }

  private parseMultiplicative(): Expression {
    let left = this.parseUnary();
    for (;;) {
      const token = this.peek();
      if (token?.kind !== 'arithmetic' || (token.value !== '*' && token.value !== '/')) break;
      this.index += 1;
      left = {
        kind: 'arithmetic',
        operator: token.value as ArithmeticOperator,
        left,
        right: this.parseUnary(),
      };
    }
    return left;
  }

  private parseUnary(): Expression {
    const token = this.peek();
    if (token?.kind === 'arithmetic' && token.value === '-') {
      this.index += 1;
      return { kind: 'negate', operand: this.parseUnary() };
    }
    if (token?.kind === 'identifier' && token.value === 'not') {
      this.index += 1;
      return { kind: 'not', operand: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expression {
    let operand = this.parsePrimary();
    while (this.matchPunctuation('[')) {
      const token = this.peek();
      if (token?.kind !== 'number') {
        throw new ProScriptError('A bar offset must be a whole number, as in close[1].', this.line);
      }
      this.index += 1;
      const bars = Number(token.value);
      if (!Number.isInteger(bars) || bars < 0 || bars > MAX_LOOKBACK) {
        throw new ProScriptError(`A bar offset must be between 0 and ${MAX_LOOKBACK}.`, this.line);
      }
      this.expectPunctuation(']');
      operand = { kind: 'offset', operand, bars };
    }
    return operand;
  }

  private parsePrimary(): Expression {
    if (this.matchPunctuation('(')) {
      const expression = this.parseConditional();
      this.expectPunctuation(')');
      return expression;
    }

    const token = this.peek();
    if (!token) {
      throw new ProScriptError('Expression ended before a value was provided.', this.line);
    }
    this.index += 1;

    if (token.kind === 'number') return { kind: 'number', value: Number(token.value) };
    if (token.kind !== 'identifier') {
      throw new ProScriptError(`Expected a series or number, found "${token.value}".`, this.line);
    }
    if (token.value === 'na') return { kind: 'number', value: Number.NaN };

    if (token.value === 'crossover' || token.value === 'crossunder') {
      this.expectPunctuation('(');
      const left = this.parseConditional();
      this.expectPunctuation(',');
      const right = this.parseConditional();
      this.expectPunctuation(')');
      return {
        kind: 'cross',
        direction: token.value === 'crossover' ? 'over' : 'under',
        left,
        right,
      };
    }

    if ((FUNCTION_NAMES as string[]).includes(token.value)) {
      const fn = token.value as SeriesFunction;
      const spec = FUNCTION_SPECS[fn];
      this.expectPunctuation('(');
      const args: Expression[] = [];
      if (!this.matchPunctuation(')')) {
        do {
          args.push(this.parseConditional());
        } while (this.matchPunctuation(','));
        this.expectPunctuation(')');
      }
      if (args.length !== spec.arity) {
        throw new ProScriptError(
          `${fn}() takes ${spec.arity} argument${spec.arity === 1 ? '' : 's'}, found ${args.length}.`,
          this.line,
        );
      }
      for (const position of spec.lengthArgs) {
        const argument = args[position];
        const length = argument.kind === 'number' ? argument.value : Number.NaN;
        if (!Number.isInteger(length) || length < 1 || length > MAX_LOOKBACK) {
          throw new ProScriptError(
            `Indicator length must be between 1 and ${MAX_LOOKBACK}.`,
            this.line,
          );
        }
      }
      if (spec.rankArg !== undefined) {
        const argument = args[spec.rankArg];
        const rank = argument.kind === 'number' ? argument.value : Number.NaN;
        if (!Number.isFinite(rank) || rank < 0 || rank > 1) {
          throw new ProScriptError(
            'A percentile rank must be a number between 0 and 1, as in percentile(x, 252, 0.6).',
            this.line,
          );
        }
      }
      return { kind: 'call', fn, args };
    }

    this.assertKnownSeries(token.value);
    return { kind: 'series', name: token.value };
  }

  private assertKnownSeries(name: string): void {
    if (!this.knownSeries.has(name)) {
      throw new ProScriptError(`Unknown series "${name}". Define it above this rule.`, this.line);
    }
  }

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private matchIdentifier(value: string): boolean {
    const token = this.peek();
    if (token?.kind !== 'identifier' || token.value !== value) return false;
    this.index += 1;
    return true;
  }

  private matchPunctuation(value: string): boolean {
    const token = this.peek();
    if (token?.kind !== 'punctuation' || token.value !== value) return false;
    this.index += 1;
    return true;
  }

  private expectPunctuation(value: string): void {
    if (!this.matchPunctuation(value)) {
      throw new ProScriptError(`Expected "${value}" in expression.`, this.line);
    }
  }
}

const stripComment = (source: string): string => {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if ((character === '"' || character === "'") && source[index - 1] !== '\\') {
      quote = quote === character ? null : (quote ?? character);
      continue;
    }
    if (quote) continue;
    if (character === '#') return source.slice(0, index);
    if (character === '/' && source[index + 1] === '/') return source.slice(0, index);
  }
  return source;
};

const parseSettingValue = (
  source: string,
  line: number,
  label: string,
  minimum: number,
  maximum: number,
  allowPercent = true,
): number => {
  const match = source.trim().match(/^(\d+(?:\.\d*)?|\.\d+)\s*(%)?$/);
  if (!match) throw new ProScriptError(`${label} must be a number.`, line);
  if (!allowPercent && match[2])
    throw new ProScriptError(`${label} is a currency amount, not a percent.`, line);
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new ProScriptError(`${label} must be between ${minimum} and ${maximum}.`, line);
  }
  return value;
};

const readProScriptLines = (source: string): string[] => {
  if (source.length > MAX_SOURCE_LENGTH) {
    throw new ProScriptError(
      `Source is limited to ${MAX_SOURCE_LENGTH.toLocaleString()} characters.`,
    );
  }

  const lines = source.split(/\r?\n/);
  if (lines.length > MAX_SOURCE_LINES) {
    throw new ProScriptError(`Source is limited to ${MAX_SOURCE_LINES} lines.`);
  }

  return lines;
};

const parseSeriesDefinition = ({
  line,
  lineNumber,
  series,
  knownSeries,
  reservedNames,
  programKind,
}: {
  line: string;
  lineNumber: number;
  series: SeriesDefinition[];
  knownSeries: Set<string>;
  reservedNames: Set<string>;
  programKind: 'strategy' | 'indicator';
}): boolean => {
  const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);
  if (!match) return false;

  if (series.length >= MAX_SERIES) {
    const article = programKind === 'indicator' ? 'An' : 'A';
    throw new ProScriptError(
      `${article} ${programKind} can define at most ${MAX_SERIES} series.`,
      lineNumber,
    );
  }

  const seriesName = match[1].toLowerCase();
  if (reservedNames.has(seriesName) || knownSeries.has(seriesName)) {
    throw new ProScriptError(
      `Series name "${seriesName}" is reserved or already defined.`,
      lineNumber,
    );
  }

  const expression = new ExpressionParser(
    tokenizeCondition(match[2], lineNumber),
    knownSeries,
    lineNumber,
  ).parse(`Series "${seriesName}" needs a value.`);

  series.push({ name: seriesName, expression, line: lineNumber });
  knownSeries.add(seriesName);
  return true;
};

const RISK_EXIT_PERCENT = /^(\d+(?:\.\d*)?|\.\d+)\s*%$/;
const RISK_EXIT_MULTIPLE = /^(\d+(?:\.\d*)?|\.\d+)\s*\*\s*([A-Za-z_][A-Za-z0-9_]*)$/;

/**
 * `stop_loss = 1.5 * atr14` or `stop_loss = 3%`. The multiple is fixed at
 * compile time and the named series is sampled once at entry, so the protective
 * distance cannot drift with later bars.
 */
const parseRiskExit = (
  value: string,
  lineNumber: number,
  label: string,
  knownSeries: ReadonlySet<string>,
): RiskExitDefinition => {
  const percent = value.match(RISK_EXIT_PERCENT);
  if (percent) {
    return { multiple: Number(percent[1]), unit: { kind: 'percent' }, line: lineNumber };
  }

  const multiple = value.match(RISK_EXIT_MULTIPLE);
  if (!multiple) {
    throw new ProScriptError(
      `${label} must be "<number> * <series>" or "<number>%", as in ${label} = 2 * atr14.`,
      lineNumber,
    );
  }

  const seriesName = multiple[2].toLowerCase();
  if (!knownSeries.has(seriesName)) {
    throw new ProScriptError(
      `Unknown series "${seriesName}". Define it above this rule.`,
      lineNumber,
    );
  }
  const factor = Number(multiple[1]);
  if (!Number.isFinite(factor) || factor <= 0) {
    throw new ProScriptError(`${label} multiple must be greater than 0.`, lineNumber);
  }
  return { multiple: factor, unit: { kind: 'series', name: seriesName }, line: lineNumber };
};

export const compileProScript = (source: string): CompiledProScript => {
  const lines = readProScriptLines(source);

  const settings = { ...DEFAULT_SETTINGS };
  const settingLines = new Set<string>();
  const series: SeriesDefinition[] = [];
  const rules: StrategyRule[] = [];
  const knownSeries = new Set(BASE_SERIES);
  let name = 'Untitled strategy';
  let declarationSeen = false;
  let stopLoss: RiskExitDefinition | null = null;
  let trailingStop: RiskExitDefinition | null = null;

  lines.forEach((rawLine, zeroBasedLine) => {
    const lineNumber = zeroBasedLine + 1;
    const line = stripComment(rawLine).trim();
    if (!line) return;

    const declaration =
      line.match(/^strategy\s+(?:"([^"]+)"|'([^']+)')\s*$/i) ??
      line.match(/^strategy\s*\(\s*(?:"([^"]+)"|'([^']+)')\s*\)\s*$/i);
    if (declaration) {
      if (declarationSeen)
        throw new ProScriptError('Only one strategy declaration is allowed.', lineNumber);
      name = (declaration[1] ?? declaration[2] ?? '').trim();
      if (!name) throw new ProScriptError('Strategy name cannot be empty.', lineNumber);
      if (name.length > 80)
        throw new ProScriptError('Strategy name is limited to 80 characters.', lineNumber);
      declarationSeen = true;
      return;
    }

    const setting = line.match(/^(initial_capital|commission|slippage|position_size)\s*=\s*(.+)$/i);
    if (setting) {
      const key = setting[1].toLowerCase();
      if (settingLines.has(key))
        throw new ProScriptError(`${key} is already configured.`, lineNumber);
      settingLines.add(key);
      if (key === 'initial_capital') {
        settings.initialCapital = parseSettingValue(
          setting[2],
          lineNumber,
          'initial_capital',
          1,
          1_000_000_000,
          false,
        );
      } else if (key === 'commission') {
        settings.commissionPercent = parseSettingValue(setting[2], lineNumber, 'commission', 0, 25);
      } else if (key === 'slippage') {
        settings.slippagePercent = parseSettingValue(setting[2], lineNumber, 'slippage', 0, 25);
      } else {
        settings.positionSizePercent = parseSettingValue(
          setting[2],
          lineNumber,
          'position_size',
          0.01,
          100,
        );
      }
      return;
    }

    const riskExit = line.match(/^(stop_loss|trailing_stop)\s*=\s*(.+)$/i);
    if (riskExit) {
      const key = riskExit[1].toLowerCase();
      if (settingLines.has(key))
        throw new ProScriptError(`${key} is already configured.`, lineNumber);
      settingLines.add(key);
      const parsed = parseRiskExit(riskExit[2].trim(), lineNumber, key, knownSeries);
      if (key === 'stop_loss') stopLoss = parsed;
      else trailingStop = parsed;
      return;
    }

    if (
      parseSeriesDefinition({
        line,
        lineNumber,
        series,
        knownSeries,
        reservedNames: RESERVED_NAMES,
        programKind: 'strategy',
      })
    ) {
      return;
    }

    const rule = line.match(/^(enter|exit)\s+(long|short)\s+when\s+(.+)$/i);
    if (rule) {
      if (rules.length >= MAX_RULES) {
        throw new ProScriptError(`A strategy can define at most ${MAX_RULES} rules.`, lineNumber);
      }
      const condition = new ExpressionParser(
        tokenizeCondition(rule[3], lineNumber),
        knownSeries,
        lineNumber,
      ).parse();
      rules.push({
        action: rule[1].toLowerCase() as StrategyRule['action'],
        side: rule[2].toLowerCase() as StrategySide,
        condition,
        line: lineNumber,
      });
      return;
    }

    throw new ProScriptError(
      'Unknown statement. Open Language guide for supported syntax.',
      lineNumber,
    );
  });

  if (!declarationSeen) throw new ProScriptError('Add a strategy "Name" declaration.');
  if (!rules.some((rule) => rule.action === 'enter')) {
    throw new ProScriptError('Add at least one enter long/short rule.');
  }

  return {
    version: 1,
    source,
    title: name,
    initialCapital: settings.initialCapital,
    commissionPercent: settings.commissionPercent,
    slippagePercent: settings.slippagePercent,
    positionSizePercent: settings.positionSizePercent,
    series,
    rules,
    stopLoss,
    trailingStop,
  };
};

/**
 * Bars of history a compiled program needs before its widest series yields a value.
 *
 * Every window in this grammar is a compile-time numeric literal — `FUNCTION_SPECS.lengthArgs`
 * says which argument position holds it — so the lookback of a chained pipeline is statically
 * knowable: `sma(sma(close, 150), 30)` needs 180 bars, not 30. Definitions resolve top to
 * bottom and a name must be defined before it is used, so one pass with a memo is enough and
 * cycles are impossible.
 *
 * Deliberately a slight over-estimate: a window of N first yields at index N-1, and this counts
 * N. A bar of slack costs one extra candle in a fetch and avoids reasoning about whether any
 * given function is inclusive of its first bar.
 */
const expressionWarmupBars = (expression: Expression, resolved: Map<string, number>): number => {
  switch (expression.kind) {
    case 'number':
      return 0;
    // A base series (close, high, ...) is not in the map and needs no history.
    case 'series':
      return resolved.get(expression.name) ?? 0;
    case 'offset':
      return expression.bars + expressionWarmupBars(expression.operand, resolved);
    case 'call': {
      const spec = FUNCTION_SPECS[expression.fn];
      let windows = 0;
      for (const position of spec.lengthArgs) {
        const argument = expression.args[position];
        if (argument && argument.kind === 'number') windows += Math.max(0, argument.value);
      }
      // The source warms up first, then the window accumulates on top of it.
      let source = 0;
      expression.args.forEach((argument, index) => {
        if (spec.lengthArgs.includes(index) || index === spec.rankArg) return;
        source = Math.max(source, expressionWarmupBars(argument, resolved));
      });
      return windows + source;
    }
    case 'negate':
    case 'not':
      return expressionWarmupBars(expression.operand, resolved);
    // A cross reads the previous bar as well as this one.
    case 'cross':
      return (
        1 +
        Math.max(
          expressionWarmupBars(expression.left, resolved),
          expressionWarmupBars(expression.right, resolved),
        )
      );
    case 'arithmetic':
    case 'comparison':
    case 'and':
    case 'or':
      return Math.max(
        expressionWarmupBars(expression.left, resolved),
        expressionWarmupBars(expression.right, resolved),
      );
    case 'conditional':
      return Math.max(
        expressionWarmupBars(expression.test, resolved),
        expressionWarmupBars(expression.whenTrue, resolved),
        expressionWarmupBars(expression.whenFalse, resolved),
      );
  }
};

/**
 * Bars of history a compiled ProScript program needs before every one of its series is live.
 *
 * The chart sizes its first candle request with this, so a study with a 150-bar average is not
 * handed a window in which it can never produce a value.
 */
export const getProScriptWarmupBars = (program: {
  series: readonly SeriesDefinition[];
}): number => {
  const resolved = new Map<string, number>();
  let widest = 0;

  for (const definition of program.series) {
    const warmup = expressionWarmupBars(definition.expression, resolved);
    resolved.set(definition.name, warmup);
    widest = Math.max(widest, warmup);
  }

  return widest;
};

export const compileProScriptIndicator = (source: string): CompiledProScriptIndicator => {
  const lines = readProScriptLines(source);
  const series: SeriesDefinition[] = [];
  const plots: ProScriptIndicatorPlot[] = [];
  const shapes: ProScriptIndicatorShape[] = [];
  const knownSeries = new Set(BASE_SERIES);
  const plottedSeries = new Set<string>();
  const shapedSeries = new Set<string>();
  let name = 'Untitled indicator';
  let declarationSeen = false;
  let overlay = true;
  let overlaySeen = false;

  lines.forEach((rawLine, zeroBasedLine) => {
    const lineNumber = zeroBasedLine + 1;
    const line = stripComment(rawLine).trim();
    if (!line) return;

    const declaration =
      line.match(/^indicator\s+(?:"([^"]+)"|'([^']+)')\s*$/i) ??
      line.match(/^indicator\s*\(\s*(?:"([^"]+)"|'([^']+)')\s*\)\s*$/i);
    if (declaration) {
      if (declarationSeen) {
        throw new ProScriptError('Only one indicator declaration is allowed.', lineNumber);
      }
      name = (declaration[1] ?? declaration[2] ?? '').trim();
      if (!name) throw new ProScriptError('Indicator name cannot be empty.', lineNumber);
      if (name.length > 80) {
        throw new ProScriptError('Indicator name is limited to 80 characters.', lineNumber);
      }
      declarationSeen = true;
      return;
    }

    const overlaySetting = line.match(/^overlay\s*=\s*(true|false)\s*$/i);
    if (overlaySetting) {
      if (overlaySeen) throw new ProScriptError('overlay is already configured.', lineNumber);
      overlay = overlaySetting[1].toLowerCase() === 'true';
      overlaySeen = true;
      return;
    }

    if (
      parseSeriesDefinition({
        line,
        lineNumber,
        series,
        knownSeries,
        reservedNames: INDICATOR_RESERVED_NAMES,
        programKind: 'indicator',
      })
    ) {
      return;
    }

    const plot =
      line.match(/^plot\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i) ??
      line.match(/^plot\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*$/i);
    if (plot) {
      const seriesName = plot[1].toLowerCase();
      if (!knownSeries.has(seriesName)) {
        throw new ProScriptError(`Unknown plot series "${seriesName}".`, lineNumber);
      }
      if (plottedSeries.has(seriesName)) {
        throw new ProScriptError(`Series "${seriesName}" is already plotted.`, lineNumber);
      }
      if (plots.length >= MAX_INDICATOR_PLOTS) {
        throw new ProScriptError(
          `An indicator can plot at most ${MAX_INDICATOR_PLOTS} series.`,
          lineNumber,
        );
      }
      plottedSeries.add(seriesName);
      plots.push({ series: seriesName, line: lineNumber });
      return;
    }

    const shape =
      line.match(
        /^plotshape\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+([A-Za-z_][A-Za-z0-9_]*))?\s*$/i,
      ) ??
      line.match(
        /^plotshape\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:,\s*([A-Za-z_][A-Za-z0-9_]*)\s*)?\)\s*$/i,
      );
    if (shape) {
      const seriesName = shape[1].toLowerCase();
      const shapeKind = shape[2].toLowerCase() as ProScriptShapeKind;
      if (!knownSeries.has(seriesName)) {
        throw new ProScriptError(`Unknown plotshape series "${seriesName}".`, lineNumber);
      }
      if (!SHAPE_KINDS.has(shapeKind)) {
        throw new ProScriptError(
          `Unknown shape "${shape[2]}". Use triangle_up, triangle_down, or cross.`,
          lineNumber,
        );
      }
      const position = (
        shape[3] ? shape[3].toLowerCase() : DEFAULT_SHAPE_POSITION[shapeKind]
      ) as ProScriptShapePosition;
      if (!SHAPE_POSITIONS.has(position)) {
        throw new ProScriptError(
          `Unknown position "${shape[3]}". Use above or below.`,
          lineNumber,
        );
      }
      if (shapedSeries.has(seriesName)) {
        throw new ProScriptError(
          `Series "${seriesName}" already has a shape.`,
          lineNumber,
        );
      }
      if (shapes.length >= MAX_INDICATOR_SHAPES) {
        throw new ProScriptError(
          `An indicator can draw at most ${MAX_INDICATOR_SHAPES} shapes.`,
          lineNumber,
        );
      }
      shapedSeries.add(seriesName);
      shapes.push({ series: seriesName, shape: shapeKind, position, line: lineNumber });
      return;
    }

    throw new ProScriptError(
      'Unknown indicator statement. Use indicator, overlay, a series definition, plot, or plotshape.',
      lineNumber,
    );
  });

  if (!declarationSeen) throw new ProScriptError('Add an indicator "Name" declaration.');
  if (plots.length === 0 && shapes.length === 0) {
    throw new ProScriptError('Add at least one plot or plotshape statement.');
  }

  return {
    version: 1,
    source,
    title: name,
    pane: overlay ? 'price' : 'oscillator',
    series,
    plots,
    shapes,
  };
};

const calculateSma = (source: readonly number[], length: number): number[] => {
  const output = new Array<number>(source.length).fill(Number.NaN);
  let sum = 0;
  let invalidCount = 0;

  for (let index = 0; index < source.length; index += 1) {
    const value = source[index];
    if (Number.isFinite(value)) sum += value;
    else invalidCount += 1;

    if (index >= length) {
      const removed = source[index - length];
      if (Number.isFinite(removed)) sum -= removed;
      else invalidCount -= 1;
    }

    if (index >= length - 1 && invalidCount === 0) output[index] = sum / length;
  }

  return output;
};

const calculateEma = (source: readonly number[], length: number): number[] => {
  const output = new Array<number>(source.length).fill(Number.NaN);
  const alpha = 2 / (length + 1);
  let seedSum = 0;
  let seedCount = 0;
  let previous = Number.NaN;

  for (let index = 0; index < source.length; index += 1) {
    const value = source[index];
    if (!Number.isFinite(value)) {
      seedSum = 0;
      seedCount = 0;
      previous = Number.NaN;
      continue;
    }

    if (!Number.isFinite(previous)) {
      seedSum += value;
      seedCount += 1;
      if (seedCount === length) {
        previous = seedSum / length;
        output[index] = previous;
      }
      continue;
    }

    previous = alpha * value + (1 - alpha) * previous;
    output[index] = previous;
  }

  return output;
};

const calculateRsi = (source: readonly number[], length: number): number[] => {
  const output = new Array<number>(source.length).fill(Number.NaN);
  let gainSum = 0;
  let lossSum = 0;
  let seedCount = 0;
  let averageGain = Number.NaN;
  let averageLoss = Number.NaN;

  const toRsi = (gain: number, loss: number): number => {
    if (gain === 0 && loss === 0) return 50;
    if (loss === 0) return 100;
    if (gain === 0) return 0;
    return 100 - 100 / (1 + gain / loss);
  };

  for (let index = 1; index < source.length; index += 1) {
    const current = source[index];
    const previous = source[index - 1];
    if (!Number.isFinite(current) || !Number.isFinite(previous)) {
      gainSum = 0;
      lossSum = 0;
      seedCount = 0;
      averageGain = Number.NaN;
      averageLoss = Number.NaN;
      continue;
    }

    const change = current - previous;
    const gain = Math.max(change, 0);
    const loss = Math.max(-change, 0);

    if (!Number.isFinite(averageGain) || !Number.isFinite(averageLoss)) {
      gainSum += gain;
      lossSum += loss;
      seedCount += 1;
      if (seedCount === length) {
        averageGain = gainSum / length;
        averageLoss = lossSum / length;
        output[index] = toRsi(averageGain, averageLoss);
      }
      continue;
    }

    averageGain = (averageGain * (length - 1) + gain) / length;
    averageLoss = (averageLoss * (length - 1) + loss) / length;
    output[index] = toRsi(averageGain, averageLoss);
  }

  return output;
};

/** Wilder's smoothing: SMA seed, then `(previous * (n - 1) + value) / n`. */
const calculateRma = (source: readonly number[], length: number): number[] => {
  const output = new Array<number>(source.length).fill(Number.NaN);
  let seedSum = 0;
  let seedCount = 0;
  let previous = Number.NaN;

  for (let index = 0; index < source.length; index += 1) {
    const value = source[index];
    if (!Number.isFinite(value)) {
      seedSum = 0;
      seedCount = 0;
      previous = Number.NaN;
      continue;
    }

    if (!Number.isFinite(previous)) {
      seedSum += value;
      seedCount += 1;
      if (seedCount === length) {
        previous = seedSum / length;
        output[index] = previous;
      }
      continue;
    }

    previous = (previous * (length - 1) + value) / length;
    output[index] = previous;
  }

  return output;
};

/** Pine's `ta.tr(true)`: the first bar falls back to high − low. */
const calculateTrueRange = (candles: readonly StrategyCandle[]): number[] => {
  const output = new Array<number>(candles.length).fill(Number.NaN);

  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index];
    if (index === 0) {
      output[index] = candle.high - candle.low;
      continue;
    }
    const previousClose = candles[index - 1].close;
    output[index] = Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previousClose),
      Math.abs(candle.low - previousClose),
    );
  }

  return output;
};

const calculateExtreme = (
  source: readonly number[],
  length: number,
  wantHighest: boolean,
): number[] => {
  const output = new Array<number>(source.length).fill(Number.NaN);
  const candidates = new Int32Array(source.length);
  let head = 0;
  let tail = 0;
  let invalidCount = 0;

  for (let index = 0; index < source.length; index += 1) {
    const expiredIndex = index - length;
    if (expiredIndex >= 0) {
      if (!Number.isFinite(source[expiredIndex])) invalidCount -= 1;
      if (head < tail && candidates[head] === expiredIndex) head += 1;
    }

    const value = source[index];
    if (!Number.isFinite(value)) {
      invalidCount += 1;
    } else {
      while (head < tail) {
        const candidate = source[candidates[tail - 1]];
        if (wantHighest ? candidate > value : candidate < value) break;
        tail -= 1;
      }
      candidates[tail] = index;
      tail += 1;
    }

    if (index >= length - 1 && invalidCount === 0 && head < tail) {
      output[index] = source[candidates[head]];
    }
  }

  return output;
};

/**
 * Rolling percentile using Pine's nearest-rank convention
 * (`idx = min(floor(size * rank), size - 1)` over the ascending window).
 *
 * Non-finite entries are skipped rather than poisoning the window, which is what
 * makes conditional masking work: `up_trend ? pullback : na` contributes only on
 * the bars that pass the mask, exactly like Pine pushing into an array under an
 * `if`. The window must still be fully elapsed before any value is produced. A
 * coordinate-compressed Fenwick tree keeps inserts, removals and rank lookup
 * logarithmic instead of sorting the entire lookback again for every bar.
 */
const calculatePercentile = (source: readonly number[], length: number, rank: number): number[] => {
  const output = new Array<number>(source.length).fill(Number.NaN);
  const values = Array.from(new Set(source.filter(Number.isFinite))).sort(
    (left, right) => left - right,
  );
  if (values.length === 0) return output;

  const coordinate = new Map(values.map((value, index) => [value, index + 1]));
  const frequencies = new Int32Array(values.length + 1);
  let finiteCount = 0;

  const update = (value: number, delta: 1 | -1): void => {
    const valueIndex = coordinate.get(value);
    if (valueIndex === undefined) return;
    finiteCount += delta;
    for (let index = valueIndex; index < frequencies.length; index += index & -index) {
      frequencies[index] += delta;
    }
  };

  const valueAtRank = (oneBasedRank: number): number => {
    let coordinateIndex = 0;
    let remaining = oneBasedRank;
    let step = 1;
    while (step * 2 < frequencies.length) step *= 2;
    for (; step > 0; step = Math.floor(step / 2)) {
      const next = coordinateIndex + step;
      if (next < frequencies.length && frequencies[next] < remaining) {
        coordinateIndex = next;
        remaining -= frequencies[next];
      }
    }
    return values[coordinateIndex];
  };

  for (let index = 0; index < source.length; index += 1) {
    const value = source[index];
    if (Number.isFinite(value)) update(value, 1);

    const expired = source[index - length];
    if (index >= length && Number.isFinite(expired)) update(expired, -1);

    if (index >= length - 1 && finiteCount > 0) {
      const zeroBasedRank = Math.min(Math.floor(finiteCount * rank), finiteCount - 1);
      output[index] = valueAtRank(zeroBasedRank + 1);
    }
  }

  return output;
};

interface ExpressionContext {
  series: Record<string, number[]>;
  candles: readonly StrategyCandle[];
  cache: Map<Expression, number[]>;
  trueRange: number[] | null;
}

/** A value counts as true only when it is a real number other than zero. */
const truthy = (value: number): boolean => Number.isFinite(value) && value !== 0;

const constantArgument = (expression: Expression): number =>
  expression.kind === 'number' ? expression.value : Number.NaN;

const compareValues = (operator: ComparisonOperator, left: number, right: number): number => {
  // Matches v1: a non-finite operand makes the comparison false rather than
  // throwing, so warm-up bars simply do not fire rules.
  if (!Number.isFinite(left) || !Number.isFinite(right)) return 0;
  if (operator === '>') return left > right ? 1 : 0;
  if (operator === '>=') return left >= right ? 1 : 0;
  if (operator === '<') return left < right ? 1 : 0;
  if (operator === '<=') return left <= right ? 1 : 0;
  if (operator === '==') return left === right ? 1 : 0;
  return left !== right ? 1 : 0;
};

const applyArithmetic = (operator: ArithmeticOperator, left: number, right: number): number => {
  if (operator === '+') return left + right;
  if (operator === '-') return left - right;
  if (operator === '*') return left * right;
  return right === 0 ? Number.NaN : left / right;
};

/**
 * Expressions are evaluated once for the whole run and cached by node identity,
 * so a series referenced from several rules is computed a single time.
 */
const materialize = (expression: Expression, context: ExpressionContext): number[] => {
  const cached = context.cache.get(expression);
  if (cached) return cached;

  const barCount = context.candles.length;
  let output: number[];

  switch (expression.kind) {
    case 'number': {
      output = new Array<number>(barCount).fill(expression.value);
      break;
    }
    case 'series': {
      const values = context.series[expression.name];
      if (!values) throw new ProScriptError(`Unknown series "${expression.name}".`);
      output = values;
      break;
    }
    case 'offset': {
      const source = materialize(expression.operand, context);
      output = new Array<number>(barCount).fill(Number.NaN);
      for (let index = expression.bars; index < barCount; index += 1) {
        output[index] = source[index - expression.bars];
      }
      break;
    }
    case 'negate': {
      const source = materialize(expression.operand, context);
      output = source.map((value) => -value);
      break;
    }
    case 'not': {
      const source = materialize(expression.operand, context);
      output = source.map((value) => (truthy(value) ? 0 : 1));
      break;
    }
    case 'arithmetic': {
      const left = materialize(expression.left, context);
      const right = materialize(expression.right, context);
      output = new Array<number>(barCount);
      for (let index = 0; index < barCount; index += 1) {
        output[index] = applyArithmetic(expression.operator, left[index], right[index]);
      }
      break;
    }
    case 'comparison': {
      const left = materialize(expression.left, context);
      const right = materialize(expression.right, context);
      output = new Array<number>(barCount);
      for (let index = 0; index < barCount; index += 1) {
        output[index] = compareValues(expression.operator, left[index], right[index]);
      }
      break;
    }
    case 'and':
    case 'or': {
      const left = materialize(expression.left, context);
      const right = materialize(expression.right, context);
      output = new Array<number>(barCount);
      for (let index = 0; index < barCount; index += 1) {
        const a = truthy(left[index]);
        const b = truthy(right[index]);
        output[index] = (expression.kind === 'and' ? a && b : a || b) ? 1 : 0;
      }
      break;
    }
    case 'conditional': {
      const test = materialize(expression.test, context);
      const whenTrue = materialize(expression.whenTrue, context);
      const whenFalse = materialize(expression.whenFalse, context);
      output = new Array<number>(barCount);
      for (let index = 0; index < barCount; index += 1) {
        output[index] = truthy(test[index]) ? whenTrue[index] : whenFalse[index];
      }
      break;
    }
    case 'cross': {
      const left = materialize(expression.left, context);
      const right = materialize(expression.right, context);
      output = new Array<number>(barCount).fill(0);
      for (let index = 1; index < barCount; index += 1) {
        const currentLeft = left[index];
        const previousLeft = left[index - 1];
        const currentRight = right[index];
        const previousRight = right[index - 1];
        if (![currentLeft, previousLeft, currentRight, previousRight].every(Number.isFinite)) {
          continue;
        }
        const crossed =
          expression.direction === 'over'
            ? currentLeft > currentRight && previousLeft <= previousRight
            : currentLeft < currentRight && previousLeft >= previousRight;
        output[index] = crossed ? 1 : 0;
      }
      break;
    }
    case 'call': {
      if (expression.fn === 'atr') {
        context.trueRange ??= calculateTrueRange(context.candles);
        output = calculateRma(context.trueRange, constantArgument(expression.args[0]));
        break;
      }
      const source = materialize(expression.args[0], context);
      const length = constantArgument(expression.args[1]);
      if (expression.fn === 'sma') output = calculateSma(source, length);
      else if (expression.fn === 'ema') output = calculateEma(source, length);
      else if (expression.fn === 'rsi') output = calculateRsi(source, length);
      else if (expression.fn === 'rma') output = calculateRma(source, length);
      else if (expression.fn === 'highest') output = calculateExtreme(source, length, true);
      else if (expression.fn === 'lowest') output = calculateExtreme(source, length, false);
      else output = calculatePercentile(source, length, constantArgument(expression.args[2]));
      break;
    }
    default: {
      // `call` was this switch's `default` until now, which meant a new Expression kind fell
      // into the call handler and crashed on `expression.fn` instead of failing the build.
      // The parser builds this AST in the same module, so an unknown kind is a programming
      // error, not untrusted input -- throwing is correct here (code.md 2.4).
      const unhandled: never = expression;
      throw new ProScriptError(`Unsupported expression kind: ${JSON.stringify(unhandled)}`);
    }
  }

  context.cache.set(expression, output);
  return output;
};

const validateCandles = (candles: readonly StrategyCandle[]): void => {
  if (candles.length < 2) throw new ProScriptError('At least two historical bars are required.');
  if (candles.length > MAX_BARS) {
    throw new ProScriptError(`A run is limited to ${MAX_BARS.toLocaleString()} bars.`);
  }

  candles.forEach((candle, index) => {
    const values = [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume];
    if (values.some((value) => !Number.isFinite(value))) {
      throw new ProScriptError(`Bar ${index + 1} contains a non-numeric OHLCV value.`);
    }
    if (candle.open <= 0 || candle.high <= 0 || candle.low <= 0 || candle.close <= 0) {
      throw new ProScriptError(`Bar ${index + 1} contains a non-positive price.`);
    }
    if (
      candle.high < Math.max(candle.open, candle.close, candle.low) ||
      candle.low > Math.min(candle.open, candle.close, candle.high)
    ) {
      throw new ProScriptError(`Bar ${index + 1} has an invalid high/low range.`);
    }
    if (candle.volume < 0) throw new ProScriptError(`Bar ${index + 1} has negative volume.`);
    if (index > 0 && candle.time <= candles[index - 1].time) {
      throw new ProScriptError(
        `Bar ${index + 1} timestamps must be unique and strictly ascending.`,
      );
    }
  });
};

const buildSeriesContext = (
  program: { series: readonly SeriesDefinition[] },
  candles: readonly StrategyCandle[],
): ExpressionContext => {
  const series: Record<string, number[]> = {
    open: candles.map((candle) => candle.open),
    high: candles.map((candle) => candle.high),
    low: candles.map((candle) => candle.low),
    close: candles.map((candle) => candle.close),
    volume: candles.map((candle) => candle.volume),
    bar_index: candles.map((_, index) => index),
  };
  const context: ExpressionContext = { series, candles, cache: new Map(), trueRange: null };

  // Definitions are compiled in source order and may only reference names
  // declared above them, so a single forward pass resolves every dependency.
  for (const definition of program.series) {
    series[definition.name] = materialize(definition.expression, context);
  }

  return context;
};

const buildSeries = (
  program: { series: readonly SeriesDefinition[] },
  candles: readonly StrategyCandle[],
): Record<string, number[]> => buildSeriesContext(program, candles).series;

const signalRule = (signal: ProScriptSignal): Pick<StrategyRule, 'action' | 'side'> => ({
  action: signal.startsWith('enter') ? 'enter' : 'exit',
  side: signal.endsWith('Long') ? 'long' : 'short',
});

/**
 * Evaluate one strategy signal on the latest supplied bar without simulating
 * positions or fills. Screeners need the rule's truth value itself: inferring
 * it from a backtest trade would incorrectly hide valid entries while a
 * simulated position is already open.
 */
export const evaluateCompiledProScriptSignal = (
  program: CompiledProScript,
  inputCandles: readonly StrategyCandle[],
  signal: ProScriptSignal,
): ProScriptSignalEvaluation => {
  validateCandles(inputCandles);
  const candles = inputCandles.map((candle) => ({ ...candle }));
  const context = buildSeriesContext(program, candles);
  const latestIndex = candles.length - 1;
  const selected = signalRule(signal);
  const matchingRuleLines = program.rules.flatMap((rule): number[] => {
    if (rule.action !== selected.action || rule.side !== selected.side) return [];
    return truthy(materialize(rule.condition, context)[latestIndex]) ? [rule.line] : [];
  });
  const names = [
    'open',
    'high',
    'low',
    'close',
    'volume',
    ...program.series.map((definition) => definition.name),
  ];
  const values = Object.fromEntries(
    names.map((name) => {
      const value = context.series[name]?.[latestIndex] ?? Number.NaN;
      return [name, Number.isFinite(value) ? value : null];
    }),
  );

  return {
    time: candles[latestIndex].time,
    matched: matchingRuleLines.length > 0,
    matchingRuleLines,
    values,
  };
};

export const runProScriptIndicator = (
  source: string,
  inputCandles: readonly StrategyCandle[],
): ProScriptIndicatorRunResult => {
  const program = compileProScriptIndicator(source);
  validateCandles(inputCandles);
  const candles = inputCandles.map((candle) => ({ ...candle }));
  const series = buildSeries(program, candles);

  return {
    program,
    candles,
    plots: program.plots.map((plot) => ({
      label: plot.series,
      values: series[plot.series].map((value) => (Number.isFinite(value) ? value : null)),
    })),
    // A shape series is a condition, so it is reduced here to the bars that
    // matched rather than handed over as values. Same truthiness rule the order
    // rules use: finite and non-zero is a hit, everything else is not.
    shapes: program.shapes.map((shape) => {
      const values = series[shape.series];
      const indexes: number[] = [];
      for (let index = 0; index < values.length; index += 1) {
        const value = values[index];
        if (Number.isFinite(value) && value !== 0) indexes.push(index);
      }
      return { label: shape.series, shape: shape.shape, position: shape.position, indexes };
    }),
  };
};

interface OpenPosition {
  side: StrategySide;
  entryIndex: number;
  entryTime: number;
  entryPrice: number;
  quantity: number;
  entryCommission: number;
  entryRuleLine: number;
  /** Monetary loss at the tightest protective level available at entry. */
  initialRiskAmount: number | null;
  /** Protective distances frozen at entry; null when the script declares none. */
  stopDistance: number | null;
  trailDistance: number | null;
  /** Best close seen since entry — the anchor the trailing stop hangs from. */
  extremeClose: number;
}

interface PendingAction {
  kind: 'enter' | 'exit' | 'reverse';
  side: StrategySide;
  ruleLine: number;
}

const oppositeSide = (side: StrategySide): StrategySide => (side === 'long' ? 'short' : 'long');

const applySlippage = (
  price: number,
  side: StrategySide,
  isEntry: boolean,
  slippagePercent: number,
): number => {
  const adverseUp = (side === 'long' && isEntry) || (side === 'short' && !isEntry);
  const factor = 1 + (adverseUp ? 1 : -1) * (slippagePercent / 100);
  return price * factor;
};

export const runCompiledProScript = (
  program: CompiledProScript,
  inputCandles: readonly StrategyCandle[],
): StrategyRunResult => {
  validateCandles(inputCandles);
  const candles = inputCandles.map((candle) => ({ ...candle }));
  const context = buildSeriesContext(program, candles);
  const numericSeries = context.series;
  const ruleValues = program.rules.map((rule) => materialize(rule.condition, context));
  const commissionRate = program.commissionPercent / 100;
  const trades: StrategyTrade[] = [];
  const equityCurve: StrategyEquityPoint[] = [];
  let balance = program.initialCapital;
  let position: OpenPosition | null = null;
  let pending: PendingAction | null = null;
  let peakEquity = program.initialCapital;
  let exposureBars = 0;
  let totalCommission = 0;

  /**
   * Distance for a protective exit, frozen at entry.
   *
   * The unit series is read at `entryIndex - 1` — the signal bar — because the
   * order fills at this bar's open, so the fill bar's own value is not knowable
   * yet. This is Pine's `atr_entry := atr_14[1]`, and reading the fill bar
   * instead would be lookahead.
   */
  const freezeRiskDistance = (
    definition: RiskExitDefinition | null,
    candleIndex: number,
    entryPrice: number,
  ): number | null => {
    if (!definition) return null;
    if (definition.unit.kind === 'percent') {
      return (entryPrice * definition.multiple) / 100;
    }
    const unitIndex = Math.max(0, candleIndex - 1);
    const unit = numericSeries[definition.unit.name]?.[unitIndex] ?? Number.NaN;
    if (!Number.isFinite(unit) || unit <= 0) return null;
    return unit * definition.multiple;
  };

  /** Tightest protective level for a frozen stop/trail snapshot. */
  const protectiveStopLevel = (
    side: StrategySide,
    entryPrice: number,
    extremeClose: number,
    stopDistance: number | null,
    trailDistance: number | null,
  ): number | null => {
    const levels: number[] = [];
    if (stopDistance !== null) {
      levels.push(side === 'long' ? entryPrice - stopDistance : entryPrice + stopDistance);
    }
    if (trailDistance !== null) {
      levels.push(side === 'long' ? extremeClose - trailDistance : extremeClose + trailDistance);
    }
    if (levels.length === 0) return null;
    return side === 'long' ? Math.max(...levels) : Math.min(...levels);
  };

  const openPosition = (
    side: StrategySide,
    candleIndex: number,
    rawPrice: number,
    ruleLine: number,
  ): void => {
    if (position || balance <= 0) return;
    const entryPrice = applySlippage(rawPrice, side, true, program.slippagePercent);
    const notional = balance * (program.positionSizePercent / 100);
    if (entryPrice <= 0 || notional <= 0) return;
    const quantity = notional / entryPrice;
    const entryCommission = notional * commissionRate;
    const stopDistance = freezeRiskDistance(program.stopLoss, candleIndex, entryPrice);
    const trailDistance = freezeRiskDistance(program.trailingStop, candleIndex, entryPrice);
    const extremeClose = candleIndex > 0 ? candles[candleIndex - 1].close : entryPrice;
    const initialStopLevel = protectiveStopLevel(
      side,
      entryPrice,
      extremeClose,
      stopDistance,
      trailDistance,
    );
    const riskPerUnit =
      initialStopLevel === null
        ? null
        : side === 'long'
          ? entryPrice - initialStopLevel
          : initialStopLevel - entryPrice;
    const initialRiskAmount =
      riskPerUnit !== null && Number.isFinite(riskPerUnit) && riskPerUnit > 0
        ? riskPerUnit * quantity
        : null;
    balance -= entryCommission;
    totalCommission += entryCommission;
    position = {
      side,
      entryIndex: candleIndex,
      entryTime: candles[candleIndex].time,
      entryPrice,
      quantity,
      entryCommission,
      entryRuleLine: ruleLine,
      initialRiskAmount,
      stopDistance,
      trailDistance,
      // Pine seeds the trail with `close[1]`: the signal bar's close is the last
      // one known when the order is placed.
      extremeClose,
    };
  };

  /** Worst price the position may be held to, or null when nothing is armed. */
  const stopLevelFor = (open: OpenPosition): number | null =>
    protectiveStopLevel(
      open.side,
      open.entryPrice,
      open.extremeClose,
      open.stopDistance,
      open.trailDistance,
    );

  const closePosition = (
    candleIndex: number,
    rawPrice: number,
    exitReason: StrategyTrade['exitReason'],
    exitRuleLine: number | null,
  ): void => {
    if (!position) return;
    const closed = position;
    const exitPrice = applySlippage(rawPrice, closed.side, false, program.slippagePercent);
    const direction = closed.side === 'long' ? 1 : -1;
    const grossPnl = (exitPrice - closed.entryPrice) * closed.quantity * direction;
    const exitCommission = exitPrice * closed.quantity * commissionRate;
    const totalTradeCommission = closed.entryCommission + exitCommission;
    const netPnl = grossPnl - totalTradeCommission;
    const returnPercent = (netPnl / (closed.entryPrice * closed.quantity)) * 100;
    const rMultiple =
      closed.initialRiskAmount !== null && closed.initialRiskAmount > 0
        ? netPnl / closed.initialRiskAmount
        : null;
    balance += grossPnl - exitCommission;
    totalCommission += exitCommission;
    trades.push({
      side: closed.side,
      entryTime: closed.entryTime,
      exitTime: candles[candleIndex].time,
      entryIndex: closed.entryIndex,
      exitIndex: candleIndex,
      entryPrice: closed.entryPrice,
      exitPrice,
      quantity: closed.quantity,
      entryCommission: closed.entryCommission,
      exitCommission,
      totalCommission: totalTradeCommission,
      grossPnl,
      netPnl,
      returnPercent,
      holdingBars: Math.max(0, candleIndex - closed.entryIndex),
      holdingMilliseconds: Math.max(0, candles[candleIndex].time - closed.entryTime),
      initialRiskAmount: closed.initialRiskAmount,
      rMultiple: rMultiple !== null && Number.isFinite(rMultiple) ? rMultiple : null,
      exitReason,
      entryRuleLine: closed.entryRuleLine,
      exitRuleLine,
    });
    position = null;
  };

  const ruleFires = (ruleIndex: number, candleIndex: number): boolean =>
    truthy(ruleValues[ruleIndex][candleIndex]);

  const matchingRule = (
    action: StrategyRule['action'],
    side: StrategySide,
    candleIndex: number,
  ): StrategyRule | undefined =>
    program.rules.find(
      (rule, ruleIndex) =>
        rule.action === action && rule.side === side && ruleFires(ruleIndex, candleIndex),
    );

  const recordEquity = (candleIndex: number): void => {
    const candle = candles[candleIndex];
    const unrealized = position
      ? (candle.close - position.entryPrice) *
        position.quantity *
        (position.side === 'long' ? 1 : -1)
      : 0;
    const equity = balance + unrealized;
    peakEquity = Math.max(peakEquity, equity);
    const drawdown = Math.max(0, peakEquity - equity);
    equityCurve[candleIndex] = {
      index: candleIndex,
      time: candle.time,
      equity,
      drawdown,
      drawdownPercent: peakEquity > 0 ? (drawdown / peakEquity) * 100 : 0,
      inMarket: position !== null,
    };
  };

  for (let candleIndex = 0; candleIndex < candles.length; candleIndex += 1) {
    const candle = candles[candleIndex];

    if (pending) {
      if (pending.kind === 'exit') {
        closePosition(candleIndex, candle.open, 'rule', pending.ruleLine);
      } else if (pending.kind === 'reverse') {
        closePosition(candleIndex, candle.open, 'reversal', pending.ruleLine);
        openPosition(pending.side, candleIndex, candle.open, pending.ruleLine);
      } else {
        openPosition(pending.side, candleIndex, candle.open, pending.ruleLine);
      }
      pending = null;
    }

    // Protective exits are resting orders, so they trigger inside the bar rather
    // than waiting for the next open. A bar that gaps through the level fills at
    // the open, never at the unreachable stop price.
    const armed = position as OpenPosition | null;
    if (armed) {
      const stopLevel = stopLevelFor(armed);
      if (stopLevel !== null) {
        const breached = armed.side === 'long' ? candle.low <= stopLevel : candle.high >= stopLevel;
        if (breached) {
          const fill =
            armed.side === 'long'
              ? Math.min(candle.open, stopLevel)
              : Math.max(candle.open, stopLevel);
          closePosition(candleIndex, fill, 'stop', null);
        } else {
          armed.extremeClose =
            armed.side === 'long'
              ? Math.max(armed.extremeClose, candle.close)
              : Math.min(armed.extremeClose, candle.close);
        }
      } else {
        armed.extremeClose =
          armed.side === 'long'
            ? Math.max(armed.extremeClose, candle.close)
            : Math.min(armed.extremeClose, candle.close);
      }
    }

    if (position) exposureBars += 1;
    recordEquity(candleIndex);

    if (candleIndex === candles.length - 1) continue;
    const currentPosition = position as OpenPosition | null;
    if (!currentPosition) {
      const entryRuleIndex = program.rules.findIndex(
        (rule, ruleIndex) => rule.action === 'enter' && ruleFires(ruleIndex, candleIndex),
      );
      if (entryRuleIndex !== -1) {
        const entryRule = program.rules[entryRuleIndex];
        pending = { kind: 'enter', side: entryRule.side, ruleLine: entryRule.line };
      }
      continue;
    }

    const oppositeEntry = matchingRule('enter', oppositeSide(currentPosition.side), candleIndex);
    const exitRule = matchingRule('exit', currentPosition.side, candleIndex);
    if (oppositeEntry) {
      pending = { kind: 'reverse', side: oppositeEntry.side, ruleLine: oppositeEntry.line };
    } else if (exitRule) {
      pending = { kind: 'exit', side: currentPosition.side, ruleLine: exitRule.line };
    }
  }

  if (position) {
    const lastIndex = candles.length - 1;
    closePosition(lastIndex, candles[lastIndex].close, 'end-of-data', null);
    recordEquity(lastIndex);
  }

  const winningTrades = trades.filter((trade) => trade.netPnl > 0).length;
  const losingTrades = trades.filter((trade) => trade.netPnl < 0).length;
  const grossProfit = trades.reduce((sum, trade) => sum + Math.max(0, trade.netPnl), 0);
  const grossLoss = trades.reduce((sum, trade) => sum + Math.max(0, -trade.netPnl), 0);
  const sideStatistics = (side: StrategySide): StrategySideStatistics => {
    const sideTrades = trades.filter((trade) => trade.side === side);
    return {
      totalTrades: sideTrades.length,
      winningTrades: sideTrades.filter((trade) => trade.netPnl > 0).length,
      losingTrades: sideTrades.filter((trade) => trade.netPnl < 0).length,
      netProfit: sideTrades.reduce((sum, trade) => sum + trade.netPnl, 0),
      grossProfit: sideTrades.reduce((sum, trade) => sum + Math.max(0, trade.netPnl), 0),
      grossLoss: sideTrades.reduce((sum, trade) => sum + Math.max(0, -trade.netPnl), 0),
      returnPercentSum: sideTrades.reduce((sum, trade) => sum + trade.returnPercent, 0),
    };
  };
  let currentWinStreak = 0;
  let currentLossStreak = 0;
  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;
  for (const trade of trades) {
    if (trade.netPnl > 0) {
      currentWinStreak += 1;
      currentLossStreak = 0;
      maxConsecutiveWins = Math.max(maxConsecutiveWins, currentWinStreak);
    } else if (trade.netPnl < 0) {
      currentLossStreak += 1;
      currentWinStreak = 0;
      maxConsecutiveLosses = Math.max(maxConsecutiveLosses, currentLossStreak);
    } else {
      currentWinStreak = 0;
      currentLossStreak = 0;
    }
  }
  const largestWinnerTrade = trades.reduce<StrategyTrade | null>(
    (largest, trade) =>
      trade.netPnl > 0 && (!largest || trade.netPnl > largest.netPnl) ? trade : largest,
    null,
  );
  const largestLoserTrade = trades.reduce<StrategyTrade | null>(
    (largest, trade) =>
      trade.netPnl < 0 && (!largest || trade.netPnl < largest.netPnl) ? trade : largest,
    null,
  );
  const riskQualifiedTrades = trades.filter(
    (trade) => trade.rMultiple !== null && Number.isFinite(trade.rMultiple),
  );
  const tradeStatistics: StrategyTradeStatistics = {
    returnPercentSum: trades.reduce((sum, trade) => sum + trade.returnPercent, 0),
    winningReturnPercentSum: trades.reduce(
      (sum, trade) => sum + (trade.netPnl > 0 ? trade.returnPercent : 0),
      0,
    ),
    losingReturnPercentSum: trades.reduce(
      (sum, trade) => sum + (trade.netPnl < 0 ? trade.returnPercent : 0),
      0,
    ),
    largestWinner: largestWinnerTrade
      ? {
          netProfit: largestWinnerTrade.netPnl,
          returnPercent: largestWinnerTrade.returnPercent,
        }
      : null,
    largestLoser: largestLoserTrade
      ? {
          netProfit: largestLoserTrade.netPnl,
          returnPercent: largestLoserTrade.returnPercent,
        }
      : null,
    returnQuantileSketch: createStrategyReturnQuantileSketch(
      trades.map((trade) => trade.returnPercent),
    ),
    rMultipleSum: riskQualifiedTrades.reduce((sum, trade) => sum + (trade.rMultiple ?? 0), 0),
    rMultipleTrades: riskQualifiedTrades.length,
    maxConsecutiveWins,
    maxConsecutiveLosses,
    holdingBarsSum: trades.reduce((sum, trade) => sum + trade.holdingBars, 0),
    holdingMillisecondsSum: trades.reduce((sum, trade) => sum + trade.holdingMilliseconds, 0),
    long: sideStatistics('long'),
    short: sideStatistics('short'),
  };
  const finalEquity = balance;
  const netProfit = finalEquity - program.initialCapital;
  const firstClose = candles[0].close;
  const lastClose = candles[candles.length - 1].close;
  const buyAndHoldReturnPercent = (lastClose / firstClose - 1) * 100;
  const buyAndHoldReturn = program.initialCapital * (buyAndHoldReturnPercent / 100);
  const maxDrawdown = Math.max(...equityCurve.map((point) => point.drawdown));
  const maxDrawdownPercent = Math.max(...equityCurve.map((point) => point.drawdownPercent));
  const metrics: StrategyMetrics = {
    metricsSchemaVersion: STRATEGY_METRICS_SCHEMA_VERSION,
    initialCapital: program.initialCapital,
    finalEquity,
    netProfit,
    netProfitPercent: (netProfit / program.initialCapital) * 100,
    maxDrawdown,
    maxDrawdownPercent,
    totalCommission,
    totalTrades: trades.length,
    winningTrades,
    losingTrades,
    winRatePercent: trades.length > 0 ? (winningTrades / trades.length) * 100 : 0,
    grossProfit,
    grossLoss,
    profitFactor:
      grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Number.POSITIVE_INFINITY : null,
    buyAndHoldReturn,
    buyAndHoldReturnPercent,
    exposurePercent: (exposureBars / candles.length) * 100,
    tradeStatistics,
  };

  const series = Object.fromEntries(
    Object.entries(numericSeries).map(([name, values]) => [
      name,
      values.map((value) => (Number.isFinite(value) ? value : null)),
    ]),
  );

  return { program, candles, series, trades, equityCurve, metrics };
};

export const runProScript = (
  source: string,
  inputCandles: readonly StrategyCandle[],
): StrategyRunResult => runCompiledProScript(compileProScript(source), inputCandles);

export const runCompiledProScriptCompact = (
  program: CompiledProScript,
  inputCandles: readonly StrategyCandle[],
): StrategyCompactRunResult => ({
  metrics: runCompiledProScript(program, inputCandles).metrics,
});

export const runProScriptCompact = (
  source: string,
  inputCandles: readonly StrategyCandle[],
): StrategyCompactRunResult => runCompiledProScriptCompact(compileProScript(source), inputCandles);
