import type { SymbolSearchCategory, SymbolSearchOption } from '../types/market.ts';

/**
 * Relevance ranking for the symbol search dialog.
 *
 * Split out of `chart-workspace.tsx` so it can be unit tested: ordering is the whole product here,
 * and the previous inline scorer ranked a company-name prefix *above* a ticker prefix, which put
 * every firm merely named "Aa…" ahead of `AA` and `AAPL` for the query `aa`.
 *
 * The module is import-free on purpose (types only) so `node --experimental-strip-types` can run
 * the test directly. The one thing it cannot derive — the public ticker behind an internal
 * `STOCK:`/`BYBIT:` prefix — arrives as `getPublicTicker`.
 */

/** TradingView shows a bounded list; past this a broad query is only painting DOM. */
export const SYMBOL_SEARCH_RESULT_LIMIT = 50;

/**
 * Match tiers, lowest wins. The order *is* the ranking contract:
 * an exact ticker always wins, a ticker prefix always beats a company-name prefix,
 * and metadata is the last resort before "no match".
 */
export const SYMBOL_MATCH_TIER = {
  exactTicker: 0,
  exactName: 1,
  tickerPrefix: 10,
  nameAcronym: 20,
  namePrefix: 30,
  nameWordPrefix: 40,
  tickerContains: 50,
  nameContains: 60,
  metadataContains: 70,
} as const;

/**
 * Dropped before initials are taken so `pg` still reaches "The Procter & Gamble Company".
 * Only leading/joining noise — a word that carries identity is never removed.
 */
const ACRONYM_STOPWORDS = new Set(['the', 'and', 'of', 'a', 'an']);

const normalizeText = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const splitWords = (value: string) => value.split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Names spell the same index with and without a hyphen (Yahoo's "NASDAQ-100", TradingView's
 * "Nasdaq 100"), so name comparisons treat `-` as a space. Tickers keep it: `BRK-B` is exact.
 */
const foldNameText = (value: string) => value.replace(/-/g, ' ');

const acronymOf = (words: readonly string[]) =>
  words
    .filter((word) => !ACRONYM_STOPWORDS.has(word))
    .map((word) => word[0])
    .join('');

export interface ParsedSymbolQuery {
  /** What to match against tickers and names, with any `EXCHANGE:` prefix removed. */
  text: string;
  /** The exchange typed before the colon (`nasdaq:aapl`), used only as a tiebreak. */
  exchange: string;
  /** Terminal `.P`: a crypto perpetual alias, or a literal suffix for non-crypto symbols. */
  perpetualOnly: boolean;
}

/**
 * `NASDAQ:AAPL` is how TradingView prints a symbol, so users paste it back. The exchange half is
 * a preference, not a filter: typing the wrong exchange should still find the company.
 */
export const parseSymbolSearchQuery = (query: string): ParsedSymbolQuery => {
  const normalized = normalizeText(query);
  const colon = normalized.indexOf(':');
  const hasExchange = colon > 0 && colon < normalized.length - 1;
  const exchange = hasExchange ? normalized.slice(0, colon).trim() : '';
  const tickerText = hasExchange ? normalized.slice(colon + 1).trim() : normalized;
  const perpetualOnly = tickerText.length > 2 && tickerText.endsWith('.p');

  return {
    text: perpetualOnly ? tickerText.slice(0, -2) : tickerText,
    exchange,
    perpetualOnly,
  };
};

interface NormalizedOption {
  ticker: string;
  base: string;
  name: string;
  nameWords: string[];
  acronym: string;
  exchange: string;
  metadata: string;
}

/**
 * Scoring runs over the whole catalog on every keystroke while the catalog itself changes rarely,
 * so the per-option normalization is memoized against the option identity. Entries die with the
 * options they describe. This assumes `getPublicTicker` is one stable mapping for the process,
 * which it is -- the app passes `stripExchangePrefix` everywhere.
 */
const normalizedCache = new WeakMap<SymbolSearchOption, NormalizedOption>();

const normalizeOption = (
  option: SymbolSearchOption,
  getPublicTicker: (symbol: string) => string,
): NormalizedOption => {
  const cached = normalizedCache.get(option);
  if (cached) return cached;

  const name = foldNameText(normalizeText(option.name));
  const nameWords = splitWords(name);
  const normalized: NormalizedOption = {
    ticker: normalizeText(getPublicTicker(option.symbol)),
    base: normalizeText(option.base),
    name,
    nameWords,
    acronym: acronymOf(nameWords),
    exchange: normalizeText(option.exchange),
    metadata: normalizeText([option.quote, option.exchange, ...option.tags].join(' ')),
  };
  normalizedCache.set(option, normalized);
  return normalized;
};

const isCryptoOption = (option: SymbolSearchOption) => option.tags.includes('crypto');

const isCryptoPerpetualOption = (option: SymbolSearchOption) =>
  isCryptoOption(option) && option.tags.includes('futures');

const queryTextForOption = (
  query: ParsedSymbolQuery,
  option: SymbolSearchOption,
): string | null => {
  if (!query.perpetualOnly) return query.text;
  if (isCryptoPerpetualOption(option)) return query.text;
  if (isCryptoOption(option)) return null;
  return `${query.text}.p`;
};

/**
 * The tier for one option, or `null` when it does not match at all.
 * `query` must already be parsed — it is constant across the catalog sweep.
 */
