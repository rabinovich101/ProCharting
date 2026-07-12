import assert from 'node:assert/strict';
import { buildRatioCandles, parseSymbolExpression } from '../lib/symbolExpressions';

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

console.log('Symbol expression parsing and ratio candles passed');
