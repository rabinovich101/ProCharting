import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FIRST_TRADE_TOLERANCE_MS,
  NO_LISTING_INCEPTION_MARKER,
  reachesListingInception,
} from '../src/listing-inception.ts';

const DAY = 86_400_000;
// A US daily candle is keyed at its session's 09:30 New York open, as Yahoo keys the first trade.
const FIRST_CANDLE = Date.UTC(2026, 2, 3, 14, 30);

test('a first stored candle at Yahoo first trade, or within a day either side, reaches the listing', () => {
  for (const offset of [0, -DAY, DAY, -FIRST_TRADE_TOLERANCE_MS, FIRST_TRADE_TOLERANCE_MS]) {
    assert.equal(
      reachesListingInception(FIRST_CANDLE, {
        firstTradeTime: FIRST_CANDLE + offset,
        historyStartTime: null,
      }),
      true,
      `offset ${offset}`,
    );
  }
  for (const offset of [-DAY - 1, DAY + 1, -30 * DAY, 4 * DAY]) {
    assert.equal(
      reachesListingInception(FIRST_CANDLE, {
        firstTradeTime: FIRST_CANDLE + offset,
        historyStartTime: null,
      }),
      false,
      `offset ${offset}`,
    );
  }
});

test('a verified history start reaches the listing only while it is the first stored candle', () => {
  assert.equal(
    reachesListingInception(FIRST_CANDLE, { firstTradeTime: null, historyStartTime: FIRST_CANDLE }),
    true,
  );
  // Older candles were stored after the walk verified: the mark is stale.
  assert.equal(
    reachesListingInception(FIRST_CANDLE - 7 * DAY, {
      firstTradeTime: null,
      historyStartTime: FIRST_CANDLE,
    }),
    false,
  );
  // A verified start wins over a Yahoo claim it contradicts (ELMES claims 1972, served from 2024).
  assert.equal(
    reachesListingInception(FIRST_CANDLE, {
      firstTradeTime: Date.UTC(1972, 5, 2, 14, 30),
      historyStartTime: FIRST_CANDLE,
    }),
    true,
  );
});

test('a listing before 1970 never reaches it, nor does a series without a marker or a candle', () => {
  // The lake stores no candle before the epoch, so a first candle at the epoch says nothing.
  assert.equal(
    reachesListingInception(Date.UTC(1970, 0, 2, 14, 30), {
      firstTradeTime: Date.UTC(1962, 0, 2, 14, 30),
      historyStartTime: null,
    }),
    false,
  );
  assert.equal(
    reachesListingInception(Date.UTC(1970, 0, 1, 12), {
      firstTradeTime: -3_600_000,
      historyStartTime: null,
    }),
    false,
  );
  // A walk can verify a start after a provider gap of 819 days or more; it is still not the
  // listing's first bar.
  assert.equal(
    reachesListingInception(Date.UTC(1981, 0, 2, 14, 30), {
      firstTradeTime: Date.UTC(1962, 0, 2, 14, 30),
      historyStartTime: Date.UTC(1981, 0, 2, 14, 30),
    }),
    false,
  );
  assert.equal(reachesListingInception(FIRST_CANDLE, NO_LISTING_INCEPTION_MARKER), false);
  assert.equal(
    reachesListingInception(undefined, { firstTradeTime: FIRST_CANDLE, historyStartTime: null }),
    false,
  );
  assert.equal(
    reachesListingInception(null, { firstTradeTime: null, historyStartTime: FIRST_CANDLE }),
    false,
  );
});
