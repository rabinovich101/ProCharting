import type { ScannerRow } from './scanner';
import { isScannerIndexId, type ScannerIndexId } from './scannerIndexes.ts';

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
  'open',
  'average_volume_10d_calc',
  'average_volume_30d_calc',
  'relative_volume_10d_calc',
  'Volatility.D',
  'gap',
  'change_from_open',
  'market_cap_basic',
  'enterprise_value_fq',
  'price_earnings_ttm',
  'price_book_ratio',
  'price_sales_ratio',
  'price_free_cash_flow_ttm',
  'enterprise_value_ebitda_ttm',
  'enterprise_value_to_revenue_ttm',
  'earnings_per_share_diluted_ttm',
  'earnings_per_share_diluted_yoy_growth_ttm',
  'total_revenue',
  'total_revenue_yoy_growth_ttm',
  'gross_profit',
  'gross_profit_yoy_growth_ttm',
  'net_income',
  'net_income_yoy_growth_ttm',
  'gross_margin',
  'operating_margin',
  'net_margin',
  'return_on_equity',
  'return_on_assets',
  'return_on_invested_capital',
  'debt_to_equity',
  'current_ratio',
  'quick_ratio',
  'dividends_yield_current',
  'dividends_per_share_fq',
  'dividend_payout_ratio_ttm',
  'beta_1_year',
  'sector',
  'industry',
  'country',
  'recommendation_mark',
  'Perf.W',
  'Perf.1M',
  'Perf.3M',
  'Perf.6M',
  'Perf.Y',
  'Perf.YTD',
  'SMA20',
  'SMA50',
  'SMA200',
  'EMA20',
  'EMA50',
  'EMA200',
  'RSI',
  'MACD.macd',
  'MACD.signal',
  'ATR',
  'premarket_change',
  'postmarket_change',
  'premarket_volume',
  'postmarket_volume',
  'logoid',
  'float_shares_outstanding',
  'total_shares_outstanding_fundamental',
  'number_of_employees',
  'earnings_release_next_date',
  'earnings_release_date',
  'indexes',
] as const;

