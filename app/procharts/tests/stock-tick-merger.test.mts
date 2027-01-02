import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { LIVE_QUOTE_FLUSH_MS, createLiveQuoteStore } from '../features/chart/lib/live-quote-store.ts';
import { readStockSnapshots } from '../features/chart/lib/stock-snapshot-answer.ts';
import {
  STOCK_SNAPSHOT_MAX_AGE_MS,
  STOCK_TICK_HOLD_MS,
  STOCK_TICK_MAX_GAP_MS,
  STOCK_TICK_SWEEP_MS,
  createStockTickMerger,
  type StockSnapshot,
} from '../features/chart/lib/stock-tick-merger.ts';
import type { StockTick } from '../lib/stock-ticks.ts';

const SYMBOL = 'STOCK:AAPL';
/** New York wall clock on a winter day: `et('10:00:02')` on Tuesday 2027-01-05. */
const et = (clock: string, day = '2027-01-05') => Date.parse(`${day}T${clock}-05:00`);

interface Poll {
  last: number;
  previousClose?: number;
  quoteTime: number | null;
  asOf?: number;
  session?: 'pre' | 'regular' | 'post' | 'closed';
  extendedChangePercent?: number;
  hasExtended?: boolean;
  high?: number;
  low?: number;
  symbol?: string;
}

/** A provider answer; asked a second after its last trade unless the test dates it. */
const poll = ({
  last,
  previousClose = 190,
  quoteTime,
  asOf = (quoteTime ?? 0) + 1_000,
  session = 'regular',
  extendedChangePercent,
  hasExtended = true,
  high = 1_000,
  low = 1,
  symbol = SYMBOL,
}: Poll): StockSnapshot => ({
  symbol,
  previousClose,
  quoteTime,
  asOf,
  hasExtended,
  quote: {
    last,
    change: last - previousClose,
    changePercent: ((last - previousClose) / previousClose) * 100,
    high,
    low,
    volume: 1_000,
    quoteVolume: 200_000,
    session,
    extendedChangePercent,
  },
});

const trade = (session: StockTick['session'], price: number, time: number): StockTick => ({
  symbol: SYMBOL,
  session,
  price,
  time,
});

const start = (context: TestContext, now = et('10:00:00')) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const store = createLiveQuoteStore();
  const merger = createStockTickMerger(store);
  return {
    ...merger,
    show: (snapshot: StockSnapshot) => merger.applySnapshots([snapshot]).get(snapshot.symbol)!,
    wait: (ms: number) => context.mock.timers.tick(ms),
    live: (symbol = SYMBOL) => {
      context.mock.timers.tick(LIVE_QUOTE_FLUSH_MS);
      return store.get(symbol);
    },
  };
};

const percent = (value: number | undefined) => value?.toFixed(2);

test('a regular trade moves Last and its change from the official previous close', (context) => {
  const { show, applyTick, live } = start(context);
  applyTick(trade('regular', 205, et('10:00:01')));
  assert.equal(live(), undefined, 'no previous close is known yet');

  show(poll({ last: 200, quoteTime: et('10:00:00') }));
  applyTick(trade('regular', 209, et('10:00:02')));
  const quote = live()!;
  assert.equal(quote.last, 209);
  assert.equal(quote.change, 19);
  assert.equal(quote.changePercent, 10);
  assert.equal(quote.volume, 1_000);
});

test('a trade filed under another session than the snapshot waits for the poll', (context) => {
  const { show, applyTick, live } = start(context);
  let second = 0;
  for (const [polled, traded] of [
    ['pre', 'regular'],
    ['post', 'regular'],
    ['regular', 'pre'],
    ['regular', 'post'],
    ['closed', 'post'],
  ] as const) {
    second += 1;
    const quoteTime = et(`10:00:0${second}`);
    show(poll({ last: 200, quoteTime, session: polled }));
    applyTick(trade(traded, 205, quoteTime + 500));
    assert.equal(live(), undefined, `${traded} trade over a ${polled} snapshot`);
  }
});

