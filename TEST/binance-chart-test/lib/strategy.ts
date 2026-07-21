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
  exitReason: 'rule' | 'reversal' | 'end-of-data';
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

export interface StrategyMetrics {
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

type SeriesFunction = 'sma' | 'ema' | 'rsi';
type ComparisonOperator = '>' | '>=' | '<' | '<=' | '==' | '!=';

interface SeriesDefinition {
  name: string;
  fn: SeriesFunction;
  source: string;
  length: number;
  line: number;
}

type ValueExpression = { kind: 'number'; value: number } | { kind: 'series'; name: string };

type ConditionExpression =
  | {
      kind: 'comparison';
      left: ValueExpression;
      operator: ComparisonOperator;
      right: ValueExpression;
    }
  | { kind: 'cross'; direction: 'over' | 'under'; left: string; right: string }
  | { kind: 'and'; left: ConditionExpression; right: ConditionExpression }
  | { kind: 'or'; left: ConditionExpression; right: ConditionExpression };

interface StrategyRule {
  action: 'enter' | 'exit';
  side: StrategySide;
  condition: ConditionExpression;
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
}

export type ProScriptIndicatorPane = 'price' | 'oscillator';

interface ProScriptIndicatorPlot {
  series: string;
  line: number;
}

export interface CompiledProScriptIndicator {
  version: 1;
  source: string;
  title: string;
  pane: ProScriptIndicatorPane;
  series: SeriesDefinition[];
  plots: ProScriptIndicatorPlot[];
}

export interface ProScriptIndicatorRunResult {
  program: CompiledProScriptIndicator;
  candles: StrategyCandle[];
  plots: Array<{
    label: string;
    values: Array<number | null>;
  }>;
}

const BASE_SERIES = new Set(['open', 'high', 'low', 'close', 'volume']);
const RESERVED_NAMES = new Set([
  ...BASE_SERIES,
  'strategy',
  'initial_capital',
  'commission',
  'slippage',
  'position_size',
  'enter',
  'exit',
  'long',
  'short',
  'when',
  'and',
  'or',
  'crossover',
  'crossunder',
  'sma',
  'ema',
  'rsi',
]);
const INDICATOR_RESERVED_NAMES = new Set([
  ...RESERVED_NAMES,
  'indicator',
  'overlay',
  'plot',
  'true',
  'false',
]);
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

const toEpochMilliseconds = (time: number) =>
  Math.abs(time) < 10_000_000_000 ? time * 1000 : time;

const getCandleCloseTime = (time: number, timeframe: string) => {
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
  kind: 'identifier' | 'number' | 'operator' | 'punctuation';
  value: string;
}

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
    if (punctuation === '(' || punctuation === ')' || punctuation === ',') {
      tokens.push({ kind: 'punctuation', value: punctuation });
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

class ConditionParser {
  private index = 0;
  private readonly tokens: Token[];
  private readonly knownSeries: Set<string>;
  private readonly line: number;

  constructor(tokens: Token[], knownSeries: Set<string>, line: number) {
    this.tokens = tokens;
    this.knownSeries = knownSeries;
    this.line = line;
  }

  parse(): ConditionExpression {
    if (this.tokens.length === 0) {
      throw new ProScriptError('A rule needs a condition after "when".', this.line);
    }
    const expression = this.parseOr();
    if (this.peek()) {
      throw new ProScriptError(`Unexpected token "${this.peek()!.value}" in condition.`, this.line);
    }
    return expression;
  }

  private parseOr(): ConditionExpression {
    let left = this.parseAnd();
    while (this.matchIdentifier('or')) {
      left = { kind: 'or', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): ConditionExpression {
    let left = this.parsePrimary();
    while (this.matchIdentifier('and')) {
      left = { kind: 'and', left, right: this.parsePrimary() };
    }
    return left;
  }

  private parsePrimary(): ConditionExpression {
    if (this.matchPunctuation('(')) {
      const expression = this.parseOr();
      this.expectPunctuation(')');
      return expression;
    }

    const next = this.peek();
    if (
      next?.kind === 'identifier' &&
      (next.value === 'crossover' || next.value === 'crossunder')
    ) {
      this.index += 1;
      this.expectPunctuation('(');
      const left = this.parseSeriesName();
      this.expectPunctuation(',');
      const right = this.parseSeriesName();
      this.expectPunctuation(')');
      return {
        kind: 'cross',
        direction: next.value === 'crossover' ? 'over' : 'under',
        left,
        right,
      };
    }

    const left = this.parseValue();
    const operator = this.peek();
    if (operator?.kind !== 'operator') {
      throw new ProScriptError('Expected a comparison such as close > average.', this.line);
    }
    this.index += 1;
    return {
      kind: 'comparison',
      left,
      operator: operator.value as ComparisonOperator,
      right: this.parseValue(),
    };
  }

  private parseValue(): ValueExpression {
    const token = this.peek();
    if (!token) throw new ProScriptError('Condition ended before a value was provided.', this.line);
    this.index += 1;

    if (token.kind === 'number') {
      return { kind: 'number', value: Number(token.value) };
    }
    if (token.kind !== 'identifier') {
      throw new ProScriptError(`Expected a series or number, found "${token.value}".`, this.line);
    }
    this.assertKnownSeries(token.value);
    return { kind: 'series', name: token.value };
  }

  private parseSeriesName(): string {
    const token = this.peek();
    if (token?.kind !== 'identifier') {
      throw new ProScriptError('Cross functions accept two series names.', this.line);
    }
    this.index += 1;
    this.assertKnownSeries(token.value);
    return token.value;
  }

  private assertKnownSeries(name: string) {
    if (!this.knownSeries.has(name)) {
      throw new ProScriptError(`Unknown series "${name}". Define it above this rule.`, this.line);
    }
  }

  private peek() {
    return this.tokens[this.index];
  }

  private matchIdentifier(value: string) {
    const token = this.peek();
    if (token?.kind !== 'identifier' || token.value !== value) return false;
    this.index += 1;
    return true;
  }

  private matchPunctuation(value: string) {
    const token = this.peek();
    if (token?.kind !== 'punctuation' || token.value !== value) return false;
    this.index += 1;
    return true;
  }

  private expectPunctuation(value: string) {
    if (!this.matchPunctuation(value)) {
      throw new ProScriptError(`Expected "${value}" in condition.`, this.line);
    }
  }
}

const stripComment = (source: string) => {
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
) => {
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

const readProScriptLines = (source: string) => {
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
}) => {
  const match = line.match(
    /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(sma|ema|rsi)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*(\d+)\s*\)$/i,
  );
  if (!match) return false;

  if (series.length >= MAX_SERIES) {
    const article = programKind === 'indicator' ? 'An' : 'A';
    throw new ProScriptError(
      `${article} ${programKind} can define at most ${MAX_SERIES} series.`,
      lineNumber,
    );
  }

  const seriesName = match[1].toLowerCase();
  const sourceName = match[3].toLowerCase();
  const length = Number(match[4]);
  if (reservedNames.has(seriesName) || knownSeries.has(seriesName)) {
    throw new ProScriptError(
      `Series name "${seriesName}" is reserved or already defined.`,
      lineNumber,
    );
  }
  if (!knownSeries.has(sourceName)) {
    throw new ProScriptError(`Unknown source series "${sourceName}".`, lineNumber);
  }
  if (!Number.isInteger(length) || length < 1 || length > MAX_LOOKBACK) {
    throw new ProScriptError(
      `Indicator length must be between 1 and ${MAX_LOOKBACK}.`,
      lineNumber,
    );
  }

  series.push({
    name: seriesName,
    fn: match[2].toLowerCase() as SeriesFunction,
    source: sourceName,
    length,
    line: lineNumber,
  });
  knownSeries.add(seriesName);
  return true;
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
      const condition = new ConditionParser(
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
  };
};

export const compileProScriptIndicator = (source: string): CompiledProScriptIndicator => {
  const lines = readProScriptLines(source);
  const series: SeriesDefinition[] = [];
  const plots: ProScriptIndicatorPlot[] = [];
  const knownSeries = new Set(BASE_SERIES);
  const plottedSeries = new Set<string>();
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

    throw new ProScriptError(
      'Unknown indicator statement. Use indicator, overlay, a series definition, or plot.',
      lineNumber,
    );
  });

  if (!declarationSeen) throw new ProScriptError('Add an indicator "Name" declaration.');
  if (plots.length === 0) throw new ProScriptError('Add at least one plot statement.');

  return {
    version: 1,
    source,
    title: name,
    pane: overlay ? 'price' : 'oscillator',
    series,
    plots,
  };
};

const calculateSma = (source: readonly number[], length: number) => {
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

const calculateEma = (source: readonly number[], length: number) => {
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

const calculateRsi = (source: readonly number[], length: number) => {
  const output = new Array<number>(source.length).fill(Number.NaN);
  let gainSum = 0;
  let lossSum = 0;
  let seedCount = 0;
  let averageGain = Number.NaN;
  let averageLoss = Number.NaN;

  const toRsi = (gain: number, loss: number) => {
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

const validateCandles = (candles: readonly StrategyCandle[]) => {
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

const buildSeries = (
  program: { series: readonly SeriesDefinition[] },
  candles: readonly StrategyCandle[],
) => {
  const series: Record<string, number[]> = {
    open: candles.map((candle) => candle.open),
    high: candles.map((candle) => candle.high),
    low: candles.map((candle) => candle.low),
    close: candles.map((candle) => candle.close),
    volume: candles.map((candle) => candle.volume),
  };

  for (const definition of program.series) {
    const source = series[definition.source];
    if (!source)
      throw new ProScriptError(`Unknown source series "${definition.source}".`, definition.line);
    if (definition.fn === 'sma') series[definition.name] = calculateSma(source, definition.length);
    if (definition.fn === 'ema') series[definition.name] = calculateEma(source, definition.length);
    if (definition.fn === 'rsi') series[definition.name] = calculateRsi(source, definition.length);
  }

  return series;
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
  };
};

const valueAt = (expression: ValueExpression, index: number, series: Record<string, number[]>) =>
  expression.kind === 'number'
    ? expression.value
    : (series[expression.name]?.[index] ?? Number.NaN);

const evaluateCondition = (
  condition: ConditionExpression,
  index: number,
  series: Record<string, number[]>,
): boolean => {
  if (condition.kind === 'and') {
    return (
      evaluateCondition(condition.left, index, series) &&
      evaluateCondition(condition.right, index, series)
    );
  }
  if (condition.kind === 'or') {
    return (
      evaluateCondition(condition.left, index, series) ||
      evaluateCondition(condition.right, index, series)
    );
  }
  if (condition.kind === 'cross') {
    if (index === 0) return false;
    const left = series[condition.left];
    const right = series[condition.right];
    const currentLeft = left?.[index] ?? Number.NaN;
    const previousLeft = left?.[index - 1] ?? Number.NaN;
    const currentRight = right?.[index] ?? Number.NaN;
    const previousRight = right?.[index - 1] ?? Number.NaN;
    if (![currentLeft, previousLeft, currentRight, previousRight].every(Number.isFinite))
      return false;
    return condition.direction === 'over'
      ? currentLeft > currentRight && previousLeft <= previousRight
      : currentLeft < currentRight && previousLeft >= previousRight;
  }

  const left = valueAt(condition.left, index, series);
  const right = valueAt(condition.right, index, series);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  if (condition.operator === '>') return left > right;
  if (condition.operator === '>=') return left >= right;
  if (condition.operator === '<') return left < right;
  if (condition.operator === '<=') return left <= right;
  if (condition.operator === '==') return left === right;
  return left !== right;
};

interface OpenPosition {
  side: StrategySide;
  entryIndex: number;
  entryTime: number;
  entryPrice: number;
  quantity: number;
  entryCommission: number;
  entryRuleLine: number;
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
) => {
  const adverseUp = (side === 'long' && isEntry) || (side === 'short' && !isEntry);
  const factor = 1 + (adverseUp ? 1 : -1) * (slippagePercent / 100);
  return price * factor;
};

export const runProScript = (
  source: string,
  inputCandles: readonly StrategyCandle[],
): StrategyRunResult => {
  const program = compileProScript(source);
  validateCandles(inputCandles);
  const candles = inputCandles.map((candle) => ({ ...candle }));
  const numericSeries = buildSeries(program, candles);
  const commissionRate = program.commissionPercent / 100;
  const trades: StrategyTrade[] = [];
  const equityCurve: StrategyEquityPoint[] = [];
  let balance = program.initialCapital;
  let position: OpenPosition | null = null;
  let pending: PendingAction | null = null;
  let peakEquity = program.initialCapital;
  let exposureBars = 0;
  let totalCommission = 0;

  const openPosition = (
    side: StrategySide,
    candleIndex: number,
    rawPrice: number,
    ruleLine: number,
  ) => {
    if (position || balance <= 0) return;
    const entryPrice = applySlippage(rawPrice, side, true, program.slippagePercent);
    const notional = balance * (program.positionSizePercent / 100);
    if (entryPrice <= 0 || notional <= 0) return;
    const quantity = notional / entryPrice;
    const entryCommission = notional * commissionRate;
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
    };
  };

  const closePosition = (
    candleIndex: number,
    rawPrice: number,
    exitReason: StrategyTrade['exitReason'],
    exitRuleLine: number | null,
  ) => {
    if (!position) return;
    const closed = position;
    const exitPrice = applySlippage(rawPrice, closed.side, false, program.slippagePercent);
    const direction = closed.side === 'long' ? 1 : -1;
    const grossPnl = (exitPrice - closed.entryPrice) * closed.quantity * direction;
    const exitCommission = exitPrice * closed.quantity * commissionRate;
    const totalTradeCommission = closed.entryCommission + exitCommission;
    const netPnl = grossPnl - totalTradeCommission;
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
      returnPercent: (netPnl / (closed.entryPrice * closed.quantity)) * 100,
      exitReason,
      entryRuleLine: closed.entryRuleLine,
      exitRuleLine,
    });
    position = null;
  };

  const matchingRule = (action: StrategyRule['action'], side: StrategySide, candleIndex: number) =>
    program.rules.find(
      (rule) =>
        rule.action === action &&
        rule.side === side &&
        evaluateCondition(rule.condition, candleIndex, numericSeries),
    );

  const recordEquity = (candleIndex: number) => {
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

    if (position) exposureBars += 1;
    recordEquity(candleIndex);

    if (candleIndex === candles.length - 1) continue;
    const currentPosition = position as OpenPosition | null;
    if (!currentPosition) {
      const entryRule = program.rules.find(
        (rule) =>
          rule.action === 'enter' && evaluateCondition(rule.condition, candleIndex, numericSeries),
      );
      if (entryRule) {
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
  const finalEquity = balance;
  const netProfit = finalEquity - program.initialCapital;
  const firstClose = candles[0].close;
  const lastClose = candles.at(-1)!.close;
  const buyAndHoldReturnPercent = (lastClose / firstClose - 1) * 100;
  const buyAndHoldReturn = program.initialCapital * (buyAndHoldReturnPercent / 100);
  const maxDrawdown = Math.max(...equityCurve.map((point) => point.drawdown));
  const maxDrawdownPercent = Math.max(...equityCurve.map((point) => point.drawdownPercent));
  const metrics: StrategyMetrics = {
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
  };

  const series = Object.fromEntries(
    Object.entries(numericSeries).map(([name, values]) => [
      name,
      values.map((value) => (Number.isFinite(value) ? value : null)),
    ]),
  );

  return { program, candles, series, trades, equityCurve, metrics };
};
