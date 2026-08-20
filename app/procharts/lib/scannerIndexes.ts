export interface ScannerIndexDefinition {
  readonly id: string;
  readonly symbol: string;
  readonly label: string;
  readonly logoUrl?: string;
}

// Genuine TradingView index marks are vendored under `public/scanner-indexes` so the
// selector does not flash or lose its logos when the upstream asset host is slow.
export const SCANNER_INDEXES = [
  {
    id: 'SP:SPX',
    symbol: 'SPX',
    label: 'S&P 500',
    logoUrl: '/scanner-indexes/s-and-p-500.svg',
  },
  {
    id: 'NASDAQ:NDX',
    symbol: 'NDX',
    label: 'NASDAQ 100',
    logoUrl: '/scanner-indexes/nasdaq-100.svg',
  },
  {
    id: 'DJ:DJI',
    symbol: 'DJI',
    label: 'Dow Jones Industrial Average',
    logoUrl: '/scanner-indexes/dow-30.svg',
  },
  {
    id: 'NASDAQ:IXIC',
    symbol: 'IXIC',
    label: 'NASDAQ Composite',
    logoUrl: '/scanner-indexes/nasdaq-composite.svg',
  },
  {
    id: 'TVC:RUT',
    symbol: 'RUT',
    label: 'Russell 2000',
    logoUrl: '/scanner-indexes/russell-2000.svg',
  },
  {
    id: 'DJ:DJT',
    symbol: 'DJT',
    label: 'Dow Jones Transportation Average',
    logoUrl: '/scanner-indexes/dow-jones-transportation.svg',
  },
  {
    id: 'NASDAQ:SOX',
    symbol: 'SOX',
    label: 'PHLX Semiconductor Sector',
    logoUrl: '/scanner-indexes/philadelphia-semiconductor.svg',
  },
  {
    id: 'NASDAQ:XAU',
    symbol: 'XAU',
    label: 'PHLX Gold/Silver Sector',
    logoUrl: '/scanner-indexes/silver.svg',
  },
  {
    id: 'NASDAQ:HGX',
    symbol: 'HGX',
    label: 'PHLX Housing Sector',
    logoUrl: '/scanner-indexes/real-estate.svg',
  },
  {
    id: 'NASDAQ:OSX',
    symbol: 'OSX',
    label: 'PHLX Oil Service Sector',
    logoUrl: '/scanner-indexes/crude-oil.svg',
  },
  {
    id: 'NASDAQ:UTY',
    symbol: 'UTY',
    label: 'PHLX Utilities Sector',
    logoUrl: '/scanner-indexes/utilities.svg',
  },
  { id: 'CBOE:SPESG', symbol: 'SPESG', label: 'S&P 500 ESG' },
  {
    id: 'NASDAQ:NQUSLG',
    symbol: 'NQUSLG',
    label: 'Nasdaq US Large Cap Growth',
  },
  {
    id: 'NASDAQ:NQUSMG',
    symbol: 'NQUSMG',
    label: 'Nasdaq US Mid Cap Growth',
  },
  {
    id: 'NASDAQ:NQUSSG',
    symbol: 'NQUSSG',
    label: 'Nasdaq US Small Cap Growth',
  },
  { id: 'NASDAQ:BANK', symbol: 'BANK', label: 'NASDAQ Bank' },
  { id: 'NASDAQ:NBI', symbol: 'NBI', label: 'NASDAQ Biotechnology' },
  {
    id: 'NASDAQ:TRAN',
    symbol: 'TRAN',
    label: 'NASDAQ Transportation',
  },
  { id: 'NASDAQ:IXCO', symbol: 'IXCO', label: 'NASDAQ Computer' },
  {
    id: 'NASDAQ:IXTC',
    symbol: 'IXTC',
    label: 'NASDAQ Telecommunications',
  },
  { id: 'NASDAQ:INSR', symbol: 'INSR', label: 'NASDAQ Insurance' },
  { id: 'NASDAQ:INDS', symbol: 'INDS', label: 'NASDAQ Industrials' },
  {
    id: 'NASDAQ:OFIN',
    symbol: 'OFIN',
    label: 'NASDAQ Real Estate and Other Financial Services',
  },
  {
    id: 'NASDAQ:NQUSB451020',
    symbol: 'NQUSB451020',
    label: 'NASDAQ US Benchmark Food Producers',
  },
  {
    id: 'NASDAQ:CELS',
    symbol: 'CELS',
    label: 'NASDAQ Clean Edge Green Energy',
    logoUrl: '/scanner-indexes/energy.svg',
  },
  {
    id: 'NASDAQ:NDXT',
    symbol: 'NDXT',
    label: 'NASDAQ-100 Technology Sector',
    logoUrl: '/scanner-indexes/us.svg',
  },
  {
    id: 'NASDAQ:HXC',
    symbol: 'HXC',
    label: 'NASDAQ Golden Dragon China',
  },
  {
    id: 'NASDAQ:NCX',
    symbol: 'NCX',
    label: 'NASDAQ Innovators Completion Cap',
  },
  {
    id: 'NASDAQ:KFTX',
    symbol: 'KFTX',
    label: 'KBW NASDAQ Financial Technology',
  },
  { id: 'NASDAQ:BKX', symbol: 'BKX', label: 'KBW NASDAQ Bank' },
  {
    id: 'NASDAQ:CPQ',
    symbol: 'CPQ',
    label: 'ISE CTA Cloud Computing',
  },
  {
    id: 'NASDAQ:NYMETA',
    symbol: 'NYMETA',
    label: 'NASDAQ CB Insights Metaverse US',
  },
  {
    id: 'TVC:RUA',
    symbol: 'RUA',
    label: 'Russell 3000',
    logoUrl: '/scanner-indexes/us.svg',
  },
  {
    id: 'DJ:DJU',
    symbol: 'DJU',
    label: 'Dow Jones Utility Average',
    logoUrl: '/scanner-indexes/utilities.svg',
  },
  {
    id: 'DJ:DJA',
    symbol: 'DJA',
    label: 'Dow Jones Composite Average',
    logoUrl: '/scanner-indexes/dow-jones-composite.svg',
  },
  {
    id: 'TVC:RUI',
    symbol: 'RUI',
    label: 'Russell 1000',
    logoUrl: '/scanner-indexes/russell-1000.svg',
  },
  {
    id: 'CBOEFTSE:MRUT',
    symbol: 'MRUT',
    label: 'Mini-Russell 2000',
    logoUrl: '/scanner-indexes/russell-2000.svg',
  },
  { id: 'STOXX:SXW1E', symbol: 'SXW1E', label: 'STOXX Global 1800' },
  {
    id: 'STOXX:SXA1E',
    symbol: 'SXA1E',
    label: 'STOXX North America 600',
  },
  {
    id: 'STOXX:EDE15BP',
    symbol: 'EDE15BP',
    label: 'STOXX Emerging Markets 1500',
  },
  { id: 'STOXX:SX50UL', symbol: 'SX50UL', label: 'STOXX USA 500' },
  {
    id: 'STOXX:SXW9E',
    symbol: 'SXW9E',
    label: 'STOXX Global 1800 ex Asia/Pacific',
  },
  {
    id: 'STOXX:SXW8E',
    symbol: 'SXW8E',
    label: 'STOXX Global 1800 ex Europe',
  },
  { id: 'STOXX:SX150P', symbol: 'SX150P', label: 'STOXX Global 150' },
  {
    id: 'STOXX:SX5AP',
    symbol: 'SX5AP',
    label: 'STOXX North America 50',
  },
  {
    id: 'STOXX:SXAMBCP',
    symbol: 'SXAMBCP',
    label: 'STOXX Americas 100',
  },
  { id: 'STOXX:SXGBCP', symbol: 'SXGBCP', label: 'STOXX Global 200' },
  {
    id: 'STOXX:EDD15P',
    symbol: 'EDD15P',
    label: 'STOXX Developed Markets 150',
  },
  {
    id: 'STOXX:EDD24BP',
    symbol: 'EDD24BP',
    label: 'STOXX Developed Markets 2400',
  },
  { id: 'STOXX:SX50UP', symbol: 'SX50UP', label: 'STOXX USA 500' },
] as const satisfies readonly ScannerIndexDefinition[];

export type ScannerIndexId = (typeof SCANNER_INDEXES)[number]['id'];

const SCANNER_INDEX_IDS: ReadonlySet<string> = new Set(SCANNER_INDEXES.map(({ id }) => id));

export function isScannerIndexId(value: unknown): value is ScannerIndexId {
  return typeof value === 'string' && SCANNER_INDEX_IDS.has(value);
}
