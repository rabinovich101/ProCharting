const GENERIC_LOGO_PALETTES = [
  { background: '#335cff', foreground: '#ffffff' },
  { background: '#6d3fd6', foreground: '#ffffff' },
  { background: '#00836d', foreground: '#ffffff' },
  { background: '#b23a52', foreground: '#ffffff' },
  { background: '#a45113', foreground: '#ffffff' },
  { background: '#46566a', foreground: '#ffffff' },
] as const;

const EXCHANGE_LOGO_ASSET_URLS = {
  binance: '/exchanges/binance.svg',
  bybit: '/exchanges/bybit.svg',
  nasdaq: '/exchanges/nasdaq.svg',
  nyse: '/exchanges/nyse.svg',
} as const;

type BrandedExchangeLogoKind = keyof typeof EXCHANGE_LOGO_ASSET_URLS;
type ExchangeLogoKind = BrandedExchangeLogoKind | 'generic';

interface ExchangeLogoProps {
  exchange: string;
  className?: string;
}

const normalizeExchange = (exchange: string) =>
  exchange
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

export const getExchangeLogoKind = (exchange: string): ExchangeLogoKind => {
  const normalized = normalizeExchange(exchange);

  if (normalized.includes('binance')) return 'binance';
  if (normalized.includes('bybit')) return 'bybit';
  if (normalized.includes('nasdaq')) return 'nasdaq';
  if (normalized.startsWith('nyse') || normalized.includes('new york stock exchange'))
    return 'nyse';

  return 'generic';
};

export const getExchangeMonogram = (exchange: string) => {
  const words = exchange
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .match(/[A-Z0-9]+/g);

  if (!words?.length) return 'EX';
  if (words.length === 1) return words[0]!.slice(0, 2);

  return `${words[0]![0]}${words[1]![0]}`;
};

const getGenericPalette = (exchange: string) => {
  const hash = Array.from(normalizeExchange(exchange)).reduce(
    (value, character) => (value * 31 + character.charCodeAt(0)) >>> 0,
    0,
  );

  return GENERIC_LOGO_PALETTES[hash % GENERIC_LOGO_PALETTES.length]!;
};

export function ExchangeLogo({ exchange, className }: ExchangeLogoProps) {
  const kind = getExchangeLogoKind(exchange);

  if (kind !== 'generic') {
    return (
      <img
        alt=""
        aria-hidden="true"
        className={className}
        data-exchange-logo={kind}
        decoding="async"
        draggable={false}
        src={EXCHANGE_LOGO_ASSET_URLS[kind]}
      />
    );
  }

  const palette = getGenericPalette(exchange);

  return (
    <svg
      aria-hidden="true"
      className={className}
      data-exchange-logo={kind}
      focusable="false"
      viewBox="0 0 20 20"
    >
      <rect width="20" height="20" rx="10" fill={palette.background} />
      <text
        x="10"
        y="10.4"
        dominantBaseline="middle"
        fill={palette.foreground}
        fontFamily="Arial, sans-serif"
        fontSize="6.25"
        fontWeight="700"
        letterSpacing="-0.3"
        textAnchor="middle"
      >
        {getExchangeMonogram(exchange)}
      </text>
    </svg>
  );
}