test('a snapshot without a date, or dated ahead of its own answer, takes no trade', (context) => {
  const { show, applyTick, live } = start(context);
  show(poll({ last: 200, quoteTime: null, asOf: et('10:00:00') }));
  applyTick(trade('regular', 205, et('10:00:01')));
  assert.equal(live(), undefined);
  show(poll({ last: 200, quoteTime: et('12:00:00'), asOf: et('10:00:01') }));
  applyTick(trade('regular', 205, et('12:00:01')));
  assert.equal(live(), undefined);
});

// Review finding 1.
test('a late-reported regular trade does not move Last back', (context) => {
  const { show, applyTick, live } = start(context);
  show(poll({ last: 100, quoteTime: et('10:00:00') }));
  applyTick(trade('regular', 102, et('10:00:02')));
  applyTick(trade('regular', 101, et('10:00:01')));
  assert.equal(live()!.last, 102);
  applyTick(trade('regular', 103, et('10:00:02')));
  assert.equal(live()!.last, 103, 'two trades in one second keep their order of arrival');
});

test('a late-reported pre- or post-market trade does not move Ext% back', (context) => {
  const { show, applyTick, live } = start(context);
  for (const [session, day, clock] of [
    ['pre', '2027-01-05', '08:00'],
    ['post', '2027-01-05', '17:00'],
  ] as const) {
    const close = session === 'pre' ? et('16:00:00', '2027-01-04') : et('16:00:00');
    show(poll({ last: 100, quoteTime: close, session, asOf: et(`${clock}:00`, day) }));
    applyTick(trade(session, 103, et(`${clock}:02`, day)));
    applyTick(trade(session, 101, et(`${clock}:01`, day)));
    assert.equal(percent(live()!.extendedChangePercent), '3.00', session);
    assert.equal(live()!.last, 100);
  }
});

// Review finding 2.
test("a late poll with yesterday's figures does not bring back yesterday's previous close", (context) => {
  const { show, applyTick, live } = start(context, et('09:30:04'));
  const today = { previousClose: 100, quoteTime: et('09:30:03') };
  show(poll({ last: 102, ...today, asOf: et('09:30:04') }));
  applyTick(trade('regular', 103, et('09:30:05')));
  const late = poll({
    last: 100,
    previousClose: 95,
    quoteTime: et('16:00:00', '2027-01-04'),
    asOf: et('09:30:06'),
  });
  const shown = show(late);
  assert.equal(shown.last, 102, 'the polled fallback does not step back either');
  assert.equal(shown.change, 2);
  applyTick(trade('regular', 104, et('09:30:07')));
  assert.equal(live()!.last, 104);
  assert.equal(live()!.change, 4);
  assert.equal(percent(live()!.changePercent), '4.00');
});

test('answers about the same trade are ordered by when the provider was asked', (context) => {
  const { show } = start(context);
  const quoteTime = et('10:00:00');
  show(poll({ last: 102, previousClose: 100, quoteTime, asOf: et('10:00:10') }));
  const older = { last: 102, previousClose: 99, quoteTime, asOf: et('10:00:05') };
  assert.equal(show(poll({ ...older, session: 'closed' })).change, 2);
  assert.equal(show(poll({ ...older, session: 'closed' })).session, 'regular');
  assert.equal(show(poll({ ...older, previousClose: 101, asOf: et('10:00:20') })).change, 1);
});

test('the opening trade waits for the poll that brings the new previous close', (context) => {
  const { show, applyTick, live } = start(context, et('09:30:01'));
  const yesterday = et('16:00:00', '2027-01-04');
  show(poll({ last: 100, previousClose: 95, quoteTime: yesterday, asOf: et('09:30:00') }));
  applyTick(trade('regular', 103, et('09:30:01')));
  assert.equal(live(), undefined);
  show(poll({ last: 102, previousClose: 100, quoteTime: et('09:30:03') }));
  applyTick(trade('regular', 104, et('09:30:05')));
  assert.equal(live()!.change, 4);
});

