import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FIRST_TRADE_TOLERANCE_MS,
  NO_FIRST_TRADED_PERIOD_BARS,
  NO_LISTING_INCEPTION_MARKER,
  periodBarsPredateDaily,
  reachesListingInception,
} from '../src/listing-inception.ts';

const DAY = 86_400_000;
// A US daily candle is keyed at its session's 09:30 New York open, as Yahoo keys the first trade.
const FIRST_CANDLE = Date.UTC(2026, 2, 3, 14, 30);

test('a first stored candle at Yahoo first trade, or within a day either side, reaches the listing', () => {
  for (const offset of [0, -DAY, DAY, -FIRST_TRADE_TOLERANCE_MS, FIRST_TRADE_TOLERANCE_MS]) {
    assert.equal(
      reachesListingInception(
        FIRST_CANDLE,
        {
          firstTradeTime: FIRST_CANDLE + offset,
          historyStartTime: null,
        },
        NO_FIRST_TRADED_PERIOD_BARS,
      ),
      true,
      `offset ${offset}`,
    );
  }
  for (const offset of [-DAY - 1, DAY + 1, -30 * DAY, 4 * DAY]) {
    assert.equal(
      reachesListingInception(
        FIRST_CANDLE,
        {
          firstTradeTime: FIRST_CANDLE + offset,
          historyStartTime: null,
        },
        NO_FIRST_TRADED_PERIOD_BARS,
      ),
      false,
      `offset ${offset}`,
    );
  }
});

test('a verified history start reaches the listing only while it is the first stored candle', () => {
  assert.equal(
    reachesListingInception(
      FIRST_CANDLE,
      { firstTradeTime: null, historyStartTime: FIRST_CANDLE },
      NO_FIRST_TRADED_PERIOD_BARS,
    ),
    true,
  );
  // Older candles were stored after the walk verified: the mark is stale.
  assert.equal(
    reachesListingInception(
      FIRST_CANDLE - 7 * DAY,
      {
        firstTradeTime: null,
        historyStartTime: FIRST_CANDLE,
      },
      NO_FIRST_TRADED_PERIOD_BARS,
    ),
    false,
  );
  // A verified start wins over a Yahoo claim it contradicts (ELMES claims 1972, served from 2024).
  assert.equal(
    reachesListingInception(
      FIRST_CANDLE,
      {
        firstTradeTime: Date.UTC(1972, 5, 2, 14, 30),
        historyStartTime: FIRST_CANDLE,
      },
      NO_FIRST_TRADED_PERIOD_BARS,
    ),
    true,
  );
});

test('a listing before 1970 never reaches it, nor does a series without a marker or a candle', () => {
  // The lake stores no candle before the epoch, so a first candle at the epoch says nothing.
  assert.equal(
    reachesListingInception(
      Date.UTC(1970, 0, 2, 14, 30),
      {
        firstTradeTime: Date.UTC(1962, 0, 2, 14, 30),
        historyStartTime: null,
      },
      NO_FIRST_TRADED_PERIOD_BARS,
    ),
    false,
  );
  assert.equal(
    reachesListingInception(
      Date.UTC(1970, 0, 1, 12),
      {
        firstTradeTime: -3_600_000,
        historyStartTime: null,
      },
      NO_FIRST_TRADED_PERIOD_BARS,
    ),
    false,
  );
  // A walk can verify a start after a provider gap of 819 days or more; it is still not the
  // listing's first bar.
  assert.equal(
    reachesListingInception(
      Date.UTC(1981, 0, 2, 14, 30),
      {
        firstTradeTime: Date.UTC(1962, 0, 2, 14, 30),
        historyStartTime: Date.UTC(1981, 0, 2, 14, 30),
      },
      NO_FIRST_TRADED_PERIOD_BARS,
    ),
    false,
  );
  assert.equal(
    reachesListingInception(FIRST_CANDLE, NO_LISTING_INCEPTION_MARKER, NO_FIRST_TRADED_PERIOD_BARS),
    false,
  );
  assert.equal(
    reachesListingInception(
      undefined,
      { firstTradeTime: FIRST_CANDLE, historyStartTime: null },
      NO_FIRST_TRADED_PERIOD_BARS,
    ),
    false,
  );
  assert.equal(
    reachesListingInception(
      null,
      { firstTradeTime: null, historyStartTime: FIRST_CANDLE },
      NO_FIRST_TRADED_PERIOD_BARS,
    ),
    false,
  );
});

