/**
 * SEC EDGAR's spelling of a ticker and the parser that finds a ticker's filer in EDGAR's entity
 * search. Shared by the app's corporate-events route (`app/api/stocks/stock-events.ts`) and the
 * scanner, which import this file by relative path, so it must stay free of runtime imports.
 */

/** A US class share written with a dot (`BRK.B`); Yahoo and the SEC spell it `BRK-B`. */
const DOT_CLASS_SHARE_PATTERN = /^([A-Z]{1,5})\.([A-Z])$/;
const SEC_CIK_PATTERN = /^\d{1,10}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The SEC spelling of a class share: `BRK.B` becomes `BRK-B`, anything else is kept. */
export const toHyphenClassShare = (ticker: string): string =>
  ticker.replace(DOT_CLASS_SHARE_PATTERN, '$1-$2');

/**
 * The 10-digit CIK of the filer whose ticker list contains `ticker` exactly. EDGAR's entity
 * search ranks by name as well, so `BRK` also returns Bruker (`BRKR`); only an exact ticker counts.
 * Dots and hyphens in class shares are treated as the same spelling.
 * @returns `null` when no hit lists the ticker: the symbol is not an SEC filer.
 * @throws When the payload is not a search response at all.
 */
export const findSecCik = (payload: unknown, ticker: string): string | null => {
  const outerHits = isRecord(payload) ? payload.hits : undefined;
  const hits = isRecord(outerHits) ? outerHits.hits : undefined;
  if (!Array.isArray(hits)) {
    throw new Error('SEC entity search returned an unexpected payload.');
  }

  const wantedTicker = toHyphenClassShare(ticker);
  for (const hit of hits) {
    if (!isRecord(hit) || !isRecord(hit._source)) continue;
    const { tickers } = hit._source;
    if (typeof tickers !== 'string' || typeof hit._id !== 'string') continue;
    if (!SEC_CIK_PATTERN.test(hit._id)) continue;

    const listed = tickers
      .split(',')
      .map((entry) => toHyphenClassShare(entry.trim().toUpperCase()));
    if (listed.includes(wantedTicker)) return hit._id.padStart(10, '0');
  }
  return null;
};
