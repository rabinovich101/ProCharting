import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^-]{0,29}$/;
const HEADER_PATTERN = /^# US-listed symbols \(Yahoo-normalized\), (\d+) total$/;

export interface BacktestUniverseSymbol {
  symbol: string;
  // The current bundled NASDAQ Trader derivative contains symbols only. Keep
  // these fields in the API contract so richer catalog metadata can be added
  // without changing clients.
  name: string;
  exchange: string;
}

export interface BacktestUniversePage {
  version: string;
  hash: string;
  total: number;
  filteredTotal: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  symbols: BacktestUniverseSymbol[];
}

export interface BacktestUniverseCatalog {
  version: string;
  hash: string;
  symbols: readonly BacktestUniverseSymbol[];
  search(query: string, offset: number, limit: number): BacktestUniversePage;
}

const defaultUniversePath = fileURLToPath(new URL('../symbols/us-stocks.txt', import.meta.url));

export const parseBacktestUniverse = (contents: string): BacktestUniverseCatalog => {
  const lines = contents.split(/\r?\n/);
  const header = lines.find((line) => line.trim().length > 0)?.trim() ?? '';
  const declaredCount = Number(HEADER_PATTERN.exec(header)?.[1] ?? Number.NaN);
  if (!Number.isInteger(declaredCount) || declaredCount <= 0) {
    throw new Error('Backtest universe is missing its validated count header.');
  }

  const seen = new Set<string>();
  const symbols: BacktestUniverseSymbol[] = [];
  for (const line of lines) {
    const symbol = line.trim().toUpperCase();
    if (!symbol || symbol.startsWith('#')) continue;
    if (!SYMBOL_PATTERN.test(symbol)) {
      throw new Error(`Backtest universe contains an invalid symbol: ${symbol}.`);
    }
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    symbols.push({ symbol, name: symbol, exchange: 'US' });
  }

  if (symbols.length !== declaredCount) {
    throw new Error(
      `Backtest universe declared ${declaredCount} symbols but contains ${symbols.length}.`,
    );
  }

  const hash = createHash('sha256').update(contents).digest('hex');
  const version = `us-${hash.slice(0, 16)}`;

  return {
    version,
    hash,
    symbols,
    search(query, offset, limit): BacktestUniversePage {
      const normalizedQuery = query.trim().toUpperCase();
      const filtered = normalizedQuery
        ? symbols.filter((entry) => entry.symbol.includes(normalizedQuery))
        : symbols;
      const page = filtered.slice(offset, offset + limit);
      const nextOffset = offset + page.length < filtered.length ? offset + page.length : null;
      return {
        version,
        hash,
        total: symbols.length,
        filteredTotal: filtered.length,
        offset,
        limit,
        nextOffset,
        symbols: page,
      };
    },
  };
};

export const loadBacktestUniverse = (
  path = process.env.BACKTEST_UNIVERSE_FILE?.trim() || defaultUniversePath,
): BacktestUniverseCatalog => parseBacktestUniverse(readFileSync(path, 'utf8'));