// Review finding 3.
test('the corrected official close replaces Last, and Ext% is measured from it', (context) => {
  const { show, applyTick, live } = start(context, et('15:59:57'));
  show(poll({ last: 99, quoteTime: et('15:59:50') }));
  applyTick(trade('regular', 100, et('15:59:57')));
  show(poll({ last: 100, quoteTime: et('15:59:57'), asOf: et('16:00:03'), session: 'post' }));
  applyTick(trade('post', 103, et('16:00:04')));
  assert.equal(live()!.last, 100);
  assert.equal(percent(live()!.extendedChangePercent), '3.00');

  show(poll({ last: 102, quoteTime: et('16:00:00'), asOf: et('16:00:06'), session: 'post' }));
  assert.equal(live()!.last, 102);
  assert.equal(percent(live()!.extendedChangePercent), '0.98');
});

test('a corrected close moves a streamed Last that no poll had caught up with', (context) => {
  const { show, applyTick, live } = start(context, et('15:59:57'));
  show(poll({ last: 99, quoteTime: et('15:59:50') }));
  applyTick(trade('regular', 100, et('15:59:57')));
  show(poll({ last: 99, quoteTime: et('15:59:50'), asOf: et('16:00:03'), session: 'post' }));
  applyTick(trade('post', 103, et('16:00:04')));
  assert.equal(live()!.last, 100);
  show(poll({ last: 102, quoteTime: et('16:00:00'), asOf: et('16:00:06'), session: 'post' }));
  assert.equal(live()!.last, 102);
  assert.equal(percent(live()!.extendedChangePercent), '0.98');
});

test('a corrected close from a poll without Ext% moves the polled Ext%', (context) => {
  const { show } = start(context, et('16:00:10'));
  const row = { session: 'post' } as const;
  show(poll({ ...row, last: 100, quoteTime: et('15:59:57'), extendedChangePercent: 3 }));
  const shown = show(poll({ ...row, last: 102, quoteTime: et('16:00:00'), hasExtended: false }));
  assert.equal(shown.last, 102);
  assert.equal(percent(shown.extendedChangePercent), '0.98');
});

test('the official close also replaces a trade printed later in its second', (context) => {
  const { show, applyTick, live } = start(context, et('16:00:00'));
  show(poll({ last: 99, quoteTime: et('15:59:50') }));
  applyTick(trade('regular', 101.9, et('16:00:00') + 400));
  assert.equal(live()!.last, 101.9);
  show(poll({ last: 102, quoteTime: et('16:00:00'), asOf: et('16:00:06'), session: 'post' }));
  assert.equal(live()!.last, 102);
});

test('a regular trade newer than the poll stays Last under post-market trades', (context) => {
  const { show, applyTick, live } = start(context, et('15:59:58'));
  show(poll({ last: 200, quoteTime: et('15:59:50') }));
  applyTick(trade('regular', 205, et('15:59:58')));
  show(poll({ last: 203, quoteTime: et('15:59:55'), asOf: et('16:00:02'), session: 'post' }));
  applyTick(trade('post', 207.05, et('16:00:04')));
  assert.equal(live()!.last, 205);
  assert.equal(percent(live()!.extendedChangePercent), '1.00');
});

test('Ext% clears when the market closes and does not come back from a session earlier', (context) => {
  const { show, applyTick, live } = start(context, et('19:59:50'));
  const close = { last: 100, quoteTime: et('16:00:00') };
  show(poll({ ...close, session: 'post', asOf: et('19:59:50'), extendedChangePercent: 2 }));
  applyTick(trade('post', 103, et('19:59:55')));
  assert.equal(percent(live()!.extendedChangePercent), '3.00');
  const closed = show(poll({ ...close, session: 'closed', asOf: et('20:00:02') }));
  assert.equal(closed.extendedChangePercent, undefined);
  assert.equal(live()!.extendedChangePercent, undefined);
  assert.equal(live()!.session, 'closed');
  const nextDay = '2027-01-06';
  const pre = show(poll({ ...close, session: 'pre', asOf: et('04:00:05', nextDay) }));
  assert.equal(pre.extendedChangePercent, undefined);
});

