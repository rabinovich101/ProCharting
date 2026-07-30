import assert from 'node:assert/strict';
import { buildRatioCandles, parseSymbolExpression } from '../lib/symbolExpressions.ts';

const expression = parseSymbolExpression(' binance:ethusdt / binance:solusdt ');
assert.ok(expression);
assert.equal(expression.symbol, 'BINANCE:ETHUSDT/BINANCE:SOLUSDT');
assert.equal(expression.display, 'BINANCE:ETHUSDT/BINANCE:SOLUSDT');
assert.equal(expression.left.symbol, 'ETHUSDT');
assert.equal(expression.right.symbol, 'SOLUSDT');

const bybitExpression = parseSymbolExpression('BYBIT:BTCUSDT/BINANCE:ETHUSDT');
assert.ok(bybitExpression);
assert.equal(bybitExpression.left.symbol, 'BYBIT:BTCUSDT');
assert.equal(bybitExpression.right.symbol, 'ETHUSDT');

const unprefixedExpression = parseSymbolExpression('ETHUSDT/SOLUSDT');
assert.ok(unprefixedExpression);
assert.equal(unprefixedExpression.symbol, 'BINANCE:ETHUSDT/BINANCE:SOLUSDT');

const cryptoStockExpression = parseSymbolExpression('BTC/AAPL');
assert.ok(cryptoStockExpression);
assert.equal(cryptoStockExpression.symbol, 'BINANCE:BTCUSDT/STOCK:AAPL');
assert.equal(cryptoStockExpression.left.symbol, 'BTCUSDT');
assert.equal(cryptoStockExpression.right.symbol, 'STOCK:AAPL');

const explicitStockExpression = parseSymbolExpression('BINANCE:BTCUSDT/NASDAQ:AAPL');
assert.ok(explicitStockExpression);
assert.equal(explicitStockExpression.symbol, 'BINANCE:BTCUSDT/NASDAQ:AAPL');
assert.equal(explicitStockExpression.right.symbol, 'STOCK:AAPL');

const internalStockExpression = parseSymbolExpression('STOCK:AAPL/BINANCE:BTCUSDT');
assert.ok(internalStockExpression);
assert.equal(internalStockExpression.left.symbol, 'STOCK:AAPL');
assert.equal(internalStockExpression.right.symbol, 'BTCUSDT');

const shortStockExpression = parseSymbolExpression('MU/SKHY');
assert.ok(shortStockExpression);
assert.equal(shortStockExpression.symbol, 'STOCK:MU/STOCK:SKHY');
assert.equal(shortStockExpression.left.symbol, 'STOCK:MU');
assert.equal(shortStockExpression.right.symbol, 'STOCK:SKHY');

const singleCharExpression = parseSymbolExpression('F/T');
assert.ok(singleCharExpression);
assert.equal(singleCharExpression.symbol, 'STOCK:F/STOCK:T');

const prefixedSingleCharExpression = parseSymbolExpression('NASDAQ:F/NYSE:MU');
assert.ok(prefixedSingleCharExpression);
assert.equal(prefixedSingleCharExpression.left.symbol, 'STOCK:F');
assert.equal(prefixedSingleCharExpression.right.symbol, 'STOCK:MU');

const twoCharStockCryptoExpression = parseSymbolExpression('MU/BTC');
assert.ok(twoCharStockCryptoExpression);
assert.equal(twoCharStockCryptoExpression.symbol, 'STOCK:MU/BINANCE:BTCUSDT');
assert.equal(twoCharStockCryptoExpression.left.symbol, 'STOCK:MU');
assert.equal(twoCharStockCryptoExpression.right.symbol, 'BTCUSDT');

const indexExpression = parseSymbolExpression('INDEX:^GSPC/BTC');
assert.ok(indexExpression);
assert.equal(indexExpression.left.symbol, 'INDEX:^GSPC');
assert.equal(indexExpression.right.symbol, 'BTCUSDT');

