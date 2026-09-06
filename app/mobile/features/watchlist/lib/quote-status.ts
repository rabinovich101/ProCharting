import type { WatchlistAsset } from '../types/watchlist';

export function quoteStatusLabel(asset: WatchlistAsset): string | null {
  switch (asset.quoteStatus) {
    case 'loading':
      return 'Loading';
    case 'unavailable':
      return 'Unavailable';
    case 'unsupported':
      return 'Not supported';
    case 'stale':
      return 'Stale';
    case 'ready':
      return null;
  }
}

export function collectionStatus(assets: readonly WatchlistAsset[], refreshing: boolean): string {
  if (refreshing) return 'Loading quotes…';
  if (assets.some((asset) => asset.quoteStatus === 'unavailable')) return 'Some quotes unavailable';
  if (assets.some((asset) => asset.quoteStatus === 'stale')) return 'Quotes may be stale';
  const received = assets.flatMap((asset) =>
    asset.receivedAt === undefined ? [] : [asset.receivedAt],
  );
  if (received.length === 0) return 'Market data · Prices may be delayed';
  return `Fetched ${new Date(Math.min(...received)).toLocaleTimeString()} · Prices may be delayed`;
}

export function marketSessionLabel(session: WatchlistAsset['marketSession']): string | null {
  switch (session) {
    case 'closed':
      return 'Market closed';
    case 'regular':
      return 'Regular session';
    case 'pre':
      return 'Pre-market';
    case 'post':
      return 'After-hours';
    case undefined:
      return null;
  }
}
