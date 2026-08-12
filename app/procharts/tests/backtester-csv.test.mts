import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseBacktesterCsvSymbols } from '../features/backtester/csvSymbols.ts';

test('imports the scanner CSV format exactly, including its BOM and CRLF rows', () => {
  const result = parseBacktesterCsvSymbols(
    '\uFEFF"Symbol","Name","Price","Change (1D)"\r\n' +
      '"AAPL","Apple Inc.","221.47 USD","+1.20%"\r\n' +
      '"msft","Microsoft Corporation","402.13 USD","-0.31%"\r\n',
  );

  assert.deepEqual(result, {
    symbols: [
      { symbol: 'AAPL', name: 'Apple Inc.' },
      { symbol: 'MSFT', name: 'Microsoft Corporation' },
    ],
    dataRows: 2,
    duplicateRows: 0,
    invalidRows: 0,
    overflowRows: 0,
  });
});

test('recognizes every symbol heading alias without case or whitespace sensitivity', () => {
  for (const heading of ['Symbol', 'Ticker', 'Stock symbol', 'Ticker symbol']) {
    const spacedHeading = `  ${heading.toUpperCase().replace(' ', '   ')}  `;
    const result = parseBacktesterCsvSymbols(`${spacedHeading}\n aapl `);
    assert.deepEqual(result.symbols, [{ symbol: 'AAPL' }], heading);
  }
});

test('maps all optional name and exchange heading aliases', () => {
  const aliases = [
    ['Name', 'Exchange'],
    ['Company', 'Market'],
    ['Company name', 'Venue'],
    ['Security name', 'Exchange'],
  ];

  for (const [nameHeading, exchangeHeading] of aliases) {
    const result = parseBacktesterCsvSymbols(
      `Ticker,${nameHeading},${exchangeHeading}\n nvda , NVIDIA Corporation , NASDAQ `,
    );
    assert.deepEqual(
      result.symbols,
      [{ symbol: 'NVDA', name: 'NVIDIA Corporation', exchange: 'NASDAQ' }],
      `${nameHeading}/${exchangeHeading}`,
    );
  }
});

test('parses quoted commas, embedded newlines, and doubled quotes', () => {
  const result = parseBacktesterCsvSymbols(
    'Symbol,Company name,Venue\r\n' + '"BRK.B","Berkshire, ""Class\r\nA""","NYSE"\r\n',
  );

  assert.deepEqual(result.symbols, [
    { symbol: 'BRK-B', name: 'Berkshire, "Class\r\nA"', exchange: 'NYSE' },
  ]);
  assert.equal(result.dataRows, 1);
});

test('ignores fully blank rows and counts invalid nonblank rows', () => {
  const result = parseBacktesterCsvSymbols(
    'Symbol,Name\r\n\r\n   ,   \r\nAAPL,Apple\r\nBAD SYMBOL,Invalid\r\n?,Invalid\r\n',
  );

  assert.deepEqual(result.symbols, [{ symbol: 'AAPL', name: 'Apple' }]);
  assert.equal(result.dataRows, 3);
  assert.equal(result.invalidRows, 2);
});

test('deduplicates normalized symbols in file order and keeps first-row metadata', () => {
  const result = parseBacktesterCsvSymbols(
    'Symbol,Name,Exchange\n' +
      'AAPL,Apple Inc.,NASDAQ\n' +
      ' aapl ,Later name,NYSE\n' +
      'BRK.B,Berkshire Hathaway,NYSE\n' +
      'BRK-B,Duplicate class share,NYSE\n' +
      'AAPL,Third name,CBOE',
  );

  assert.deepEqual(result.symbols, [
    { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ' },
    { symbol: 'BRK-B', name: 'Berkshire Hathaway', exchange: 'NYSE' },
  ]);
  assert.equal(result.duplicateRows, 3);
});

test('rejects a CSV without a recognized symbol header', () => {
  assert.throws(
    () => parseBacktesterCsvSymbols('Code,Name\nAAPL,Apple Inc.'),
    /needs a Symbol, Ticker, Stock symbol, or Ticker symbol column/,
  );
});

test('rejects malformed quoted CSV with recovery guidance', () => {
  assert.throws(
    () => parseBacktesterCsvSymbols('Symbol,Name\nAAPL,"Apple Inc.'),
    /syntax is malformed.*Re-export it as a standard CSV/s,
  );
  assert.throws(
    () => parseBacktesterCsvSymbols('Symbol\n"AAPL"unexpected'),
    /unexpected text after a closing quote/,
  );
});

test('rejects a CSV that contains no valid stock symbols', () => {
  assert.throws(
    () => parseBacktesterCsvSymbols('Ticker\nBAD SYMBOL\n?\n'),
    /No valid stock symbols were found/,
  );
});

test('caps valid unique symbols and counts remaining unique rows as overflow', () => {
  const result = parseBacktesterCsvSymbols('Symbol\nAAPL\nMSFT\nNVDA\n msft \nGOOG\nNVDA\n', 2);

  assert.deepEqual(result.symbols, [{ symbol: 'AAPL' }, { symbol: 'MSFT' }]);
  assert.equal(result.dataRows, 6);
  assert.equal(result.duplicateRows, 2);
  assert.equal(result.invalidRows, 0);
  assert.equal(result.overflowRows, 2);
});

test('rejects CSV shapes larger than the scanner export contract', () => {
  const tooManyColumns = Array.from({ length: 129 }, (_, index) => `Column ${index}`).join(',');
  assert.throws(
    () => parseBacktesterCsvSymbols(tooManyColumns),
    /more than 128 columns.*Export a smaller scanner table/,
  );

  const tooManyRows = `Symbol\n${Array.from({ length: 50_001 }, () => 'AAPL').join('\n')}`;
  assert.throws(
    () => parseBacktesterCsvSymbols(tooManyRows),
    /more than 50,000 data rows.*Narrow the scanner results/,
  );
});