type TradingViewStockColumn = (typeof TRADINGVIEW_STOCK_COLUMNS)[number];
const STOCK_COLUMN_INDEX = new Map<TradingViewStockColumn, number>(
  TRADINGVIEW_STOCK_COLUMNS.map((column, index) => [column, index]),
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textValue = (value: unknown) => (typeof value === 'string' ? value : '');

const numberValue = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const optionalNumberValue = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const epochMillisecondsValue = (value: unknown): number | undefined => {
  const parsed = optionalNumberValue(value);
  if (parsed === undefined || parsed <= 0) return undefined;
  return parsed < 1_000_000_000_000 ? parsed * 1000 : parsed;
};

const indexIdsValue = (value: unknown): ScannerIndexId[] => {
  if (!Array.isArray(value)) return [];
  const indexIds = value.flatMap((entry): ScannerIndexId[] => {
    if (!isRecord(entry) || !isScannerIndexId(entry.proname)) return [];
    return [entry.proname];
  });
  return Array.from(new Set(indexIds));
};

export const assertTradingViewIndexMembership = (rows: readonly ScannerRow[]) => {
  if (rows.some((row) => (row.indexIds?.length ?? 0) > 0)) return;
  throw new Error('TradingView returned no recognized stock index memberships.');
};

export const normalizeTradingViewStockRows = (payload: unknown): ScannerRow[] => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('TradingView returned an unexpected stock scanner payload.');
  }

  const rows = new Map<string, ScannerRow>();
  for (const value of payload.data) {
    if (!isRecord(value) || !Array.isArray(value.d)) continue;
    const fields = value.d;
    const field = (column: TradingViewStockColumn) => fields[STOCK_COLUMN_INDEX.get(column) ?? -1];
    const symbol = textValue(field('name')).trim().toUpperCase();
    const yahooSymbol = symbol.replaceAll('.', '-');
    const price = numberValue(field('close'));
    if (
      !/^[A-Z0-9][A-Z0-9^-]{0,29}$/.test(yahooSymbol) ||
      field('type') !== 'stock' ||
      price <= 0
    ) {
      continue;
    }

    const id = `STOCK:${yahooSymbol}`;
    if (rows.has(id)) continue;
    const volume = numberValue(field('volume'));
    const tradedValue = numberValue(field('Value.Traded'));
    const logoId = textValue(field('logoid'));
    const indexIds = indexIdsValue(field('indexes'));
    rows.set(id, {
      id,
      symbol,
      name: textValue(field('description')) || symbol,
      assetGroup: 'stocks',
      venue: 'stocks',
      market: textValue(field('exchange')),
      currency: textValue(field('currency')) || 'USD',
      price,
      change: numberValue(field('change_abs')),
      changePercent: numberValue(field('change')),
      high: numberValue(field('high')),
      low: numberValue(field('low')),
      volume,
      quoteVolume: tradedValue > 0 ? tradedValue : price * volume,
      ...(indexIds.length > 0 ? { indexIds } : {}),
      open: optionalNumberValue(field('open')),
      sector: textValue(field('sector')) || undefined,
      industry: textValue(field('industry')) || undefined,
      country: textValue(field('country')) || undefined,
      averageVolume10d: optionalNumberValue(field('average_volume_10d_calc')),
      averageVolume30d: optionalNumberValue(field('average_volume_30d_calc')),
      relativeVolume10d: optionalNumberValue(field('relative_volume_10d_calc')),
      volatility: optionalNumberValue(field('Volatility.D')),
      gapPercent: optionalNumberValue(field('gap')),
      changeFromOpenPercent: optionalNumberValue(field('change_from_open')),
      premarketChangePercent: optionalNumberValue(field('premarket_change')),
      postmarketChangePercent: optionalNumberValue(field('postmarket_change')),
      premarketVolume: optionalNumberValue(field('premarket_volume')),
      postmarketVolume: optionalNumberValue(field('postmarket_volume')),
      marketCap: optionalNumberValue(field('market_cap_basic')),
      enterpriseValue: optionalNumberValue(field('enterprise_value_fq')),
      floatShares: optionalNumberValue(field('float_shares_outstanding')),
      sharesOutstanding: optionalNumberValue(field('total_shares_outstanding_fundamental')),
      employees: optionalNumberValue(field('number_of_employees')),
      peRatio: optionalNumberValue(field('price_earnings_ttm')),
      priceToBook: optionalNumberValue(field('price_book_ratio')),
      priceToSales: optionalNumberValue(field('price_sales_ratio')),
      priceToFreeCashFlow: optionalNumberValue(field('price_free_cash_flow_ttm')),
      evToEbitda: optionalNumberValue(field('enterprise_value_ebitda_ttm')),
      evToRevenue: optionalNumberValue(field('enterprise_value_to_revenue_ttm')),
      epsDiluted: optionalNumberValue(field('earnings_per_share_diluted_ttm')),
      epsGrowth: optionalNumberValue(field('earnings_per_share_diluted_yoy_growth_ttm')),
      totalRevenue: optionalNumberValue(field('total_revenue')),
      revenueGrowth: optionalNumberValue(field('total_revenue_yoy_growth_ttm')),
      grossProfit: optionalNumberValue(field('gross_profit')),
      grossProfitGrowth: optionalNumberValue(field('gross_profit_yoy_growth_ttm')),
      netIncome: optionalNumberValue(field('net_income')),
      netIncomeGrowth: optionalNumberValue(field('net_income_yoy_growth_ttm')),
      grossMargin: optionalNumberValue(field('gross_margin')),
      operatingMargin: optionalNumberValue(field('operating_margin')),
      netMargin: optionalNumberValue(field('net_margin')),
      roe: optionalNumberValue(field('return_on_equity')),
      roa: optionalNumberValue(field('return_on_assets')),
      roic: optionalNumberValue(field('return_on_invested_capital')),
      debtToEquity: optionalNumberValue(field('debt_to_equity')),
      currentRatio: optionalNumberValue(field('current_ratio')),
      quickRatio: optionalNumberValue(field('quick_ratio')),
      dividendYield: optionalNumberValue(field('dividends_yield_current')),
      dividendPerShare: optionalNumberValue(field('dividends_per_share_fq')),
      payoutRatio: optionalNumberValue(field('dividend_payout_ratio_ttm')),
      beta1y: optionalNumberValue(field('beta_1_year')),
      performance1w: optionalNumberValue(field('Perf.W')),
      performance1m: optionalNumberValue(field('Perf.1M')),
      performance3m: optionalNumberValue(field('Perf.3M')),
      performance6m: optionalNumberValue(field('Perf.6M')),
      performance1y: optionalNumberValue(field('Perf.Y')),
      performanceYtd: optionalNumberValue(field('Perf.YTD')),
      sma20: optionalNumberValue(field('SMA20')),
      sma50: optionalNumberValue(field('SMA50')),
      sma200: optionalNumberValue(field('SMA200')),
      ema20: optionalNumberValue(field('EMA20')),
      ema50: optionalNumberValue(field('EMA50')),
      ema200: optionalNumberValue(field('EMA200')),
      rsi: optionalNumberValue(field('RSI')),
      macd: optionalNumberValue(field('MACD.macd')),
      macdSignal: optionalNumberValue(field('MACD.signal')),
      atr: optionalNumberValue(field('ATR')),
      analystRating: optionalNumberValue(field('recommendation_mark')),
      earningsNextDate: epochMillisecondsValue(field('earnings_release_next_date')),
      earningsDate: epochMillisecondsValue(field('earnings_release_date')),
      iconUrl: /^[a-z0-9/_-]+$/i.test(logoId)
        ? `https://s3-symbol-logo.tradingview.com/${logoId}--big.svg`
        : undefined,
    });
  }

  return Array.from(rows.values());
};

/** Normalizes a slim scan payload of `['name', ...columns]` into symbol → column → value. */
export const normalizeTradingViewTechnicals = (
  payload: unknown,
  columns: readonly string[],
): Record<string, Record<string, number>> => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('TradingView returned an unexpected technicals payload.');
  }
  const bySymbol: Record<string, Record<string, number>> = {};
  for (const value of payload.data) {
    if (!isRecord(value) || !Array.isArray(value.d)) continue;
    const fields = value.d;
    const symbol = textValue(fields[0]).trim().toUpperCase();
    if (!symbol) continue;
    const values: Record<string, number> = {};
    columns.forEach((column, index) => {
      const parsed = optionalNumberValue(fields[index + 1]);
      if (parsed !== undefined) values[column] = parsed;
    });
    if (Object.keys(values).length > 0) bySymbol[symbol] = values;
  }
  return bySymbol;
};