export const scoreSymbolOption = (
  option: SymbolSearchOption,
  category: SymbolSearchCategory,
  query: ParsedSymbolQuery,
  getPublicTicker: (symbol: string) => string,
): number | null => {
  if (category !== 'all' && !option.categories.includes(category)) return null;
  const text = queryTextForOption(query, option);
  if (text === null) return null;
  if (text.length === 0) return 0;

  const fields = normalizeOption(option, getPublicTicker);
  const nameText = foldNameText(text);

  if (fields.ticker === text || fields.base === text) return SYMBOL_MATCH_TIER.exactTicker;
  if (fields.name === nameText) return SYMBOL_MATCH_TIER.exactName;
  if (fields.ticker.startsWith(text) || fields.base.startsWith(text)) {
    return SYMBOL_MATCH_TIER.tickerPrefix;
  }
  if (text.length >= 2 && fields.acronym.startsWith(text)) return SYMBOL_MATCH_TIER.nameAcronym;
  if (fields.name.startsWith(nameText)) return SYMBOL_MATCH_TIER.namePrefix;
  if (fields.nameWords.some((word) => word.startsWith(text))) return SYMBOL_MATCH_TIER.nameWordPrefix;
  if (fields.ticker.includes(text) || fields.base.includes(text)) {
    return SYMBOL_MATCH_TIER.tickerContains;
  }
  if (fields.name.includes(nameText)) return SYMBOL_MATCH_TIER.nameContains;

  return fields.metadata.includes(text) ? SYMBOL_MATCH_TIER.metadataContains : null;
};

/**
 * Market cap spans several orders of magnitude between a micro cap and a mega cap, while the crypto
 * majors carry a hand-tuned weight. Log scaling is what lets one comparator order both without the
 * largest company on earth burying every other asset class.
 */
export const marketCapPopularity = (marketCap: number | undefined) =>
  marketCap !== undefined && marketCap > 0 ? Math.log10(marketCap) : undefined;

/**
 * True when the catalog already holds an exact ticker match no equity lookup can improve on -- a
 * crypto pair or a future. Without this check a typed `BTCUSDT` fired a company-name lookup.
 */
export const hasExactNonEquityMatch = (
  options: readonly SymbolSearchOption[],
  query: string,
  getPublicTicker: (symbol: string) => string,
) => {
  const parsed = parseSymbolSearchQuery(query);
  if (parsed.text.length === 0) return false;

  return options.some(
    (option) =>
      !option.categories.includes('stocks') &&
      !option.categories.includes('indices') &&
      normalizeText(getPublicTicker(option.symbol)) === queryTextForOption(parsed, option),
  );
};

export interface SymbolRankingOptions {
  category: SymbolSearchCategory;
  query: string;
  limit?: number;
  /** Maps an internal symbol (`STOCK:AAPL`) to the ticker the user types (`AAPL`). */
  getPublicTicker: (symbol: string) => string;
}

export interface RankedSymbolOptions {
  /** The visible slice, already ordered and capped at `limit`. */
  options: SymbolSearchOption[];
  /** Every match, including the ones past `limit` — the status line reports this. */
  total: number;
}

/**
 * Rank the catalog for one query.
 *
 * Within a tier the order is: the exchange the user typed, then popularity (market cap for stocks,
 * a curated weight for the crypto majors), then the shorter ticker, then catalog order. Popularity
 * is what makes `tsl` land on `TSLA` rather than on whichever illiquid listing happens to sort
 * first, and the final catalog-order fallback keeps the list stable between keystrokes.
 */
export const rankSymbolOptions = (
  options: readonly SymbolSearchOption[],
  {
    category,
    query,
    limit = SYMBOL_SEARCH_RESULT_LIMIT,
    getPublicTicker,
  }: SymbolRankingOptions,
): RankedSymbolOptions => {
  const parsed = parseSymbolSearchQuery(query);

  // An empty query is not a relevance question: the dialog opens on the catalog as curated, and
  // reordering it by popularity would silently promote large caps over the crypto majors that lead
  // the list today.
  if (parsed.text.length === 0) {
    const visible = options.filter(
      (option) => category === 'all' || option.categories.includes(category),
    );
    return { options: visible.slice(0, limit), total: visible.length };
  }

  const matches: Array<{
    option: SymbolSearchOption;
    tier: number;
    exchangeMiss: number;
    popularity: number;
    tickerLength: number;
    index: number;
  }> = [];

  for (let index = 0; index < options.length; index += 1) {
    const option = options[index]!;
    const tier = scoreSymbolOption(option, category, parsed, getPublicTicker);
    if (tier === null) continue;

    const fields = normalizeOption(option, getPublicTicker);
    matches.push({
      option,
      tier,
      exchangeMiss: parsed.exchange && !fields.exchange.includes(parsed.exchange) ? 1 : 0,
      popularity: option.popularity ?? 0,
      tickerLength: fields.ticker.length,
      index,
    });
  }

  matches.sort(
    (left, right) =>
      left.tier - right.tier ||
      left.exchangeMiss - right.exchangeMiss ||
      right.popularity - left.popularity ||
      left.tickerLength - right.tickerLength ||
      left.index - right.index,
  );

  return {
    options: matches.slice(0, limit).map((match) => match.option),
    total: matches.length,
  };
};
