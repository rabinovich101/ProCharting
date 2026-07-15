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
