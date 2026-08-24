// Strict boundary for the market-data lake's `/candles/batch` responses: a payload only parses
// when it is internally consistent, and only answers the request whose symbols it echoes back
// in order and within the requested candle limit.
//
// Run: npx -y tsx tests/lake-candle-batch.test.mts

import assert from 'node:assert/strict';

import {
  isLakeCandleBatchResultForRequest,
  parseLakeCandleBatchPayload,
} from '../lib/market-data';

const batchAsOf = Date.UTC(2026, 7, 21, 19, 30);
const batchNewerTime = batchAsOf + 60 * 60 * 1_000;
const validBatchPayload = {
  venue: 'stocks',
  interval: '1h',
  asOf: batchAsOf,
  coverage: 1,
  requested: 3,
  series: [
    {
      symbol: 'BRK-B',
      latestTime: batchAsOf,
      candles: [[batchAsOf, 100, 103, 99, 102, 1_000]],
    },
    {
      symbol: 'NEW',
      latestTime: batchNewerTime,
      candles: [[batchNewerTime, 102, 105, 101, 104, 1_100]],
    },
    { symbol: 'OLD', latestTime: null, candles: [] },
  ],
};
assert.deepEqual(parseLakeCandleBatchPayload(validBatchPayload), validBatchPayload);
assert.equal(
  isLakeCandleBatchResultForRequest(validBatchPayload, {
    venue: 'stocks',
    symbols: ['BRK-B', 'NEW', 'OLD'],
    interval: '1h',
    limit: 1,
  }),
  true,
);
assert.equal(
  isLakeCandleBatchResultForRequest(validBatchPayload, {
    venue: 'stocks',
    symbols: ['OLD', 'NEW', 'BRK-B'],
    interval: '1h',
    limit: 1,
  }),
  false,
  'a response with the right count but the wrong requested order fails closed',
);
assert.equal(
  isLakeCandleBatchResultForRequest(validBatchPayload, {
    venue: 'stocks',
    symbols: ['BRK-B', 'NEW', 'OLD'],
    interval: '1h',
    limit: 0,
  }),
  false,
  'a response cannot exceed the request candle limit',
);
for (const malformed of [
  { ...validBatchPayload, coverage: 3 },
  { ...validBatchPayload, coverage: 0 },
  { ...validBatchPayload, asOf: null, coverage: 1 },
  {
    ...validBatchPayload,
    series: [
      { ...validBatchPayload.series[0], latestTime: batchAsOf - 1 },
      validBatchPayload.series[1],
      validBatchPayload.series[2],
    ],
  },
  {
    ...validBatchPayload,
    series: [
      {
        ...validBatchPayload.series[0],
        candles: [[batchAsOf, 100, 101, 99, 102, 1_000]],
      },
      validBatchPayload.series[1],
      validBatchPayload.series[2],
    ],
  },
  {
    ...validBatchPayload,
    series: [validBatchPayload.series[0], validBatchPayload.series[0], validBatchPayload.series[2]],
  },
  { ...validBatchPayload, asOf: null, coverage: 0 },
]) {
  assert.equal(parseLakeCandleBatchPayload(malformed), null, 'malformed batch data fails closed');
}

console.log('lake candle batch parsing tests passed');