// Production keys read on 2026-11-17: a US daily candle at its 09:30 New York open, a US weekly or
// monthly bar at New York midnight, an Asian one at its own midnight (the evening before in New
// York), and a thin listing's monthly bar at its only print.
test('a weekly or monthly bar with volume a whole period before the first daily candle defeats both markers', () => {
  // SGTSF: verified from 2024-08-26, after 2,021 days of null daily bars. Yahoo's first trade is
  // 2009-09-08, and the lake stores a monthly bar from 2009-09 with volume.
  const sgtsfDaily = Date.UTC(2024, 7, 26, 13, 30);
  assert.equal(
    reachesListingInception(
      sgtsfDaily,
      { firstTradeTime: Date.UTC(2009, 8, 8, 13, 30), historyStartTime: sgtsfDaily },
      { weekTime: Date.UTC(2009, 8, 7, 4), monthTime: Date.UTC(2009, 8, 1, 4) },
    ),
    false,
  );
  // HYPAF: one print keyed in its monthly series at 2026-08-17 20:00Z, daily bars from 2026-09-22.
  // Its first trade agrees with the daily start, so only the print shows the earlier trading.
  const hypafDaily = Date.UTC(2026, 8, 22, 13, 30);
  for (const marker of [
    { firstTradeTime: hypafDaily, historyStartTime: null },
    { firstTradeTime: null, historyStartTime: hypafDaily },
  ]) {
    assert.equal(
      reachesListingInception(hypafDaily, marker, {
        weekTime: null,
        monthTime: Date.UTC(2026, 7, 17, 20),
      }),
      false,
    );
  }
  // JXADF: its monthly print is keyed on the last day of July.
  const jxadfDaily = Date.UTC(2026, 8, 22, 13, 30);
  assert.equal(
    reachesListingInception(
      jxadfDaily,
      { firstTradeTime: null, historyStartTime: jxadfDaily },
      { weekTime: null, monthTime: Date.UTC(2026, 6, 31, 20) },
    ),
    false,
  );
  // IHRPF: monthly bars from 2022-11. Its first weekly bar is the week of its first daily candle,
  // so the monthly bar alone disproves the verified start.
  const ihrpfDaily = Date.UTC(2026, 0, 2, 14, 30);
  assert.equal(
    reachesListingInception(
      ihrpfDaily,
      { firstTradeTime: null, historyStartTime: ihrpfDaily },
      { weekTime: Date.UTC(2025, 11, 29, 5), monthTime: Date.UTC(2022, 10, 1, 4) },
    ),
    false,
  );
  // A weekly bar from the week before is enough on its own: Monday 2026-02-23 in New York.
  assert.equal(
    reachesListingInception(
      FIRST_CANDLE,
      { firstTradeTime: FIRST_CANDLE, historyStartTime: null },
      { weekTime: Date.UTC(2026, 1, 23, 5), monthTime: null },
    ),
    false,
  );
  // SHLFF: one print keyed at the 2026-08-25 open, 28 days before its first daily candle on
  // 2026-09-22. August is an earlier month, however short the gap.
  const shlffDaily = Date.UTC(2026, 8, 22, 13, 30);
  assert.equal(
    reachesListingInception(
      shlffDaily,
      { firstTradeTime: shlffDaily, historyStartTime: shlffDaily },
      { weekTime: Date.UTC(2026, 8, 21, 4), monthTime: Date.UTC(2026, 7, 25, 13, 30) },
    ),
    false,
  );
  // A US listing whose daily history starts on 1 July: June's bar is a month earlier, one day
  // before.
  assert.equal(
    periodBarsPredateDaily(Date.UTC(2026, 6, 1, 13, 30), {
      weekTime: null,
      monthTime: Date.UTC(2026, 5, 1, 4),
    }),
    true,
  );
  // A lone print keyed on a month's second-to-last day, 30 July, against a daily history from
  // 3 August.
  assert.equal(
    periodBarsPredateDaily(Date.UTC(2026, 7, 3, 13, 30), {
      weekTime: null,
      monthTime: Date.UTC(2026, 6, 30, 20),
    }),
    true,
  );
  // A Tokyo listing whose first daily candle opens Tuesday 2011-02-01 at 09:00 (00:00Z), the
  // evening of 31 January in New York, with January's bar keyed at Tokyo's midnight. Only the 12
  // hours added to the daily key put the candle in February.
  assert.equal(
    periodBarsPredateDaily(Date.UTC(2011, 1, 1), {
      weekTime: null,
      monthTime: Date.UTC(2010, 11, 31, 15),
    }),
    true,
  );
  // Weekly bars from the week before, keyed at Tokyo's and Auckland's Monday midnight (Sunday in
  // UTC), against a first daily candle at the next Monday's open: seven days and more.
  for (const [daily, weekTime] of [
    [Date.UTC(2011, 0, 31), Date.UTC(2011, 0, 23, 15)],
    [Date.UTC(2026, 0, 4, 21), Date.UTC(2025, 11, 28, 11)],
  ]) {
    assert.equal(periodBarsPredateDaily(daily, { weekTime, monthTime: null }), true);
  }
  // A daily candle keyed at UTC midnight (BTC-USD) exactly seven days after the week before's key.
  assert.equal(
    periodBarsPredateDaily(Date.UTC(2014, 8, 15), {
      weekTime: Date.UTC(2014, 8, 8),
      monthTime: null,
    }),
    true,
  );
  // Yahoo's year-start grid keyed 2026's weeks from Thursday 1 January (#655): the bucket before a
  // Monday 5 January start traded earlier.
  assert.equal(
    periodBarsPredateDaily(Date.UTC(2026, 0, 5, 14, 30), {
      weekTime: Date.UTC(2025, 11, 25, 5),
      monthTime: null,
    }),
    true,
  );
});

