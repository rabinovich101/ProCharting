import assert from 'node:assert/strict';
import test from 'node:test';

import { formatChartDocumentTitle } from '../features/chart/lib/document-title.ts';

test('formats rising and falling chart titles with normalized tickers', () => {
  assert.equal(
    formatChartDocumentTitle({
      symbol: 'STOCK:AAPL',
      price: 233.41,
      changePercent: 1.237,
    }),
    'AAPL 233.41 ▲ +1.24% | ProCharting',
  );
  assert.equal(
    formatChartDocumentTitle({
      symbol: 'STOCK:NVDA',
      price: 211.105,
      changePercent: -0.876,
    }),
    'NVDA 211.11 ▼ -0.88% | ProCharting',
  );
});

test('preserves crypto precision and renders a neutral rounded move', () => {
  assert.equal(
    formatChartDocumentTitle({
      symbol: 'BYBIT:XRPUSDT',
      price: 1.0802,
      changePercent: -0.004,
    }),
    'XRPUSDT 1.0802 • 0.00% | ProCharting',
  );
});

test('falls back cleanly while price or daily quote data is unavailable', () => {
  assert.equal(
    formatChartDocumentTitle({
      symbol: 'BINANCE_FUTURES:BTCUSDT',
      price: null,
      changePercent: null,
    }),
    'BTCUSDT | ProCharting',
  );
  assert.equal(
    formatChartDocumentTitle({
      symbol: 'BINANCE_FUTURES:BTCUSDT',
      price: 64_250.125,
      changePercent: undefined,
    }),
    'BTCUSDT 64,250.13 | ProCharting',
  );
});