test('a poll that did not ask for Ext% does not clear it; one that did and got none does', (context) => {
  const { show } = start(context, et('17:00:00'));
  const row = { last: 100, quoteTime: et('16:00:00'), session: 'post' } as const;
  const asked = show(poll({ ...row, asOf: et('17:00:00'), extendedChangePercent: 0.9 }));
  assert.equal(asked.extendedChangePercent, 0.9);
  const plain = show(poll({ ...row, asOf: et('17:00:05'), hasExtended: false }));
  assert.equal(plain.extendedChangePercent, 0.9);
  assert.equal(show(poll({ ...row, asOf: et('17:00:10') })).extendedChangePercent, undefined);
});

test("the selected symbol's poll does not outdate the list's Ext%", (context) => {
  const { show } = start(context, et('17:00:00'));
  const row = { last: 100, quoteTime: et('16:00:00'), session: 'post' } as const;
  for (let cycle = 0; cycle < 4; cycle += 1) {
    const askedAt = et('17:00:00') + cycle * 15_000;
    // Asked a moment after the list, answered before it.
    show(poll({ ...row, asOf: askedAt + 300, hasExtended: false }));
    const shown = show(poll({ ...row, asOf: askedAt, extendedChangePercent: 3 + cycle }));
    assert.equal(shown.extendedChangePercent, 3 + cycle);
  }
  const older = show(poll({ ...row, asOf: et('17:00:20'), extendedChangePercent: 1 }));
  assert.equal(older.extendedChangePercent, 6, 'an older answer about Ext% still loses');
});

test('a polled Ext% that no poll renews is given up', (context) => {
  const { show, wait } = start(context, et('08:00:00'));
  const row = { last: 100, quoteTime: et('16:00:00', '2027-01-04'), session: 'pre' } as const;
  show(poll({ ...row, asOf: et('08:00:00'), extendedChangePercent: 3 }));
  const readPlain = () =>
    show(poll({ ...row, asOf: Date.now(), hasExtended: false })).extendedChangePercent;
  wait(STOCK_SNAPSHOT_MAX_AGE_MS);
  assert.equal(readPlain(), 3);
  wait(1);
  assert.equal(readPlain(), undefined);

  // The next morning is 'pre' again, and a cached answer does not renew it either.
  show(poll({ ...row, asOf: et('08:02:30'), extendedChangePercent: 3 }));
  wait(24 * 3_600_000);
  assert.equal(readPlain(), undefined);
});

test('an undated answer is ordered by when it was asked', (context) => {
  const { show } = start(context);
  show(poll({ last: 105, quoteTime: null, asOf: et('10:00:20') }));
  assert.equal(show(poll({ last: 100, quoteTime: et('10:00:04') })).last, 105);
  assert.equal(
    show(poll({ last: 106, quoteTime: et('10:00:22'), asOf: et('10:00:25') })).last,
    106,
  );
});

const readAnswer = (ticker: object, hasExtended = true) =>
  readStockSnapshots(
    {
      tickers: [
        {
          symbol: 'AAPL',
          lastPrice: 100,
          previousClose: 95,
          quoteTime: et('16:00:00'),
          priceChange: 5,
          priceChangePercent: 5.26,
          highPrice: null,
          lowPrice: 90,
          volume: null,
          quoteVolume: null,
          ...ticker,
        },
        { symbol: 'OTHER', lastPrice: 1, priceChange: 0, priceChangePercent: 0, highPrice: 1, lowPrice: 1, volume: 1, quoteVolume: 1 },
      ],
    },
    new Map([['AAPL', SYMBOL]]),
    hasExtended,
  );

test('a cached answer requested later is still the older one', (context) => {
  const { applySnapshots } = start(context, et('20:00:05'));
  const closed = readAnswer({ session: 'closed', asOf: et('20:00:02') });
  assert.equal(closed.length, 1);
  assert.ok(Number.isNaN(closed[0]!.quote.high));
  applySnapshots(closed);
  const cached = { session: 'post', asOf: et('19:59:50'), extendedChangePercent: 3 };
  const shown = applySnapshots(readAnswer(cached)).get(SYMBOL)!;
  assert.equal(shown.session, 'closed');
  assert.equal(shown.extendedChangePercent, undefined);
});

