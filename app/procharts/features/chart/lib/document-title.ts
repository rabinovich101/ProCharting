import { formatPrice, getPriceDecimals } from './price-format';
import { stripExchangePrefix } from './symbol-venue';

const PRODUCT_TITLE = 'ProCharting';

interface ChartDocumentTitleInput {
  symbol: string;
  price: number | null | undefined;
  changePercent: number | null | undefined;
}

/** TradingView-style tab text for the active chart instrument. */
export const formatChartDocumentTitle = ({
  symbol,
  price,
  changePercent,
}: ChartDocumentTitleInput) => {
  const ticker = stripExchangePrefix(symbol) || PRODUCT_TITLE;
  if (typeof price !== 'number' || !Number.isFinite(price)) {
    return `${ticker} | ${PRODUCT_TITLE}`;
  }

  const priceText = formatPrice(price, getPriceDecimals(symbol, price));
  if (typeof changePercent !== 'number' || !Number.isFinite(changePercent)) {
    return `${ticker} ${priceText} | ${PRODUCT_TITLE}`;
  }

  // Avoid displaying the contradictory `▼ -0.00%` for tiny negative provider values.
  const roundedChange = Math.abs(changePercent) < 0.005 ? 0 : changePercent;
  const direction = roundedChange > 0 ? '▲' : roundedChange < 0 ? '▼' : '•';
  const sign = roundedChange > 0 ? '+' : '';

  return `${ticker} ${priceText} ${direction} ${sign}${roundedChange.toFixed(2)}% | ${PRODUCT_TITLE}`;
};
