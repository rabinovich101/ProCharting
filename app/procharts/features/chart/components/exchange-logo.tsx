const GENERIC_LOGO_PALETTES = [
  { background: '#335cff', foreground: '#ffffff' },
  { background: '#6d3fd6', foreground: '#ffffff' },
  { background: '#00836d', foreground: '#ffffff' },
  { background: '#b23a52', foreground: '#ffffff' },
  { background: '#a45113', foreground: '#ffffff' },
  { background: '#46566a', foreground: '#ffffff' },
] as const;

type ExchangeLogoKind = 'binance' | 'bybit' | 'nasdaq' | 'nyse' | 'generic';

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

  if (kind === 'binance') {
    return (
      <svg
        aria-hidden="true"
        className={className}
        data-exchange-logo={kind}
        focusable="false"
        viewBox="0 0 20 20"
      >
        <rect width="20" height="20" rx="10" fill="#f3ba2f" />
        <path
          fill="#171a1f"
          d="m10 3.15 2.35 2.35L10 7.85 7.65 5.5 10 3.15Zm4.5 4.5L16.85 10l-2.35 2.35L12.15 10l2.35-2.35Zm-9 0L7.85 10 5.5 12.35 3.15 10 5.5 7.65ZM10 8l2 2-2 2-2-2 2-2Zm0 4.15 2.35 2.35L10 16.85 7.65 14.5 10 12.15Z"
        />
      </svg>
    );
  }

  if (kind === 'bybit') {
    return (
      <svg
        aria-hidden="true"
        className={className}
        data-exchange-logo={kind}
        focusable="false"
        viewBox="0 0 20 20"
      >
        <rect width="20" height="20" rx="10" fill="#161a1f" />
        <path
          fill="#ffffff"
          fillRule="evenodd"
          d="M5.2 4.4h5.25c2.35 0 3.75 1.12 3.75 3.02 0 1.04-.48 1.87-1.34 2.38 1.1.5 1.74 1.43 1.74 2.68 0 2.02-1.52 3.12-4.22 3.12H5.2V4.4Zm2.65 2.1v2.35h2.3c.9 0 1.38-.4 1.38-1.18 0-.77-.48-1.17-1.45-1.17H7.85Zm0 4.35v2.65h2.53c1 0 1.5-.45 1.5-1.32 0-.88-.52-1.33-1.55-1.33H7.85Z"
        />
        <path fill="#f7a600" d="M12.25 4.4h2.55l-1.02 3.15h-2.54l1.01-3.15Z" />
      </svg>
    );
  }

  if (kind === 'nasdaq') {
    return (
      <svg
        aria-hidden="true"
        className={className}
        data-exchange-logo={kind}
        focusable="false"
        viewBox="0 0 20 20"
      >
        <rect width="20" height="20" rx="10" fill="#ffffff" />
        <path fill="#1573e6" d="M3.4 12.9 6.9 4.5h3.05L6.45 12.9H3.4Z" />
        <path fill="#00a9ce" d="M7.05 15.5 11.6 4.5h3.05L10.1 15.5H7.05Z" />
        <path fill="#1573e6" d="m11.25 15.5 3.5-8.4h1.85l-3.5 8.4h-1.85Z" />
      </svg>
    );
  }

  if (kind === 'nyse') {
    return (
      <svg
        aria-hidden="true"
        className={className}
        data-exchange-logo={kind}
        focusable="false"
        viewBox="0 0 20 20"
      >
        <rect width="20" height="20" rx="10" fill="#006eb6" />
        <path
          d="M4.5 6.3v7.4M7.25 4.9v10.2M10 4v12M12.75 4.9v10.2M15.5 6.3v7.4"
          fill="none"
          stroke="#ffffff"
          strokeLinecap="round"
          strokeWidth="1.45"
        />
      </svg>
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
