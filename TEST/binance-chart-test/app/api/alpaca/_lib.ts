// Free Alpaca signups (no funding required) issue paper-trading keys, which the Trading
// API (asset listings, orders, positions) only accepts on the paper-api host — the live
// host (api.alpaca.markets) returns 401 "request is not authorized" for them. The Market
// Data API (bars/snapshots) is unified across paper/live and unaffected by this.
export const ALPACA_TRADING_BASE = 'https://paper-api.alpaca.markets';
export const ALPACA_DATA_BASE = 'https://data.alpaca.markets';

export const STOCK_SYMBOL_PATTERN = /^[A-Z]{1,5}(?:\.[A-Z])?$/;

export const OUR_TO_ALPACA_TIMEFRAME: Record<string, string> = {
  '1m': '1Min',
  '5m': '5Min',
  '15m': '15Min',
  '30m': '30Min',
  '1h': '1Hour',
  '4h': '4Hour',
  '8h': '8Hour',
  '12h': '12Hour',
  '1d': '1Day',
  '1w': '1Week',
  '1M': '1Month',
};

export function getAlpacaHeaders(): Record<string, string> | null {
  const keyId = process.env.ALPACA_API_KEY_ID;
  const secretKey = process.env.ALPACA_API_SECRET_KEY;

  if (!keyId || !secretKey) {
    return null;
  }

  return {
    'APCA-API-KEY-ID': keyId,
    'APCA-API-SECRET-KEY': secretKey,
  };
}

export function missingAlpacaCredentialsResponseBody() {
  return { error: 'Alpaca API credentials are not configured on the server.' };
}