test('an older server, which does not date its answers, is believed whatever the browser clock says', (context) => {
  // A release is rolled back, and later deployed again, under an open tab.
  for (const clockErrorMs of [-3_600_000, -600_000, 0, 3_600_000]) {
    const { applySnapshots, wait } = start(context, et('16:00:30') + clockErrorMs);
    const row = { session: 'post', quoteTime: et('16:00:01') };
    const show = (ticker: object) => applySnapshots(readAnswer({ ...row, ...ticker })).get(SYMBOL)!;
    show({ asOf: et('16:00:30'), lastPrice: 100, extendedChangePercent: 1 });
    for (let polled = 1; polled <= 60; polled += 1) {
      wait(5_000);
      const shown = show({ lastPrice: 102, extendedChangePercent: polled });
      assert.equal(shown.last, 102, 'the corrected close has the same date');
      assert.equal(shown.extendedChangePercent, polled);
    }
    assert.equal(show({ session: 'closed', lastPrice: 102 }).session, 'closed');
    const redeployed = show({ asOf: et('20:10:00'), session: 'closed', lastPrice: 103 });
    assert.equal(redeployed.last, 103);
    context.mock.timers.reset();
  }
});

test('an undated answer still does not step back to an earlier trade', (context) => {
  const { applySnapshots } = start(context);
  const row = { session: 'regular', quoteTime: et('10:00:10'), lastPrice: 105 };
  applySnapshots(readAnswer(row));
  const late = { ...row, quoteTime: et('10:00:05'), lastPrice: 101 };
  assert.equal(applySnapshots(readAnswer(late)).get(SYMBOL)!.last, 105);
});

test('the day range survives a provider that stops dating its answers forward', (context) => {
  const { show, applyTick, live, wait } = start(context);
  const stuck = { last: 100, quoteTime: et('10:00:00'), high: 100, low: 99 };
  show(poll(stuck));
  applyTick(trade('regular', 110, et('10:00:01')));
  applyTick(trade('regular', 95, et('10:00:02')));
  for (let second = 3; second < 300; second += 1) {
    applyTick(trade('regular', 101, et('10:00:00') + second * 1_000));
    if (second % 15 === 0) show(poll({ ...stuck, asOf: et('10:00:00') + second * 1_000 }));
    wait(1_000);
  }
  assert.equal(live()!.last, 101);
  assert.equal(live()!.high, 110);
  assert.equal(live()!.low, 95);
});

test('the day range keeps every trade the snapshot does not contain yet', (context) => {
  const { show, applyTick, live } = start(context);
  show(poll({ last: 100, quoteTime: et('10:00:00'), high: 100, low: 99 }));
  applyTick(trade('regular', 110, et('10:00:01')));
  applyTick(trade('regular', 90, et('10:00:02')));
  applyTick(trade('regular', 101, et('10:00:03')));
  assert.equal(live()!.high, 110);
  assert.equal(live()!.low, 90);

  // The provider's own range takes over for the trades it has seen.
  show(poll({ last: 90, quoteTime: et('10:00:02'), high: 109, low: 91 }));
  assert.equal(live()!.last, 101);
  assert.equal(live()!.high, 109);
  assert.equal(live()!.low, 91);
});

test('a range the provider does not publish stays unpublished', (context) => {
  const { show, applyTick, live } = start(context);
  show(poll({ last: 100, quoteTime: et('10:00:00'), high: Number.NaN, low: Number.NaN }));
  applyTick(trade('regular', 110, et('10:00:01')));
  assert.ok(Number.isNaN(live()!.high));
});

// Review finding 4.
test('a live quote ends by itself when neither trades nor polls come any more', (context) => {
  const { show, applyTick, live, wait } = start(context);
  show(poll({ last: 100, quoteTime: et('10:00:00') }));
  applyTick(trade('regular', 102, et('10:00:01')));
  assert.equal(live()!.last, 102);
  wait(STOCK_TICK_HOLD_MS - LIVE_QUOTE_FLUSH_MS);
  assert.equal(live()!.last, 102);
  wait(STOCK_TICK_SWEEP_MS);
  assert.equal(live(), undefined);
});

