import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import {
  fetchCryptoCatalog,
  filterCryptoCatalog,
  searchStocks,
  type CryptoTicker,
  type SymbolSearchResult,
} from '../api/search-api';

export type SearchMarket = 'all' | 'stocks' | 'crypto';
export type SearchStatus = 'idle' | 'searching' | 'ready' | 'error';

const DEBOUNCE_MS = 250;
const ALL_LIMIT = 40;

/** One catalog per app session: the sheet unmounts, the 1,400 pairs need not reload. */
let catalogPromise: Promise<CryptoTicker[]> | null = null;

function loadCatalog(baseUrl: string | undefined): Promise<CryptoTicker[]> {
  if (!catalogPromise) {
    catalogPromise = fetchCryptoCatalog(undefined, baseUrl).catch((error: unknown) => {
      catalogPromise = null;
      throw error;
    });
  }
  return catalogPromise;
}

/** Test seam: forget the cached catalog. */
export function resetCryptoCatalog(): void {
  catalogPromise = null;
}

/**
 * Debounced symbol search across both sources. One source failing leaves the other's
 * rows on screen; only both failing reads as an error. A newer query cancels the
 * stocks request still in flight and discards a late catalog answer.
 */
export function useSymbolSearch(): {
  query: string;
  setQuery: (query: string) => void;
  market: SearchMarket;
  setMarket: (market: SearchMarket) => void;
  results: readonly SymbolSearchResult[];
  status: SearchStatus;
} {
  const [query, setQuery] = useState('');
  const [market, setMarket] = useState<SearchMarket>('all');
  const [results, setResults] = useState<readonly SymbolSearchResult[]>([]);
  const [status, setStatus] = useState<SearchStatus>('idle');
  const generation = useRef(0);

  useEffect(() => {
    const trimmed = query.trim();
    generation.current += 1;
    const mine = generation.current;
    if (!trimmed) {
      setResults([]);
      setStatus('idle');
      return;
    }
    setStatus('searching');
    const controller = new AbortController();
    const baseUrl = Platform.OS === 'web' ? '' : undefined;
    const timer = setTimeout(() => {
      void (async (): Promise<void> => {
        const wantStocks = market !== 'crypto';
        const wantCrypto = market !== 'stocks';
        const [stocks, crypto] = await Promise.all([
          wantStocks
            ? searchStocks(trimmed, controller.signal, baseUrl).then(
                (rows) => ({ rows, failed: false }),
                (error: unknown) => ({ rows: [], failed: !(error instanceof Error && error.name === 'AbortError') }),
              )
            : Promise.resolve({ rows: [] as SymbolSearchResult[], failed: false }),
          wantCrypto
            ? loadCatalog(baseUrl).then(
                (catalog) => ({ rows: filterCryptoCatalog(catalog, trimmed), failed: false }),
                () => ({ rows: [] as SymbolSearchResult[], failed: true }),
              )
            : Promise.resolve({ rows: [] as SymbolSearchResult[], failed: false }),
        ]);
        if (generation.current !== mine || controller.signal.aborted) return;
        const merged = [...stocks.rows, ...crypto.rows].slice(0, ALL_LIMIT);
        const everythingFailed =
          (!wantStocks || stocks.failed) && (!wantCrypto || crypto.failed);
        setResults(merged);
        setStatus(everythingFailed ? 'error' : 'ready');
      })();
    }, DEBOUNCE_MS);
    return (): void => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, market]);

  return { query, setQuery, market, setMarket, results, status };
}
