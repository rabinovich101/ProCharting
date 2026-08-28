import assert from 'node:assert/strict';
import test from 'node:test';
import { getCandleCloseTime } from '../features/chart/lib/timeframes.ts';

test('monthly candle closes follow UTC calendar boundaries', () => {
  const cases = [
    ['2023-01-01T00:00:00.000Z', '2023-02-01T00:00:00.000Z'],
    ['2023-02-01T00:00:00.000Z', '2023-03-01T00:00:00.000Z'],
    ['2024-02-01T00:00:00.000Z', '2024-03-01T00:00:00.000Z'],
    ['2024-04-01T13:30:00.000Z', '2024-05-01T13:30:00.000Z'],
  ];
  for (const [open, close] of cases) {
    assert.equal(new Date(getCandleCloseTime(Date.parse(open!), '1M')).toISOString(), close);
  }
});