test('trades without a poll row run out of their previous close', (context) => {
  const { show, applyTick, live, wait } = start(context);
  show(poll({ last: 100, quoteTime: et('10:00:00') }));
  const startedAt = Date.now();
  let liveUntil = 0;
  for (let second = 1; second <= 50 * 60; second += 1) {
    applyTick(trade('regular', 100 + second / 100, et('10:00:00') + second * 1_000));
    wait(1_000);
    if (live()) liveUntil = Date.now();
  }
  assert.ok(liveUntil - startedAt >= STOCK_TICK_HOLD_MS);
  assert.ok(liveUntil - startedAt <= STOCK_SNAPSHOT_MAX_AGE_MS + 2 * STOCK_TICK_SWEEP_MS);

  show(poll({ last: 101, quoteTime: Date.now() }));
  applyTick(trade('regular', 102, Date.now() + 1_000));
  assert.equal(live()!.last, 102, 'a new poll row starts it again');
});

test('one cached answer repeated for ever does not vouch for its previous close', (context) => {
  const { show, applyTick, live, wait } = start(context);
  const cached = poll({ last: 100, quoteTime: et('10:00:00') });
  for (let elapsed = 0; elapsed <= STOCK_SNAPSHOT_MAX_AGE_MS; elapsed += 5_000) {
    show(cached);
    applyTick(trade('regular', 102, et('10:00:01') + elapsed));
    wait(5_000);
  }
  applyTick(trade('regular', 103, et('10:00:02') + STOCK_SNAPSHOT_MAX_AGE_MS));
  assert.equal(live(), undefined);
});

test('a provider that only answers older figures is believed after the snapshot runs out', (context) => {
  const { show, wait } = start(context);
  show(poll({ last: 102, quoteTime: et('10:05:00'), asOf: et('10:05:00') }));
  const older = { last: 100, quoteTime: et('10:00:00') };
  assert.equal(show(poll({ ...older, asOf: et('10:05:05') })).last, 102);
  wait(STOCK_SNAPSHOT_MAX_AGE_MS + 1);
  assert.equal(show(poll({ ...older, asOf: et('10:07:10') })).last, 100);
});

test('a symbol taken off the list is forgotten', (context) => {
  const { applySnapshots, applyTick, live, retain } = start(context);
  const other = 'STOCK:MSFT';
  applySnapshots([
    poll({ last: 100, quoteTime: et('10:00:00') }),
    poll({ last: 500, quoteTime: et('10:00:00'), symbol: other }),
  ]);
  applyTick(trade('regular', 102, et('10:00:01')));
  applyTick({ ...trade('regular', 502, et('10:00:01')), symbol: other });
  assert.equal(live(other)!.last, 502);

  retain([SYMBOL]);
  assert.equal(live(other), undefined);
  assert.equal(live()!.last, 102);
  applyTick({ ...trade('regular', 503, et('10:00:02')), symbol: other });
  assert.equal(live(other), undefined);
});

test('an older poll does not pull a tick back, and a poll with a later trade wins at once', (context) => {
  const { show, applyTick, live } = start(context);
  show(poll({ last: 200, quoteTime: et('10:00:00') }));
  applyTick(trade('regular', 205, et('10:00:10')));
  show(poll({ last: 201, quoteTime: et('10:00:05') }));
  assert.equal(live()!.last, 205);
  show(poll({ last: 206, quoteTime: et('10:00:12') }));
  assert.equal(live()!.last, 206);
  applyTick(trade('regular', 207, et('10:00:11')));
  assert.equal(live()!.last, 206, 'older than the trade the poll brought');
  applyTick(trade('regular', 208, et('10:00:13')));
  assert.equal(live()!.last, 208);
});

test('a long gap between regular trades waits for the poll', (context) => {
  const { show, applyTick, live } = start(context);
  show(poll({ last: 200, quoteTime: et('10:00:00') }));
  applyTick(trade('regular', 205, et('10:00:00') + STOCK_TICK_MAX_GAP_MS + 1));
  assert.equal(live(), undefined);
});
