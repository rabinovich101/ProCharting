const ASSET_ICON_BASE_URL = 'https://assets.coincap.io/assets/icons/';
const TRADINGVIEW_CRYPTO_ICON_BASE_URL =
  'https://s3-symbol-logo.tradingview.com/crypto/XTVC';

const ASSET_ICON_SLUG_OVERRIDES: Record<string, string> = {
  '1000BONK': 'bonk',
  '1000FLOKI': 'floki',
  '1000PEPE': 'pepe',
  '1000SHIB': 'shib',
};

export const getAssetIconSlug = (asset: string) => {
  const normalizedAsset = asset.trim().toUpperCase();

  if (!normalizedAsset) return '';

  return ASSET_ICON_SLUG_OVERRIDES[normalizedAsset] ?? normalizedAsset.toLowerCase();
};

export const getAssetIconUrl = (asset: string) => {
  const slug = getAssetIconSlug(asset);

  return slug ? `${ASSET_ICON_BASE_URL}${slug}@2x.png` : undefined;
};

export const getTradingViewAssetIconUrl = (asset: string) => {
  const normalizedAsset = asset.trim().toUpperCase();

  return /^[A-Z0-9]+$/.test(normalizedAsset)
    ? `${TRADINGVIEW_CRYPTO_ICON_BASE_URL}${normalizedAsset}--big.svg`
    : undefined;
};

export const getAssetIconFallback = (asset: string, symbol = asset) =>
  (asset.match(/[a-z0-9]/gi)?.join('') || symbol.match(/[a-z0-9]/gi)?.join('') || '?')
    .slice(0, 2)
    .toUpperCase();
