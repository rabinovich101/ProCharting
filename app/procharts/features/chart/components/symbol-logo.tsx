import type { CSSProperties } from 'react';
import { Building2, ChartNoAxesCombined, Coins, Divide } from 'lucide-react';

import { getAssetIconFallback, getAssetIconUrl, getTradingViewAssetIconUrl } from '@/lib/assetIcons';
import { getSymbolVenue } from '@/features/chart/lib/symbol-venue';
import type { SymbolSearchOption } from '@/features/chart/types/market';

export const SymbolLogo = ({ option, className }: { option: SymbolSearchOption; className: string }) => {
  const venue = getSymbolVenue(option.symbol);
  const supportsCryptoLogo = !['stocks', 'indices', 'expression'].includes(venue);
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
        ) : (
          <Coins />
        )}
        <span className="symbol-logo-fallback-label">
          {getAssetIconFallback(venue === 'stocks' ? option.name : option.base, option.symbol)}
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
