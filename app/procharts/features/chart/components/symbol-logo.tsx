import type { CSSProperties } from 'react';
import {
  Banknote,
  Building2,
  ChartNoAxesCombined,
  Coins,
  Divide,
  Landmark,
  Package,
  Percent,
} from 'lucide-react';

import { getAssetIconFallback, getAssetIconUrl, getTradingViewAssetIconUrl } from '@/lib/assetIcons';
import {
  getSymbolVenue,
  isDerivedVenue,
  isYahooFinanceVenue,
} from '@/features/chart/lib/symbol-venue';
import type { SymbolSearchOption } from '@/features/chart/types/market';

export const SymbolLogo = ({ option, className }: { option: SymbolSearchOption; className: string }) => {
  const venue = getSymbolVenue(option.symbol);
  // Crypto icon CDNs are keyed by asset ticker, so asking them for a Yahoo instrument just
  // 404s (assets.coincap.io/assets/icons/eurusd=x@2x.png). Only crypto venues have logos there.
  const supportsCryptoLogo = !isYahooFinanceVenue(venue) && !isDerivedVenue(venue);
  const iconSources = Array.from(
    new Set(
      [
        option.iconUrl,
        supportsCryptoLogo ? getTradingViewAssetIconUrl(option.base) : undefined,
        supportsCryptoLogo ? getAssetIconUrl(option.base) : undefined,
      ].filter((source): source is string => Boolean(source)),
    ),
  );
  const iconUrl = iconSources[0];

  return (
    <span
      className={className}
      data-symbol-logo-kind={venue}
      style={{ '--symbol-color': option.color } as CSSProperties}
      aria-hidden="true"
    >
      <span className="symbol-logo-fallback">
        {venue === 'stocks' ? (
          <Building2 />
        ) : venue === 'indices' ? (
          <ChartNoAxesCombined />
        ) : venue === 'expression' ? (
          <Divide />
        ) : venue === 'breadth' ? (
          <Percent />
        ) : venue === 'forex' ? (
          <Banknote />
        ) : venue === 'commodities' ? (
          <Package />
        ) : venue === 'bonds' ? (
          <Landmark />
        ) : (
          <Coins />
        )}
        <span className="symbol-logo-fallback-label">
          {/* A crypto base is the asset ("BTC"); a Yahoo base is the whole ticker ("EURUSD=X"),
              which makes a poor monogram, so those read from the display name like stocks do. */}
          {getAssetIconFallback(
            isYahooFinanceVenue(venue) ? option.name : option.base,
            option.symbol,
          )}
        </span>
      </span>
      {iconUrl && (
        <img
          key={iconSources.join('|')}
          src={iconUrl}
          alt=""
          data-icon-source-index="0"
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={(event) => {
            const image = event.currentTarget;
            const currentIndex = Number(image.dataset.iconSourceIndex ?? '0');
            const nextIndex = currentIndex + 1;
            const nextSrc = iconSources[nextIndex];

            if (nextSrc) {
              image.dataset.iconSourceIndex = String(nextIndex);
              image.src = nextSrc;
              return;
            }

            image.style.display = 'none';
          }}
        />
      )}
    </span>
  );
};
