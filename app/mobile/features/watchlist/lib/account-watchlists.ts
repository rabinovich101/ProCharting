import type { SavedWatchlist } from '../../../../procharts/types/saved-watchlists';
import { DEFAULT_ASSETS } from '../data/default-watchlist.ts';
import type { WatchlistAsset, WatchlistSection, WatchlistSort } from '../types/watchlist';
import { sortAssets } from './watchlist-selectors.ts';

const catalog = new Map(DEFAULT_ASSETS.map((asset) => [asset.symbol, asset]));

/** Preserve the website's venue-qualified identity, including unsupported instruments. */
export function createAccountAsset(symbol: string): WatchlistAsset {
  const separator = symbol.indexOf(':');
  const venue = separator < 0 ? '' : symbol.slice(0, separator);
  const ticker = separator < 0 ? symbol : symbol.slice(separator + 1);
  const yahoo = ['STOCK', 'INDEX', 'FOREX', 'COMMODITY', 'BOND'].includes(venue);
  const crypto = !yahoo;
  const known = catalog.get(ticker);
  const metadata = known && (known.category === 'crypto') === crypto ? known : undefined;
  const quoteRequest: WatchlistAsset['quoteRequest'] =
    yahoo && /^[A-Z0-9^][A-Z0-9.^=_-]{0,39}$/.test(ticker)
      ? { venue: 'stocks', symbol: ticker }
      : venue === '' && /^[A-Z0-9]{2,30}$/.test(ticker)
        ? { venue: 'binance', symbol: ticker }
        : null;
  return {
    symbol,
    displaySymbol: ticker,
    name: metadata?.name ?? symbol,
    decimals: metadata?.decimals ?? (crypto || venue === 'FOREX' ? 8 : 2),
    badge: metadata?.badge ?? ticker.slice(0, 3),
    badgeColor: metadata?.badgeColor ?? 'pale',
    badgeTextColor: metadata ? metadata.badgeTextColor : 'dark',
    category: metadata?.category ?? (crypto ? 'crypto' : venue === 'STOCK' ? 'stock' : 'index'),
    price: null,
    change: null,
    changePercent: null,
    quoteStatus: quoteRequest ? 'loading' : 'unsupported',
    quoteRequest,
  };
}

export function accountWatchlistAssets(list: SavedWatchlist | undefined): WatchlistAsset[] {
  return [...new Set(list?.sections.flatMap((section) => section.symbols) ?? [])].map(
    createAccountAsset,
  );
}

/** Use saved sections and member order; mobile sorting is a presentation preference. */
export function buildAccountWatchlistSections(
  list: SavedWatchlist | undefined,
  assets: readonly WatchlistAsset[],
  query: string,
  sort: WatchlistSort,
): WatchlistSection[] {
  const bySymbol = new Map(assets.map((asset) => [asset.symbol, asset]));
  const search = query.trim().toLocaleLowerCase('en-US');
  return (list?.sections ?? [])
    .map((section) => ({
      id: section.id,
      title: section.name,
      data: sortAssets(
        section.symbols.flatMap((symbol) => {
          const asset = bySymbol.get(symbol);
          return asset &&
            `${asset.symbol} ${asset.name}`.toLocaleLowerCase('en-US').includes(search)
            ? [asset]
            : [];
        }),
        sort,
      ),
    }))
    .filter((section) => section.data.length > 0);
}