test("a weekly or monthly bar from the first daily candle's own period proves nothing", () => {
  // AAPL: its first weekly bar is the week of its listing, keyed Monday 1980-12-08 in New York.
  const aaplDaily = Date.UTC(1980, 11, 12, 14, 30);
  assert.equal(
    reachesListingInception(
      aaplDaily,
      { firstTradeTime: aaplDaily, historyStartTime: null },
      { weekTime: Date.UTC(1980, 11, 8, 5), monthTime: null },
    ),
    true,
  );
  // ^KS11: its first monthly bar (1996-11-30 15:00Z) is December and its first weekly bar
  // (1996-12-08 15:00Z) the week of 9 December in Seoul, both the periods of its first daily
  // candle (1996-12-11 00:00Z). In New York's calendar both fall a period earlier.
  const ks11Daily = Date.UTC(1996, 11, 11);
  assert.equal(
    reachesListingInception(
      ks11Daily,
      { firstTradeTime: ks11Daily, historyStartTime: null },
      { weekTime: Date.UTC(1996, 11, 8, 15), monthTime: Date.UTC(1996, 10, 30, 15) },
    ),
    true,
  );
  // ^HSI: its first monthly bar, keyed 30 days and 9.5 hours before its first daily candle (the
  // last session of December 1986), is that December in Hong Kong.
  const hsiDaily = Date.UTC(1986, 11, 31, 1, 30);
  assert.equal(
    periodBarsPredateDaily(hsiDaily, { weekTime: null, monthTime: Date.UTC(1986, 10, 30, 16) }),
    false,
  );
  // A US listing whose first daily candle is a month's last session: still that month in New York,
  // though the next day in UTC.
  for (const [daily, monthTime] of [
    [Date.UTC(2026, 6, 31, 13, 30), Date.UTC(2026, 6, 1, 4)],
    [Date.UTC(2026, 11, 31, 14, 30), Date.UTC(2026, 11, 1, 5)],
  ]) {
    assert.equal(periodBarsPredateDaily(daily, { weekTime: null, monthTime }), false);
  }
  // A weekly bar holds the seven days from its key: BTC-USD's Monday bar against a first daily
  // candle on the Sunday after, and a millisecond short of the next Monday.
  for (const daily of [Date.UTC(2014, 8, 21), Date.UTC(2014, 8, 22) - 1]) {
    assert.equal(
      periodBarsPredateDaily(daily, { weekTime: Date.UTC(2014, 8, 15), monthTime: null }),
      false,
    );
  }
  // Yahoo's year-start grid: a weekly bar keyed Thursday 1 January holds the 5 January start in its
  // seven days, though Monday 5 January opens the next ISO week, and the Wednesday 7 January one.
  for (const daily of [Date.UTC(2026, 0, 5, 14, 30), Date.UTC(2026, 0, 7, 14, 30)]) {
    assert.equal(
      periodBarsPredateDaily(daily, { weekTime: Date.UTC(2026, 0, 1, 5), monthTime: null }),
      false,
    );
  }
  // ^SPX: listed in 1927, with weekly bars from 1970 and monthly bars from 1985 before its daily
  // history (2013-05-13). It predates the lake, which the period bars do not change.
  assert.equal(
    reachesListingInception(
      Date.UTC(2013, 4, 13, 13, 30),
      { firstTradeTime: Date.UTC(1927, 11, 30, 15), historyStartTime: null },
      { weekTime: Date.UTC(1970, 0, 5, 5), monthTime: Date.UTC(1985, 0, 1, 5) },
    ),
    false,
  );
  // BTC-USD, keyed at UTC midnight: its first weekly (2014-09-15) and monthly (2014-09-01) bars are
  // the week and month of its first daily candle (2014-09-17), not the Sunday and August New York
  // would see.
  const btcDaily = Date.UTC(2014, 8, 17);
  assert.equal(
    reachesListingInception(
      btcDaily,
      { firstTradeTime: btcDaily, historyStartTime: null },
      { weekTime: Date.UTC(2014, 8, 15), monthTime: Date.UTC(2014, 8, 1) },
    ),
    true,
  );
});
