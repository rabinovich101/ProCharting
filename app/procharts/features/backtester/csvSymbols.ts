export interface ImportedCsvSymbol {
  symbol: string;
  name?: string;
  exchange?: string;
}

export interface BacktesterCsvImportResult {
  symbols: ImportedCsvSymbol[];
  dataRows: number;
  duplicateRows: number;
  invalidRows: number;
  overflowRows: number;
}

export const BACKTESTER_CSV_MAX_BYTES = 50 * 1024 * 1024;

const BACKTESTER_CSV_MAX_COLUMNS = 128;
const BACKTESTER_CSV_MAX_DATA_ROWS = 50_000;
const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9^-]{0,29}$/;

const SYMBOL_HEADERS = new Set(['symbol', 'ticker', 'stock symbol', 'ticker symbol']);
const NAME_HEADERS = new Set(['name', 'company', 'company name', 'security name']);
const EXCHANGE_HEADERS = new Set(['exchange', 'market', 'venue']);

const malformedCsvError = (detail: string) =>
  new Error(
    `Could not import the CSV because its syntax is malformed (${detail}). ` +
      'Re-export it as a standard CSV file and try again.',
  );

const visitCsvRows = (csv: string, visit: (row: string[]) => void) => {
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let closedQuote = false;

  const finishField = () => {
    if (row.length >= BACKTESTER_CSV_MAX_COLUMNS) {
      throw new Error(
        `The CSV has more than ${BACKTESTER_CSV_MAX_COLUMNS} columns. Export a smaller scanner table and try again.`,
      );
    }
    row.push(field);
    field = '';
    closedQuote = false;
  };

  const finishRow = () => {
    finishField();
    visit(row);
    row = [];
  };

  const firstIndex = csv.startsWith('\uFEFF') ? 1 : 0;
  for (let index = firstIndex; index < csv.length; index += 1) {
    const character = csv[index]!;

    if (inQuotes) {
      if (character !== '"') {
        field += character;
        continue;
      }

      if (csv[index + 1] === '"') {
        field += '"';
        index += 1;
        continue;
      }

      inQuotes = false;
      closedQuote = true;
      continue;
    }

    if (closedQuote) {
      if (character === ',') {
        finishField();
        continue;
      }
      if (character === '\r' || character === '\n') {
        finishRow();
        if (character === '\r' && csv[index + 1] === '\n') index += 1;
        continue;
      }
      throw malformedCsvError('unexpected text after a closing quote');
    }

    if (character === ',') {
      finishField();
      continue;
    }
    if (character === '\r' || character === '\n') {
      finishRow();
      if (character === '\r' && csv[index + 1] === '\n') index += 1;
      continue;
    }
    if (character === '"') {
      if (field.length > 0) throw malformedCsvError('a quote appears inside an unquoted field');
      inQuotes = true;
      continue;
    }
    field += character;
  }

  if (inQuotes) throw malformedCsvError('a quoted field is not closed');
  if (field.length > 0 || row.length > 0 || closedQuote) {
    finishRow();
  }
};

const isBlankRow = (row: readonly string[]) => row.every((cell) => cell.trim() === '');

const normalizeHeader = (header: string) => header.trim().toLowerCase().replace(/\s+/g, ' ');

const findHeaderIndex = (headers: readonly string[], aliases: ReadonlySet<string>) =>
  headers.findIndex((header) => aliases.has(normalizeHeader(header)));

const optionalCell = (row: readonly string[], index: number) => {
  if (index < 0) return undefined;
  const value = (row[index] ?? '').trim();
  return value || undefined;
};

/** Scanner symbols use TradingView dots; backtest candles use Yahoo dashes. */
const normalizeSymbol = (value: string) => value.trim().toUpperCase().replaceAll('.', '-');

export const parseBacktesterCsvSymbols = (
  csv: string,
  maxSymbols = 500,
): BacktesterCsvImportResult => {
  if (!Number.isInteger(maxSymbols) || maxSymbols < 1) {
    throw new Error('The CSV symbol limit must be a positive whole number.');
  }

  let header: string[] | undefined;
  let symbolIndex = -1;
  let nameIndex = -1;
  let exchangeIndex = -1;
  const symbols: ImportedCsvSymbol[] = [];
  const seen = new Set<string>();
  let dataRows = 0;
  let duplicateRows = 0;
  let invalidRows = 0;
  let overflowRows = 0;

  visitCsvRows(csv, (row) => {
    if (isBlankRow(row)) return;
    if (!header) {
      header = row;
      symbolIndex = findHeaderIndex(header, SYMBOL_HEADERS);
      nameIndex = findHeaderIndex(header, NAME_HEADERS);
      exchangeIndex = findHeaderIndex(header, EXCHANGE_HEADERS);
      return;
    }

    dataRows += 1;
    if (dataRows > BACKTESTER_CSV_MAX_DATA_ROWS) {
      throw new Error(
        `The CSV has more than ${BACKTESTER_CSV_MAX_DATA_ROWS.toLocaleString('en-US')} data rows. Narrow the scanner results and export again.`,
      );
    }
    if (symbolIndex < 0) return;

    const symbol = normalizeSymbol(row[symbolIndex] ?? '');
    if (!SYMBOL_PATTERN.test(symbol)) {
      invalidRows += 1;
      return;
    }
    if (seen.has(symbol)) {
      duplicateRows += 1;
      return;
    }

    seen.add(symbol);
    if (symbols.length >= maxSymbols) {
      overflowRows += 1;
      return;
    }

    const name = optionalCell(row, nameIndex);
    const exchange = optionalCell(row, exchangeIndex);
    symbols.push({
      symbol,
      ...(name ? { name } : {}),
      ...(exchange ? { exchange } : {}),
    });
  });

  if (!header || symbolIndex < 0) {
    throw new Error(
      'The CSV needs a Symbol, Ticker, Stock symbol, or Ticker symbol column in its header row.',
    );
  }

  if (symbols.length === 0) {
    throw new Error(
      'No valid stock symbols were found in the CSV. Use symbols such as AAPL, BRK-B, or ^GSPC.',
    );
  }

  return {
    symbols,
    dataRows,
    duplicateRows,
    invalidRows,
    overflowRows,
  };
};