const bareIndexExpression = parseSymbolExpression('^GSPC/AAPL');
assert.ok(bareIndexExpression);
assert.equal(bareIndexExpression.left.symbol, 'INDEX:^GSPC');
assert.equal(bareIndexExpression.right.symbol, 'STOCK:AAPL');

assert.equal(parseSymbolExpression('ETHUSDT'), null);
assert.equal(parseSymbolExpression('UNSUPPORTED:ETHUSDT/BINANCE:SOLUSDT'), null);
assert.equal(parseSymbolExpression('BINANCE:ETHUSDT/BINANCE:SOLUSDT/BINANCE:BTCUSDT'), null);

const ratioCandles = buildRatioCandles(
  [
    { time: 1000, open: 10, high: 20, low: 8, close: 12, volume: 100 },
    { time: 2000, open: 20, high: 30, low: 18, close: 24, volume: 200 },
    { time: 3000, open: 20, high: 24, low: 18, close: 22, volume: 300 },
  ],
  [
    { time: 1000, open: 5, high: 8, low: 4, close: 6, volume: 10 },
    { time: 3000, open: 0, high: 8, low: 4, close: 6, volume: 10 },
  ]
);

assert.deepEqual(ratioCandles, [
  {
    time: 1000,
    open: 2,
    high: 2.5,
    low: 2,
    close: 2,
    volume: 0,
  },
]);

const dateMatchedRatioCandles = buildRatioCandles(
  [{ time: Date.UTC(2026, 6, 10, 0, 0), open: 100, high: 110, low: 90, close: 105, volume: 100 }],
  [{ time: Date.UTC(2026, 6, 10, 13, 30), open: 10, high: 11, low: 9, close: 10, volume: 50 }],
  { matchBy: 'utc-date' }
);

assert.deepEqual(dateMatchedRatioCandles, [
  {
    time: Date.UTC(2026, 6, 10, 0, 0),
    open: 10,
    high: 10.5,
    low: 10,
    close: 10.5,
    volume: 0,
  },
]);

// Forward-fill: intraday stock bars offset from crypto bars (:30 vs :00) still match,
// and bars separated by more than maxGapMs are skipped (weekend/holiday gaps).
const forwardFilledRatioCandles = buildRatioCandles(
  [
    { time: 3_600_000, open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { time: 7_200_000, open: 11, high: 13, low: 10, close: 12, volume: 100 },
    { time: 86_400_000, open: 12, high: 14, low: 11, close: 13, volume: 100 },
  ],
  [
    { time: 1_800_000, open: 5, high: 6, low: 4, close: 5, volume: 10 },
    { time: 5_400_000, open: 6, high: 7, low: 5, close: 6, volume: 10 },
  ],
  { matchBy: 'forward-fill', maxGapMs: 3_600_000 }
);

assert.deepEqual(forwardFilledRatioCandles, [
  { time: 3_600_000, open: 2, high: 2.25, low: 2, close: 2.2, volume: 0 },
  { time: 7_200_000, open: 11 / 6, high: 2, low: 11 / 6, close: 2, volume: 0 },
]);

// Without a maxGapMs limit the last numerator bar would also match the stale denominator.
const unlimitedForwardFill = buildRatioCandles(
  [{ time: 86_400_000, open: 12, high: 14, low: 11, close: 13, volume: 100 }],
  [{ time: 5_400_000, open: 6, high: 7, low: 5, close: 6, volume: 10 }],
  { matchBy: 'forward-fill' }
);
assert.equal(unlimitedForwardFill.length, 1);

// Numerator bars before the first denominator bar produce no output.
const noEarlyDenominator = buildRatioCandles(
  [{ time: 1_000_000, open: 1, high: 2, low: 1, close: 2, volume: 1 }],
  [{ time: 5_000_000, open: 6, high: 7, low: 5, close: 6, volume: 10 }],
  { matchBy: 'forward-fill' }
);
assert.equal(noEarlyDenominator.length, 0);

console.log('Symbol expression parsing and ratio candles passed');
