import assert from 'node:assert/strict';
import { parseYahooSearchResults } from '../app/api/stocks/_lib';

const results = parseYahooSearchResults({
  quotes: [
    { symbol: '^GSPC', quoteType: 'INDEX', shortname: 'S&P 500', exchDisp: 'SNP' },
    { symbol: 'AAPL', quoteType: 'EQUITY', shortname: 'Apple Inc.', exchDisp: 'NASDAQ' },
    { symbol: '^INVALID/INDEX', quoteType: 'INDEX', shortname: 'Rejected' },
  ],
});

assert.deepEqual(results, [
  { symbol: '^GSPC', name: 'S&P 500', exchange: 'SNP', kind: 'index' },
  { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', kind: 'stock' },
]);

console.log('Yahoo index search parsing passed');
