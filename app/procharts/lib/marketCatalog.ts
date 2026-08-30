export interface StockSeed {
  symbol: string;
  name: string;
  exchange: string;
  color: string;
}

export const STOCK_SEEDS: readonly StockSeed[] = [
  { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', color: '#a2aaad' },
  { symbol: 'MSFT', name: 'Microsoft Corporation', exchange: 'NASDAQ', color: '#00a4ef' },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', exchange: 'NASDAQ', color: '#4285f4' },
  { symbol: 'AMZN', name: 'Amazon.com, Inc.', exchange: 'NASDAQ', color: '#ff9900' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', exchange: 'NASDAQ', color: '#76b900' },
  { symbol: 'META', name: 'Meta Platforms, Inc.', exchange: 'NASDAQ', color: '#0081fb' },
  { symbol: 'TSLA', name: 'Tesla, Inc.', exchange: 'NASDAQ', color: '#e82127' },
  { symbol: 'BRK.B', name: 'Berkshire Hathaway Inc.', exchange: 'NYSE', color: '#7a1f1f' },
  { symbol: 'JPM', name: 'JPMorgan Chase & Co.', exchange: 'NYSE', color: '#5a2d81' },
  { symbol: 'V', name: 'Visa Inc.', exchange: 'NYSE', color: '#1a1f71' },
  { symbol: 'WMT', name: 'Walmart Inc.', exchange: 'NYSE', color: '#0071ce' },
  { symbol: 'UNH', name: 'UnitedHealth Group Incorporated', exchange: 'NYSE', color: '#002677' },
  { symbol: 'XOM', name: 'Exxon Mobil Corporation', exchange: 'NYSE', color: '#c8102e' },
  { symbol: 'MA', name: 'Mastercard Incorporated', exchange: 'NYSE', color: '#eb001b' },
  { symbol: 'PG', name: 'The Procter & Gamble Company', exchange: 'NYSE', color: '#003da5' },
  { symbol: 'HD', name: 'The Home Depot, Inc.', exchange: 'NYSE', color: '#f96302' },
  { symbol: 'JNJ', name: 'Johnson & Johnson', exchange: 'NYSE', color: '#cc0000' },
  { symbol: 'COST', name: 'Costco Wholesale Corporation', exchange: 'NASDAQ', color: '#e31837' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', exchange: 'NASDAQ', color: '#cc092f' },
  { symbol: 'LLY', name: 'Eli Lilly and Company', exchange: 'NYSE', color: '#d52b1e' },
  { symbol: 'BAC', name: 'Bank of America Corporation', exchange: 'NYSE', color: '#012169' },
  { symbol: 'KO', name: 'The Coca-Cola Company', exchange: 'NYSE', color: '#f40009' },
  { symbol: 'PEP', name: 'PepsiCo, Inc.', exchange: 'NASDAQ', color: '#004b93' },
  { symbol: 'DIS', name: 'The Walt Disney Company', exchange: 'NYSE', color: '#113ccf' },
];

export const INDEX_SEEDS = [
  ['^GSPC', 'S&P 500', 'SNP'], ['^DJI', 'Dow Jones Industrial Average', 'DJI'],
  ['^IXIC', 'NASDAQ Composite', 'Nasdaq GIDS'], ['^NDX', 'NASDAQ-100', 'Nasdaq GIDS'],
  ['^RUT', 'Russell 2000 Index', 'Chicago Options'], ['^VIX', 'CBOE Volatility Index', 'Cboe Indices'],
  ['^NYA', 'NYSE Composite Index', 'NYSE'], ['^SOX', 'PHLX Semiconductor', 'Nasdaq GIDS'],
  ['^MID', 'S&P 400', 'NYSE'], ['^FTSE', 'FTSE 100', 'FTSE Index'],
  ['^GDAXI', 'DAX P', 'XETRA'], ['^FCHI', 'CAC 40', 'Paris'],
  ['^STOXX50E', 'EURO STOXX 50 I', 'Zurich'], ['^N225', 'Nikkei 225', 'Osaka'],
  ['^HSI', 'HANG SENG INDEX', 'HKSE'], ['000001.SS', 'SSE Composite Index', 'Shanghai'],
  ['399001.SZ', 'Shenzhen Index', 'Shenzhen'], ['^BSESN', 'S&P BSE SENSEX', 'BSE'],
  ['^NSEI', 'NIFTY 50', 'NSE'], ['^AXJO', 'S&P/ASX 200', 'ASX'],
  ['^AORD', 'ALL ORDINARIES', 'ASX'], ['^GSPTSE', 'S&P/TSX Composite index', 'Toronto'],
  ['^BVSP', 'IBOVESPA', 'São Paulo'], ['^MXX', 'IPC MEXICO', 'Mexico'],
  ['^KS11', 'KOSPI Composite Index', 'KSE'], ['^KQ11', 'Kosdaq Composite Index', 'KOSDAQ'],
  ['^TWII', 'TWSE Capitalization Weighted Stock Index', 'Taiwan'], ['^JKSE', 'IDX COMPOSITE', 'Jakarta'],
  ['^STI', 'STI Index', 'SES'], ['^NZ50', 'S&P/NZX 50 INDEX GROSS', 'NZSE'],
  ['^TA125.TA', 'TA-125', 'Tel Aviv'], ['^JN0U.JO', 'Top 40 USD Net TRI Index', 'Johannesburg'],
  ['^IPSA', 'S&P IPSA', 'Santiago'], ['^MERV', 'MERVAL', 'Buenos Aires'],
  ['^OMXS30', 'OMX Stockholm 30 Index', 'Nasdaq GIDS'], ['^OMXC25', 'OMX Copenhagen 25 Index', 'Nasdaq GIDS'],
  ['^OSEAX', 'Oslo Bors All-Share Index_GI', 'Oslo'], ['^SSMI', 'SMI PR', 'Swiss'],
  ['^IBEX', 'IBEX 35', 'MCE'], ['^AEX', 'AEX-Index', 'Amsterdam'],
  ['^BFX', 'BEL 20', 'Brussels'], ['^ATX', 'ATX', 'Vienna'], ['^ISEQ', 'ISEQ All Share', 'Irish'],
] as const satisfies ReadonlyArray<readonly [string, string, string]>;

/**
 * Yahoo-served instruments outside equities: forex, commodities and government bonds.
 *
 * These reach exactly the same upstream as stocks and indices — Yahoo's chart endpoint is
 * symbol-generic — so they need no new provider, credential or transport. What they do need is
 * a declared identity, because Yahoo's own metadata cannot supply one:
 *   - `instrumentType` reports ALTSYMBOL for CT=F and several Treasury futures, so the asset
 *     class has to be stated rather than inferred.
 *   - `shortName` embeds the contract month ("Gold Dec 26"), which goes stale, so display names
 *     are curated here instead.
 * `exchange`, `currency` and the tick basis behind `decimals` were read from live Yahoo metadata.
 */
export type YahooAssetClass = 'forex' | 'commodities' | 'bonds';

export interface YahooInstrumentSeed {
  /** Yahoo chart symbol, verbatim — this is what goes on the wire. */
  symbol: string;
  name: string;
  exchange: string;
  assetClass: YahooAssetClass;
  /**
   * Yahoo's quote currency. 'USX' is US cents: ZC=F at 536.5 means $5.365/bushel. Carried for
   * display only — the value is stored exactly as Yahoo sends it, because converting would
   * break parity with every other charting platform.
   */
  currency: string;
  /**
   * Display precision cap. Yahoo serialises float32, so a learned-from-feed value overshoots
   * (EURUSD arrives as 1.1654876470565796); this pins each class to its real tick.
   */
  decimals: number;
  color: string;
}

export const YAHOO_INSTRUMENT_SEEDS: readonly YahooInstrumentSeed[] = [
  { symbol: 'EURUSD=X', name: 'Euro / US Dollar', exchange: 'CCY', assetClass: 'forex', currency: 'USD', decimals: 5, color: '#1e6fd9' },
  { symbol: 'GBPUSD=X', name: 'British Pound / US Dollar', exchange: 'CCY', assetClass: 'forex', currency: 'USD', decimals: 5, color: '#c8102e' },
  { symbol: 'USDJPY=X', name: 'US Dollar / Japanese Yen', exchange: 'CCY', assetClass: 'forex', currency: 'JPY', decimals: 3, color: '#bc002d' },
  { symbol: 'USDCHF=X', name: 'US Dollar / Swiss Franc', exchange: 'CCY', assetClass: 'forex', currency: 'CHF', decimals: 5, color: '#d52b1e' },
  { symbol: 'AUDUSD=X', name: 'Australian Dollar / US Dollar', exchange: 'CCY', assetClass: 'forex', currency: 'USD', decimals: 5, color: '#00843d' },
  { symbol: 'USDCAD=X', name: 'US Dollar / Canadian Dollar', exchange: 'CCY', assetClass: 'forex', currency: 'CAD', decimals: 5, color: '#ff0000' },
  { symbol: 'NZDUSD=X', name: 'New Zealand Dollar / US Dollar', exchange: 'CCY', assetClass: 'forex', currency: 'USD', decimals: 5, color: '#00247d' },
  { symbol: 'EURGBP=X', name: 'Euro / British Pound', exchange: 'CCY', assetClass: 'forex', currency: 'GBP', decimals: 5, color: '#4666b0' },
  { symbol: 'EURJPY=X', name: 'Euro / Japanese Yen', exchange: 'CCY', assetClass: 'forex', currency: 'JPY', decimals: 3, color: '#5b7fc7' },
  { symbol: 'GBPJPY=X', name: 'British Pound / Japanese Yen', exchange: 'CCY', assetClass: 'forex', currency: 'JPY', decimals: 3, color: '#9b2743' },
  { symbol: 'USDMXN=X', name: 'US Dollar / Mexican Peso', exchange: 'CCY', assetClass: 'forex', currency: 'MXN', decimals: 5, color: '#006341' },
  { symbol: 'USDTRY=X', name: 'US Dollar / Turkish Lira', exchange: 'CCY', assetClass: 'forex', currency: 'TRY', decimals: 5, color: '#e30a17' },
  { symbol: 'USDSEK=X', name: 'US Dollar / Swedish Krona', exchange: 'CCY', assetClass: 'forex', currency: 'SEK', decimals: 5, color: '#006aa7' },
  { symbol: 'USDZAR=X', name: 'US Dollar / South African Rand', exchange: 'CCY', assetClass: 'forex', currency: 'ZAR', decimals: 5, color: '#007a4d' },
  { symbol: 'USDCNY=X', name: 'US Dollar / Chinese Yuan', exchange: 'CCY', assetClass: 'forex', currency: 'CNY', decimals: 5, color: '#de2910' },
  { symbol: 'USDINR=X', name: 'US Dollar / Indian Rupee', exchange: 'CCY', assetClass: 'forex', currency: 'INR', decimals: 5, color: '#ff9933' },
  { symbol: 'DX-Y.NYB', name: 'US Dollar Index', exchange: 'ICE Futures', assetClass: 'forex', currency: 'USD', decimals: 2, color: '#2e7d32' },
  { symbol: 'GC=F', name: 'Gold', exchange: 'COMEX', assetClass: 'commodities', currency: 'USD', decimals: 2, color: '#d4af37' },
  { symbol: 'SI=F', name: 'Silver', exchange: 'COMEX', assetClass: 'commodities', currency: 'USD', decimals: 3, color: '#c0c0c0' },
  { symbol: 'HG=F', name: 'Copper', exchange: 'COMEX', assetClass: 'commodities', currency: 'USD', decimals: 3, color: '#b87333' },
  { symbol: 'PL=F', name: 'Platinum', exchange: 'NY Mercantile', assetClass: 'commodities', currency: 'USD', decimals: 2, color: '#a6a6a6' },
  { symbol: 'PA=F', name: 'Palladium', exchange: 'NY Mercantile', assetClass: 'commodities', currency: 'USD', decimals: 2, color: '#8f8f8f' },
  { symbol: 'CL=F', name: 'Crude Oil WTI', exchange: 'NY Mercantile', assetClass: 'commodities', currency: 'USD', decimals: 2, color: '#1c1c1c' },
  { symbol: 'BZ=F', name: 'Brent Crude Oil', exchange: 'NY Mercantile', assetClass: 'commodities', currency: 'USD', decimals: 2, color: '#3d3d3d' },
  { symbol: 'NG=F', name: 'Natural Gas', exchange: 'NY Mercantile', assetClass: 'commodities', currency: 'USD', decimals: 4, color: '#4fc3f7' },
  { symbol: 'RB=F', name: 'RBOB Gasoline', exchange: 'NY Mercantile', assetClass: 'commodities', currency: 'USD', decimals: 4, color: '#ef6c00' },
  { symbol: 'HO=F', name: 'Heating Oil', exchange: 'NY Mercantile', assetClass: 'commodities', currency: 'USD', decimals: 4, color: '#8d6e63' },
  { symbol: 'ZC=F', name: 'Corn', exchange: 'CBOT', assetClass: 'commodities', currency: 'USX', decimals: 2, color: '#fbc02d' },
  { symbol: 'ZW=F', name: 'Wheat', exchange: 'CBOT', assetClass: 'commodities', currency: 'USX', decimals: 2, color: '#d9a441' },
  { symbol: 'ZS=F', name: 'Soybeans', exchange: 'CBOT', assetClass: 'commodities', currency: 'USX', decimals: 2, color: '#7cb342' },
  { symbol: 'ZM=F', name: 'Soybean Meal', exchange: 'CBOT', assetClass: 'commodities', currency: 'USD', decimals: 2, color: '#9ccc65' },
  { symbol: 'KC=F', name: 'Coffee', exchange: 'ICE Futures', assetClass: 'commodities', currency: 'USX', decimals: 2, color: '#6f4e37' },
  { symbol: 'CT=F', name: 'Cotton', exchange: 'NY Mercantile', assetClass: 'commodities', currency: 'USX', decimals: 2, color: '#eceff1' },
  { symbol: 'CC=F', name: 'Cocoa', exchange: 'ICE Futures', assetClass: 'commodities', currency: 'USD', decimals: 2, color: '#5d4037' },
  { symbol: 'SB=F', name: 'Sugar', exchange: 'ICE Futures', assetClass: 'commodities', currency: 'USX', decimals: 2, color: '#fff8e1' },
  { symbol: 'LE=F', name: 'Live Cattle', exchange: 'CME', assetClass: 'commodities', currency: 'USX', decimals: 3, color: '#a1887f' },
  { symbol: 'HE=F', name: 'Lean Hogs', exchange: 'CME', assetClass: 'commodities', currency: 'USX', decimals: 2, color: '#f8bbd0' },
  { symbol: '^TNX', name: 'US 10 Year Treasury Yield', exchange: 'Cboe Indices', assetClass: 'bonds', currency: 'USD', decimals: 3, color: '#00695c' },
  { symbol: '^TYX', name: 'US 30 Year Treasury Yield', exchange: 'Cboe Indices', assetClass: 'bonds', currency: 'USD', decimals: 3, color: '#00838f' },
  { symbol: '^FVX', name: 'US 5 Year Treasury Yield', exchange: 'Cboe Indices', assetClass: 'bonds', currency: 'USD', decimals: 3, color: '#0097a7' },
  { symbol: '^IRX', name: 'US 13 Week Treasury Yield', exchange: 'Cboe Indices', assetClass: 'bonds', currency: 'USD', decimals: 3, color: '#26a69a' },
  { symbol: 'ZN=F', name: '10 Year T-Note Futures', exchange: 'CBOT', assetClass: 'bonds', currency: 'USD', decimals: 5, color: '#00796b' },
  { symbol: 'ZB=F', name: '30 Year T-Bond Futures', exchange: 'CBOT', assetClass: 'bonds', currency: 'USD', decimals: 5, color: '#00695c' },
  { symbol: 'ZF=F', name: '5 Year T-Note Futures', exchange: 'CBOT', assetClass: 'bonds', currency: 'USD', decimals: 5, color: '#009688' },
  { symbol: 'ZT=F', name: '2 Year T-Note Futures', exchange: 'CBOT', assetClass: 'bonds', currency: 'USD', decimals: 5, color: '#4db6ac' },
  { symbol: 'UB=F', name: 'Ultra T-Bond Futures', exchange: 'CBOT', assetClass: 'bonds', currency: 'USD', decimals: 5, color: '#00564d' },
];

/** Symbol -> declared asset class, for the venue and precision lookups. */
export const YAHOO_SEED_ASSET_CLASS: ReadonlyMap<string, YahooAssetClass> = new Map(
  YAHOO_INSTRUMENT_SEEDS.map((seed) => [seed.symbol, seed.assetClass]),
);

/** Symbol -> display precision cap. */
export const YAHOO_SEED_DECIMALS: ReadonlyMap<string, number> = new Map(
  YAHOO_INSTRUMENT_SEEDS.map((seed) => [seed.symbol, seed.decimals]),
);
