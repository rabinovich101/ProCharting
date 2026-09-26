/**
 * TradingView's market breadth symbols: the share of an index's constituents trading above
 * their own simple moving average (INDEX:S5FI is the S&P 500 over 50 days). The two-letter
 * prefix names the index and the suffix names the average, both as TradingView spells them.
 *
 * Shared by the chart (symbol search, venue routing) and `/api/breadth`, so it stays free of
 * server-only imports. The series itself is computed by the market-data service from stored
 * daily candles; see `services/market-data/src/breadth.ts`.
 */

/**
 * Constituent universes, keyed like the TradingView screen that lists them. The market-data
 * lake stores breadth under the same ids (`BREADTH_UNIVERSES` in its `breadth.ts`).
 */
export type MarketBreadthUniverseId =
  | 'sp500'
  | 'sp400'
  | 'sp600'
  | 'nasdaq100'
  | 'sp100'
  | 'djia'
  | 'djta'
  | 'djua'
  | 'djca'
  | 'russell1000'
  | 'russell2000'
  | 'russell3000'
  | 'us-stocks';

export interface MarketBreadthSymbol {
  /** TradingView ticker, e.g. `S5FI`. */
  ticker: string;
  universeId: MarketBreadthUniverseId;
  /** Moving-average length in sessions. */
  period: number;
  /** TradingView's description, e.g. `S&P 500 Stocks Above 50-Day Average`. */
  name: string;
  /** The index's full name, which TradingView's abbreviated label ("Dow Indu") omits. */
  indexName: string;
}

// `label` is TradingView's own wording before "Stocks Above", abbreviations included. MM names
// no index ("Percent of Stocks Above 50-Day Average"), so its label is "Percent of".
// `indexName` lets search reach the Dow rows by "Dow Jones" or "Industrial". New universes go
// last: the empty Indices tab lists breadth rows in this order after the index seeds.
const MARKET_BREADTH_UNIVERSES = [
  { prefix: 'S5', universeId: 'sp500', label: 'S&P 500', indexName: 'S&P 500' },
  { prefix: 'S4', universeId: 'sp400', label: 'S&P 400', indexName: 'S&P MidCap 400' },
  { prefix: 'S6', universeId: 'sp600', label: 'S&P 600', indexName: 'S&P SmallCap 600' },
  { prefix: 'ND', universeId: 'nasdaq100', label: 'Nasdaq 100', indexName: 'Nasdaq-100' },
  { prefix: 'S1', universeId: 'sp100', label: 'S&P 100', indexName: 'S&P 100' },
  {
    prefix: 'DI',
    universeId: 'djia',
    label: 'Dow Indu',
    indexName: 'Dow Jones Industrial Average',
  },
  {
    prefix: 'DT',
    universeId: 'djta',
    label: 'Dow Tran',
    indexName: 'Dow Jones Transportation Average',
  },
  { prefix: 'DU', universeId: 'djua', label: 'Dow Util', indexName: 'Dow Jones Utility Average' },
  {
    prefix: 'DC',
    universeId: 'djca',
    label: 'Dow Comp',
    indexName: 'Dow Jones Composite Average',
  },
  { prefix: 'R1', universeId: 'russell1000', label: 'Russell 1000', indexName: 'Russell 1000' },
  { prefix: 'R2', universeId: 'russell2000', label: 'Russell 2000', indexName: 'Russell 2000' },
  { prefix: 'R3', universeId: 'russell3000', label: 'Russell 3000', indexName: 'Russell 3000' },
  { prefix: 'MM', universeId: 'us-stocks', label: 'Percent of', indexName: 'All US stocks' },
] as const satisfies ReadonlyArray<{
  prefix: string;
  universeId: MarketBreadthUniverseId;
  label: string;
  indexName: string;
}>;

const MARKET_BREADTH_PERIODS = [
  { suffix: 'FD', period: 5 },
  { suffix: 'TW', period: 20 },
  { suffix: 'FI', period: 50 },
  { suffix: 'OH', period: 100 },
  { suffix: 'OF', period: 150 },
  { suffix: 'TH', period: 200 },
] as const;

export const MARKET_BREADTH_SYMBOLS: readonly MarketBreadthSymbol[] =
  MARKET_BREADTH_UNIVERSES.flatMap(({ prefix, universeId, label, indexName }) =>
    MARKET_BREADTH_PERIODS.map(({ suffix, period }) => ({
      ticker: `${prefix}${suffix}`,
      universeId,
      period,
      name: `${label} Stocks Above ${period}-Day Average`,
      indexName,
    })),
  );

/** Breadth charts carry TradingView's own exchange prefix: `INDEX:S5FI`. */
export const MARKET_BREADTH_SYMBOL_PREFIX = 'INDEX:';

/** Breadth is built from daily closes, so it exists at daily and coarser timeframes only. */
export const MARKET_BREADTH_TIMEFRAMES: readonly string[] = ['1d', '1w', '1M'];

const MARKET_BREADTH_BY_TICKER: ReadonlyMap<string, MarketBreadthSymbol> = new Map(
  MARKET_BREADTH_SYMBOLS.map((symbol) => [symbol.ticker, symbol]),
);

export const findMarketBreadthSymbol = (ticker: string): MarketBreadthSymbol | undefined =>
  MARKET_BREADTH_BY_TICKER.get(ticker.trim().toUpperCase());

/** Whether a chart symbol such as `INDEX:S5FI` names a breadth series. */
export const isMarketBreadthChartSymbol = (symbol: string): boolean =>
  symbol.startsWith(MARKET_BREADTH_SYMBOL_PREFIX) &&
  MARKET_BREADTH_BY_TICKER.has(symbol.slice(MARKET_BREADTH_SYMBOL_PREFIX.length));
