export interface ExpressionCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SymbolExpressionLeg {
  exchange: string;
  rawSymbol: string;
  symbol: string;
  display: string;
}

export interface SymbolExpression {
  operator: '/';
  symbol: string;
  display: string;
  left: SymbolExpressionLeg;
  right: SymbolExpressionLeg;
}

const EXCHANGE_TO_INTERNAL_PREFIX: Record<string, string> = {
  BINANCE: '',
  BYBIT: 'BYBIT:',
  BINANCE_FUTURES: 'BINANCE_FUTURES:',
  BINANCE_COINM: 'BINANCE_COINM:',
  BYBIT_FUTURES: 'BYBIT_FUTURES:',
  BYBIT_INVERSE: 'BYBIT_INVERSE:',
  STOCK: 'STOCK:',
};

const INTERNAL_PREFIX_TO_EXCHANGE: Array<{ prefix: string; exchange: string }> = [
  { prefix: 'BINANCE_FUTURES:', exchange: 'BINANCE_FUTURES' },
  { prefix: 'BINANCE_COINM:', exchange: 'BINANCE_COINM' },
  { prefix: 'BYBIT_FUTURES:', exchange: 'BYBIT_FUTURES' },
  { prefix: 'BYBIT_INVERSE:', exchange: 'BYBIT_INVERSE' },
  { prefix: 'BYBIT:', exchange: 'BYBIT' },
  { prefix: 'STOCK:', exchange: 'STOCK' },
];

const LEG_PATTERN = /^([A-Z][A-Z0-9_]*):([A-Z0-9._-]{2,40})$/;
const UNPREFIXED_SYMBOL_PATTERN = /^[A-Z0-9._-]{3,40}$/;
const STOCK_SYMBOL_PATTERN = /^[A-Z]{1,5}(?:\.[A-Z])?$/;
const STOCK_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'BATS', 'OTC', 'OTCMKTS']);
const COMMON_CRYPTO_ASSETS = new Set([
  'AAVE',
  'ADA',
  'APT',
  'ARB',
  'ATOM',
  'AVAX',
  'BCH',
  'BNB',
  'BONK',
  'BTC',
  'DOGE',
  'DOT',
  'ETC',
  'ETH',
  'FIL',
  'HBAR',
  'ICP',
  'INJ',
  'LINK',
  'LTC',
  'NEAR',
  'OP',
  'PEPE',
  'RENDER',
  'SHIB',
  'SOL',
  'SUI',
  'TON',
  'TRX',
  'UNI',
  'WIF',
  'XLM',
  'XRP',
]);
const QUOTED_CRYPTO_SYMBOL_PATTERN =
  /^[A-Z0-9]{2,30}(?:USDT|USDC|FDUSD|BUSD|BTC|ETH|BNB|TRY|EUR)$/;

const normalizeInput = (value: string) => value.trim().toUpperCase().replace(/\s+/g, '');

const parseExpressionLeg = (value: string): SymbolExpressionLeg | null => {
  for (const { prefix, exchange } of INTERNAL_PREFIX_TO_EXCHANGE) {
    if (value.startsWith(prefix)) {
      const rawSymbol = value.slice(prefix.length);
      if (!UNPREFIXED_SYMBOL_PATTERN.test(rawSymbol)) return null;
      return {
        exchange,
        rawSymbol,
        symbol: `${prefix}${rawSymbol}`,
        display: `${exchange}:${rawSymbol}`,
      };
    }
  }

  const prefixedMatch = value.match(LEG_PATTERN);
  if (prefixedMatch) {
    const [, exchange, rawSymbol] = prefixedMatch;
    if (STOCK_EXCHANGES.has(exchange)) {
      return {
        exchange,
        rawSymbol,
        symbol: `STOCK:${rawSymbol}`,
        display: `${exchange}:${rawSymbol}`,
      };
    }

    const internalPrefix = EXCHANGE_TO_INTERNAL_PREFIX[exchange];
    if (internalPrefix === undefined) return null;
    return {
      exchange,
      rawSymbol,
      symbol: `${internalPrefix}${rawSymbol}`,
      display: `${exchange}:${rawSymbol}`,
    };
  }

  if (UNPREFIXED_SYMBOL_PATTERN.test(value)) {
    if (QUOTED_CRYPTO_SYMBOL_PATTERN.test(value)) {
      return {
        exchange: 'BINANCE',
        rawSymbol: value,
        symbol: value,
        display: `BINANCE:${value}`,
      };
    }

    if (COMMON_CRYPTO_ASSETS.has(value)) {
      const symbol = `${value}USDT`;
      return {
        exchange: 'BINANCE',
        rawSymbol: symbol,
        symbol,
        display: `BINANCE:${symbol}`,
      };
    }

    if (STOCK_SYMBOL_PATTERN.test(value)) {
      return {
        exchange: 'STOCK',
        rawSymbol: value,
        symbol: `STOCK:${value}`,
        display: `STOCK:${value}`,
      };
    }

    return {
      exchange: 'BINANCE',
      rawSymbol: value,
      symbol: value,
      display: `BINANCE:${value}`,
    };
  }

  return null;
};

export const parseSymbolExpression = (value: string): SymbolExpression | null => {
  const normalized = normalizeInput(value);
  if (!normalized.includes('/')) return null;

  const parts = normalized.split('/');
  if (parts.length !== 2 || parts.some((part) => part.length === 0)) return null;

  const left = parseExpressionLeg(parts[0]!);
  const right = parseExpressionLeg(parts[1]!);
  if (!left || !right) return null;

  const display = `${left.display}/${right.display}`;
  return {
    operator: '/',
    symbol: display,
    display,
    left,
    right,
  };
};

export const isSymbolExpression = (value: string) => parseSymbolExpression(value) !== null;

const divide = (numerator: number, denominator: number) => {
  if (denominator === 0) return null;
  const value = numerator / denominator;
  return Number.isFinite(value) ? value : null;
};

export interface RatioCandleOptions {
  matchBy?: 'time' | 'utc-date';
}

const getCandleMatchKey = (candle: ExpressionCandle, matchBy: RatioCandleOptions['matchBy']) =>
  matchBy === 'utc-date' ? new Date(candle.time).toISOString().slice(0, 10) : String(candle.time);

export const buildRatioCandles = (
  numeratorCandles: readonly ExpressionCandle[],
  denominatorCandles: readonly ExpressionCandle[],
  options: RatioCandleOptions = {}
): ExpressionCandle[] => {
  const matchBy = options.matchBy ?? 'time';
  const denominatorByTime = new Map(
    denominatorCandles.map((candle) => [getCandleMatchKey(candle, matchBy), candle])
  );
  const ratioCandles: ExpressionCandle[] = [];

  for (const numerator of numeratorCandles) {
    const denominator = denominatorByTime.get(getCandleMatchKey(numerator, matchBy));
    if (!denominator) continue;

    const open = divide(numerator.open, denominator.open);
    const close = divide(numerator.close, denominator.close);
    const highCandidate = divide(numerator.high, denominator.high);
    const lowCandidate = divide(numerator.low, denominator.low);
    if (open === null || close === null || highCandidate === null || lowCandidate === null) continue;

    ratioCandles.push({
      time: numerator.time,
      open,
      high: Math.max(open, close, highCandidate, lowCandidate),
      low: Math.min(open, close, highCandidate, lowCandidate),
      close,
      volume: 0,
    });
  }

  return ratioCandles;
};
