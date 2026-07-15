import type { ScannerRow } from './scanner';

export const TRADINGVIEW_STOCK_COLUMNS = [
  'name',
  'description',
  'type',
  'subtype',
  'exchange',
  'currency',
  'close',
  'change',
  'change_abs',
  'high',
  'low',
  'volume',
  'Value.Traded',
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textValue = (value: unknown) => (typeof value === 'string' ? value : '');

const numberValue = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

export const normalizeTradingViewStockRows = (payload: unknown): ScannerRow[] => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('TradingView returned an unexpected stock scanner payload.');
  }

  const rows = new Map<string, ScannerRow>();
  for (const value of payload.data) {
    if (!isRecord(value) || !Array.isArray(value.d)) continue;
    const fields = value.d;
    const symbol = textValue(fields[0]).trim().toUpperCase();
    const yahooSymbol = symbol.replaceAll('.', '-');
    const price = numberValue(fields[6]);
    if (!/^[A-Z0-9][A-Z0-9^-]{0,29}$/.test(yahooSymbol) || fields[2] !== 'stock' || price <= 0) {
      continue;
    }

    const id = `STOCK:${yahooSymbol}`;
    if (rows.has(id)) continue;
    const volume = numberValue(fields[11]);
    const tradedValue = numberValue(fields[12]);
    rows.set(id, {
      id,
      symbol,
      name: textValue(fields[1]) || symbol,
      assetGroup: 'stocks',
      venue: 'stocks',
      market: textValue(fields[4]),
      currency: textValue(fields[5]) || 'USD',
      price,
      change: numberValue(fields[8]),
      changePercent: numberValue(fields[7]),
      high: numberValue(fields[9]),
      low: numberValue(fields[10]),
      volume,
      quoteVolume: tradedValue > 0 ? tradedValue : price * volume,
    });
  }

  return Array.from(rows.values());
};
