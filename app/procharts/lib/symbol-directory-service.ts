import 'server-only';
import { readApiErrorMessage } from './api-error.ts';
import { ASSET_PERFORMANCE_PERIODS, type AssetPerformanceValues } from './assetDetails.ts';

/**
 * Client for the scanner service's symbol directory (`GET /symbols`).
 *
 * Separate from `lib/scanner-service.ts` on purpose. A scan is a heavyweight, admission-controlled
 * request the user waits on deliberately; this one answers a keystroke. It therefore gets its own,
 * deliberately short timeout: a slow directory must fall through to the Yahoo path rather than
 * stall the search box, which is the whole failure this endpoint exists to remove.
 */

const SCANNER_URL = process.env.SCANNER_URL?.replace(/\/+$/, '');
const SYMBOL_DIRECTORY_TIMEOUT_MS =
  Number(process.env.SYMBOL_DIRECTORY_TIMEOUT_MS ?? 2_000) || 2_000;

export class SymbolDirectoryError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'SymbolDirectoryError';
    this.status = status;
  }
}

export interface SymbolDirectoryMatch {
  symbol: string;
  name: string;
  exchange: string;
  instrumentType: string;
  iconUrl: string | null;
  marketCap: number | null;
  tier: number;
}

export interface SymbolDirectoryResult {
  results: SymbolDirectoryMatch[];
  /** When the directory snapshot was written, for staleness reporting. */
  asOf: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The fields search cannot render without. Anything beyond them travels as optional metadata. */
const isDirectoryMatch = (value: unknown): value is SymbolDirectoryMatch =>
  isRecord(value) &&
  typeof value.symbol === 'string' &&
  value.symbol.length > 0 &&
  typeof value.name === 'string' &&
  typeof value.exchange === 'string' &&
  typeof value.tier === 'number';

export const isSymbolDirectoryConfigured = () => Boolean(SCANNER_URL);

export const searchSymbolDirectory = async (
  query: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<SymbolDirectoryResult> => {
  if (!SCANNER_URL) {
    throw new SymbolDirectoryError('SCANNER_URL is not configured.', 503);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SYMBOL_DIRECTORY_TIMEOUT_MS);
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });

  const url = new URL(`${SCANNER_URL}/symbols`);
  url.searchParams.set('q', query);
  if (options.limit !== undefined) url.searchParams.set('limit', String(options.limit));

  try {
    const response = await fetch(url, { signal: controller.signal });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new SymbolDirectoryError(
        readApiErrorMessage(payload, `The symbol directory returned HTTP ${response.status}.`),
        response.status,
      );
    }
    if (!isRecord(payload) || !Array.isArray(payload.results)) {
      throw new SymbolDirectoryError('The symbol directory returned an unexpected payload.', 502);
    }

    return {
      results: payload.results.map((entry) => {
        if (!isDirectoryMatch(entry)) {
          throw new SymbolDirectoryError('The symbol directory returned a malformed row.', 502);
        }
        return {
          symbol: entry.symbol,
          name: entry.name || entry.symbol,
          exchange: entry.exchange,
          instrumentType: typeof entry.instrumentType === 'string' ? entry.instrumentType : 'stock',
          iconUrl: typeof entry.iconUrl === 'string' ? entry.iconUrl : null,
          marketCap: typeof entry.marketCap === 'number' ? entry.marketCap : null,
          tier: entry.tier,
        };
      }),
      asOf: typeof payload.asOf === 'string' ? payload.asOf : null,
    };
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
  }
};

export interface SymbolClassificationMatch {
  symbol: string;
  /** TradingView's `type` (`stock`, `fund`, `dr`); `null` from a scanner that predates the field. */
  instrumentType: string | null;
  /**
   * TradingView's `typespecs` (`etf`, `closedend`, `common`, ...); blank entries are dropped.
   * `null` when the scanner has not written them yet (or predates the field), which the route must
   * treat as untyped: `[]` is a real answer (a depositary receipt) and would read every fund as a
   * non-ETF.
   */
  typespecs: string[] | null;
  sector: string | null;
  industry: string | null;
  /** TradingView's `nav_total_return.*` for funds; `null` when no period has a value. */
  navTotalReturn: AssetPerformanceValues | null;
}

const isClassificationMatch = (value: unknown): value is SymbolClassificationMatch =>
  isRecord(value) && typeof value.symbol === 'string' && value.symbol.length > 0;

const parseTypespecs = (value: unknown): string[] | null =>
  Array.isArray(value)
    ? value.filter((spec): spec is string => typeof spec === 'string' && spec.length > 0)
    : null;

/** Keeps only the six Returns periods and only finite numbers, so a malformed cell is a dash. */
const parseNavTotalReturn = (value: unknown): AssetPerformanceValues | null => {
  if (!isRecord(value)) return null;
  const parsed: AssetPerformanceValues = {};
  let hasValue = false;
  for (const period of ASSET_PERFORMANCE_PERIODS.returns) {
    const cell = value[period];
    const finite = typeof cell === 'number' && Number.isFinite(cell) ? cell : null;
    parsed[period] = finite;
    if (finite !== null) hasValue = true;
  }
  return hasValue ? parsed : null;
};

/**
 * TradingView's type, typespecs, sector, industry and fund NAV total return for a batch of exact
 * symbols.
 *
 * Separate from the search client above because it answers a different question: search runs on a
 * keystroke, this runs once per charted symbol. It keeps the same short timeout for the same
 * reason -- the details pane already renders a correct per-asset-class fallback when this returns
 * nothing, so waiting on a slow scanner would trade a working line for a stalled one.
 *
 * Every symbol the directory lists comes back, even with a null sector and industry, because the
 * details route reads its type to pick the Performance or Returns block. Only a symbol the
 * directory does not list is absent. One row answers all of it, so the route asks the scanner once.
 */
export const fetchSymbolClassification = async (
  symbols: readonly string[],
  options: { signal?: AbortSignal } = {},
): Promise<SymbolClassificationMatch[]> => {
  if (!SCANNER_URL) {
    throw new SymbolDirectoryError('SCANNER_URL is not configured.', 503);
  }
  if (symbols.length === 0) return [];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SYMBOL_DIRECTORY_TIMEOUT_MS);
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });

  const url = new URL(`${SCANNER_URL}/symbols/classification`);
  url.searchParams.set('symbols', symbols.join(','));

  try {
    const response = await fetch(url, { signal: controller.signal });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new SymbolDirectoryError(
        readApiErrorMessage(payload, `The symbol directory returned HTTP ${response.status}.`),
        response.status,
      );
    }
    if (!isRecord(payload) || !Array.isArray(payload.results)) {
      throw new SymbolDirectoryError('The symbol directory returned an unexpected payload.', 502);
    }

    return payload.results.filter(isClassificationMatch).map((entry) => ({
      symbol: entry.symbol,
      instrumentType:
        typeof entry.instrumentType === 'string' && entry.instrumentType
          ? entry.instrumentType
          : null,
      typespecs: parseTypespecs(entry.typespecs),
      sector: typeof entry.sector === 'string' && entry.sector ? entry.sector : null,
      industry: typeof entry.industry === 'string' && entry.industry ? entry.industry : null,
      navTotalReturn: parseNavTotalReturn(entry.navTotalReturn),
    }));
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
  }
};
