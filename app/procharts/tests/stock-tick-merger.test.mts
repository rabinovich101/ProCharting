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
import type { WatchlistQuote } from '../features/chart/types/watchlist.ts';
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
  extendedTime?: number | null;
  extendedAsOf?: number | null;
  timeZone?: string | null;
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
  extendedTime = null,
  extendedAsOf = asOf,
  timeZone = 'America/New_York',
  high = 1_000,
  low = 1,
  symbol = SYMBOL,
}: Poll): StockSnapshot => ({
  symbol,
  previousClose,
  quoteTime,
  asOf,
  hasExtended,
  extendedTime,
  extendedAsOf,
  exchangeTimeZone: timeZone,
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
  /** What the workspace keeps as the polled quote, with what runs out by itself. */
  const polled = new Map<string, WatchlistQuote>();
  merger.onExpired((quotes) => quotes.forEach((quote, symbol) => polled.set(symbol, quote)));
  return {
    ...merger,
    store,
    polled: (symbol = SYMBOL) => polled.get(symbol),
    show: (snapshot: StockSnapshot) => {
      const quote = merger.applySnapshots([snapshot]).get(snapshot.symbol)!;
      polled.set(snapshot.symbol, quote);
      return quote;
    },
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

// Second review, finding 1: the provider lags for longer than a snapshot lasts.
test("a lagging provider never brings back yesterday's previous close, however long it lags", (context) => {
  const { show, applyTick, live, wait } = start(context, et('09:30:07'));
  const today = { last: 102, previousClose: 100, quoteTime: et('09:30:03') };
  show(poll({ ...today, asOf: et('09:30:07') }));
  for (let elapsed = 5; elapsed <= 600; elapsed += 5) {
    wait(5_000);
    const shown = show(
      poll({
        last: 100,
        previousClose: 95,
        quoteTime: et('16:00:00', '2027-01-04'),
        asOf: et('09:30:07') + Math.floor(elapsed / 15) * 15_000,
      }),
    );
    assert.equal(shown.last, 102, `${elapsed}s`);
    assert.equal(percent(shown.changePercent), '2.00', `${elapsed}s`);
    applyTick(trade('regular', 104, et('09:30:07') + elapsed * 1_000));
  }
  assert.equal(live()!.last, 104);
  assert.equal(percent(live()!.changePercent), '4.00');
  const recovered = { ...today, last: 105, quoteTime: et('09:40:10') };
  assert.equal(show(poll(recovered)).change, 5);
});

test('trades stop half an hour after the last trade a poll has confirmed', (context) => {
  const { show, applyTick, live, wait } = start(context);
  const stuck = { last: 100, quoteTime: et('10:00:00') };
  for (let elapsed = 0; elapsed < STOCK_TICK_MAX_GAP_MS; elapsed += 30_000) {
    show(poll({ ...stuck, asOf: et('10:00:00') + elapsed }));
    applyTick(trade('regular', 101 + elapsed / 1e7, et('10:00:00') + elapsed + 1));
    assert.ok(live(), `${elapsed}`);
    wait(30_000 - LIVE_QUOTE_FLUSH_MS);
  }
  applyTick(trade('regular', 110, et('10:30:00') + 1));
  assert.notEqual(live()?.last, 110, 'a stream of trades does not carry itself past the gap');
});

test('a wrong trade time is got rid of without giving up the previous close', (context) => {
  const { show, wait, applyTick } = start(context);
  const row = { previousClose: 95, asOf: et('10:00:00') };
  // Stamped in the future: nobody waits for that time to come.
  show(poll({ ...row, last: 102, quoteTime: et('10:00:50') }));
  assert.equal(
    show(poll({ ...row, last: 101, quoteTime: et('09:59:00'), asOf: et('10:00:05') })).last,
    102,
  );
  assert.equal(
    show(poll({ ...row, last: 101, quoteTime: et('09:58:00'), asOf: et('09:58:30') })).last,
    102,
    'an older answer proves nothing',
  );
  // Ahead of the truth by minutes: the same day and previous close, after two minutes of denial.
  wait(STOCK_SNAPSHOT_MAX_AGE_MS + 1);
  const denial = { last: 101, quoteTime: et('09:59:00'), asOf: et('10:02:05') };
  assert.equal(show(poll({ ...row, ...denial, previousClose: 94 })).last, 102);
  assert.equal(show(poll({ ...row, ...denial })).last, 101);

  // A streamed trade at the held time proves it right.
  show(poll({ ...row, last: 103, quoteTime: et('10:03:00'), asOf: et('10:03:01') }));
  applyTick(trade('regular', 103.5, et('10:03:02')));
  wait(STOCK_SNAPSHOT_MAX_AGE_MS + 1);
  assert.equal(show(poll({ ...row, ...denial, asOf: et('10:05:30') })).last, 103);
});

test('a trade time ahead of a newer answer is given up at once', (context) => {
  const { show } = start(context);
  // An older server does not say when it asked, so only the next release's answer shows it up.
  show(poll({ last: 102, previousClose: 100, quoteTime: et('12:00:00'), asOf: null }));
  const dated = { last: 101, previousClose: 95, quoteTime: et('09:59:00'), asOf: et('10:00:05') };
  assert.equal(show(poll(dated)).last, 101);
});

test('a quiet stock is confirmed by every new answer, though its trade time stands still', (context) => {
  const { show, wait } = start(context);
  const quiet = { last: 102, previousClose: 100, quoteTime: et('10:00:00') };
  for (let elapsed = 0; elapsed <= STOCK_SNAPSHOT_MAX_AGE_MS + 10_000; elapsed += 5_000) {
    show(poll({ ...quiet, asOf: et('10:00:01') + elapsed }));
    wait(5_000);
  }
  const lagging = { ...quiet, last: 101, quoteTime: et('09:59:00'), asOf: et('10:02:20') };
  assert.equal(show(poll(lagging)).last, 102);
});

test("undated answers do not open the door to yesterday's figures", (context) => {
  const { show, wait } = start(context, et('09:30:07'));
  show(poll({ last: 102, previousClose: 100, quoteTime: et('09:30:03') }));
  let asOf = et('09:30:07');
  const next = (figures: Omit<Poll, 'asOf'>) => {
    wait(15_000);
    asOf += 15_000;
    return show(poll({ ...figures, asOf }));
  };
  for (let answer = 0; answer < 10; answer += 1) {
    next({ last: 102.5, previousClose: 100, quoteTime: null });
  }
  const yesterday = { last: 100, previousClose: 95, quoteTime: et('16:00:00', '2027-01-04') };
  for (let answer = 0; answer < 10; answer += 1) {
    assert.equal(next(yesterday).last, 102.5);
  }
  assert.equal(next({ last: 103, previousClose: 100, quoteTime: null }).last, 103);
});

/** Answers 15s apart, as the server's cache lets them through. */
const startAnswers = (context: TestContext, from: number) => {
  const harness = start(context, from);
  let asOf = from - 15_000;
  return {
    ...harness,
    next: (figures: Omit<Poll, 'asOf'>) => {
      harness.wait(15_000);
      asOf += 15_000;
      return harness.show(poll({ ...figures, asOf }));
    },
  };
};

test('a list left for a moment while the provider lags still knows better', (context) => {
  const { next, retain, retainLive, wait } = startAnswers(context, et('09:30:15'));
  const yesterday = { last: 100, previousClose: 95, quoteTime: et('16:00:00', '2027-01-04') };
  next({ last: 102, previousClose: 100, quoteTime: et('09:30:03') });
  assert.equal(next(yesterday).last, 102);
  retainLive([]);
  retain([]);
  wait(3_000);
  retain([SYMBOL]);
  assert.equal(next(yesterday).last, 102);

  // Nothing is kept for longer than a snapshot lasts.
  retain([]);
  wait(STOCK_SNAPSHOT_MAX_AGE_MS + STOCK_TICK_SWEEP_MS);
  assert.equal(next(yesterday).last, 100);
});

// Third review: Friday and Monday both closed at 100, so both previous closes are 100.
test("a flat day does not pass Monday's close off as Tuesday's price", (context) => {
  const { next, applyTick, live } = startAnswers(context, et('09:30:07'));
  const tuesday = { previousClose: 100 };
  const monday = { last: 100, previousClose: 100, quoteTime: et('16:00:00', '2027-01-04') };
  assert.equal(next({ ...tuesday, last: 102, quoteTime: et('09:30:03') }).changePercent, 2);
  for (let answer = 0; answer < 10; answer += 1) {
    next({ ...tuesday, last: 102.5, quoteTime: null });
  }
  for (let answer = 1; answer <= 40; answer += 1) {
    const shown = next(monday);
    assert.equal(shown.last, 102.5, `answer ${answer}`);
    assert.equal(percent(shown.changePercent), '2.50');
    applyTick(trade('regular', 102.6, et('09:32:50') + answer * 15_000));
    assert.equal(live(), undefined, 'an undated snapshot is no base for trades');
  }
  const fresh = next({ ...tuesday, last: 103, quoteTime: et('09:43:00') });
  assert.equal(fresh.last, 103);
  assert.equal(percent(fresh.changePercent), '3.00');
});

test('a flat day does not help a lagging provider against a dated price either', (context) => {
  const { next } = startAnswers(context, et('09:30:07'));
  next({ last: 102, previousClose: 100, quoteTime: et('09:30:03') });
  for (let answer = 1; answer <= 40; answer += 1) {
    const monday = { last: 100, previousClose: 100, quoteTime: et('16:00:00', '2027-01-04') };
    assert.equal(next(monday).last, 102, `answer ${answer}`);
  }
});

/**
 * Every sequence of up to three phases of answers 15s apart, each one or ten answers long, after a
 * normal Monday and after a flat one. Ten answers outlast the two minutes a contradiction waits.
 */
test('whatever the order of answers, an earlier day stays gone and a healthy provider gets through', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const mondayClose = et('16:00:00', '2027-01-04');
  const kinds = [
    { name: 'Monday dated', day: 1, last: 100, quoteTime: mondayClose },
    { name: 'Monday undated', day: 1, last: 100, quoteTime: null },
    { name: 'Tuesday undated 102.5', day: 2, last: 102.5, quoteTime: null },
    { name: 'Tuesday undated 102.7', day: 2, last: 102.7, quoteTime: null },
    // Back at Monday's close: only the change tells the two days apart.
    { name: 'Tuesday undated 100', day: 2, last: 100, quoteTime: null },
    { name: 'Tuesday 10:00', day: 2, last: 102, quoteTime: et('10:00:00') },
    { name: 'Tuesday 10:01', day: 2, last: 103, quoteTime: et('10:01:00') },
  ] as const;
  const phases = kinds.flatMap((kind) => [1, 10].map((length) => ({ kind, length })));
  const sequences = [
    ...phases.map((first) => [first]),
    ...phases.flatMap((first) => phases.map((second) => [first, second])),
    ...phases.flatMap((first) =>
      phases.flatMap((second) => phases.map((third) => [first, second, third])),
    ),
  ];

  for (const mondayPreviousClose of [95, 100]) {
    for (const hasTrade of [false, true]) {
      for (const sequence of sequences) {
        let time = et('10:02:00');
        const merger = createStockTickMerger({ push: () => {}, drop: () => {} }, () => time);
        const label = [
          `previous close ${mondayPreviousClose}, trade ${hasTrade}:`,
          ...sequence.map(({ kind, length }) => `${length}x ${kind.name}`),
        ].join(' ');
        let shown = { last: Number.NaN, change: Number.NaN };
        let newestTrade = 0;
        for (const { kind, length } of sequence) {
          for (let answer = 0; answer < length; answer += 1) {
            time += 15_000;
            const { last, quoteTime, day } = kind;
            const previousClose = day === 1 ? mondayPreviousClose : 100;
            const before = shown;
            const quote = merger
              .applySnapshots([poll({ last, previousClose, quoteTime, asOf: time })])
              .get(SYMBOL)!;
            shown = { last: quote.last, change: quote.change };
            // A price and its change are always from one answer.
            const mondayChange = 100 - mondayPreviousClose;
            const isOfMonday = shown.last === 100 && shown.change === mondayChange;
            assert.ok(isOfMonday || shown.change === shown.last - 100, label);
            const wasOfTuesday = before.last > 100 || before.change !== mondayChange;
            if (kind.name === 'Monday dated' && wasOfTuesday && newestTrade > 0) {
              assert.deepEqual(shown, before, `${label}: Monday's close came back`);
            }
            newestTrade = Math.max(newestTrade, quoteTime ?? 0);
            if (hasTrade && quoteTime !== null && day === 2) {
              merger.applyTick(trade('regular', last, quoteTime));
            }
          }
        }
        const final = sequence.at(-1)!;
        const isNewest = final.kind.quoteTime === null || final.kind.quoteTime >= newestTrade;
        if (final.length === 10 && final.kind.day === 2 && isNewest) {
          const { last } = final.kind;
          assert.deepEqual(
            shown,
            { last, change: last - 100 },
            `${label}: a healthy provider did not get through`,
          );
        }
      }
    }
  }
});

test('the only dated trade is Monday\'s, and the flat close still does not come back', (context) => {
  const { next } = startAnswers(context, et('09:29:00'));
  const monday = { last: 100, previousClose: 100, quoteTime: et('16:00:00', '2027-01-04') };
  next(monday);
  for (let answer = 0; answer < 10; answer += 1) {
    next({ last: 102.5, previousClose: 100, quoteTime: null });
  }
  for (let answer = 1; answer <= 40; answer += 1) {
    assert.equal(next(monday).last, 102.5, `answer ${answer}`);
  }
  // Nor does a close the provider re-dates by a few seconds.
  assert.equal(next({ ...monday, quoteTime: monday.quoteTime + 5_000 }).last, 102.5);
  assert.equal(next({ last: 103, previousClose: 100, quoteTime: et('09:44:00') }).last, 103);
});

test('a healthy provider corrects wrong undated figures within minutes, also over a weekend', (context) => {
  // Undated answers on Friday evening, or on Saturday: neither makes the figures Saturday's.
  for (const from of [et('16:10:00', '2027-01-08'), et('11:00:00', '2027-01-09')]) {
    const { next } = startAnswers(context, from);
    const session = from < et('20:00:00', '2027-01-08') ? 'post' : 'closed';
    const close = { last: 102.1, quoteTime: et('16:00:00', '2027-01-08'), session } as const;
    next({ ...close, previousClose: 100.05 });
    for (let answer = 0; answer < 10; answer += 1) {
      next({ last: 102.5, previousClose: 100.05, quoteTime: null, session });
    }
    // The close comes back with the official previous close.
    let shown = { last: 0, change: 0 };
    for (let answer = 0; answer < 9; answer += 1) shown = next({ ...close, previousClose: 100.15 });
    assert.equal(shown.last, 102.1, session);
    assert.equal(shown.change.toFixed(2), '1.95');
    context.mock.timers.reset();
  }
});

test("a price back at yesterday's close keeps today's change against a lagging answer", (context) => {
  const { next } = startAnswers(context, et('09:29:00'));
  const monday = { last: 100, previousClose: 95, quoteTime: et('16:00:00', '2027-01-04') };
  const today = { last: 100, previousClose: 100, quoteTime: null };
  assert.equal(next(monday).change, 5);
  for (let answer = 0; answer < 10; answer += 1) next(today);
  for (let answer = 1; answer <= 40; answer += 1) {
    assert.equal(next(answer % 6 === 0 ? today : monday).change, 0, `answer ${answer}`);
  }
  assert.equal(next({ ...today, last: 101 }).change, 1);
});

test('undated answers of an older server are not filed under the day of a fast browser clock', (context) => {
  // 15:00 in New York, and ten hours later in the browser.
  const { show, wait } = start(context, et('15:00:00') + 10 * 3_600_000);
  const row = { previousClose: 100, asOf: null };
  show(poll({ ...row, last: 102, quoteTime: et('15:00:00') }));
  for (let answer = 0; answer < 10; answer += 1) {
    wait(15_000);
    show(poll({ ...row, last: 102.5, quoteTime: null }));
  }
  assert.equal(show(poll({ ...row, last: 103, quoteTime: et('15:02:40') })).last, 103);
  const dated = { last: 104, previousClose: 100, quoteTime: et('15:03:00') };
  assert.equal(show(poll(dated)).last, 104);
});

test("yesterday's figures without a date do not replace today's without one", (context) => {
  const { next } = startAnswers(context, et('10:00:05'));
  const today = { last: 102, previousClose: 100 };
  next({ ...today, quoteTime: et('10:00:03') });
  for (let answer = 0; answer < 9; answer += 1) next({ ...today, quoteTime: null });
  const yesterday = { last: 100, previousClose: 95, quoteTime: null };
  assert.equal(next(yesterday).last, 102);
  assert.equal(next({ ...today, last: 102.7, quoteTime: null }).last, 102.7);
  assert.equal(next(yesterday).last, 102.7);
  assert.equal(next({ ...today, last: 103, quoteTime: et('10:02:40') }).last, 103);
});

test('an undated answer waits two minutes, and so does one with a corrected previous close', (context) => {
  const { next } = startAnswers(context, et('10:00:05'));
  next({ last: 102, previousClose: 100.05, quoteTime: et('10:00:03') });
  const undated = { last: 102.5, previousClose: 100.05, quoteTime: null };
  for (let answer = 1; answer <= 8; answer += 1) {
    assert.equal(next(undated).last, 102, `answer ${answer}`);
  }
  assert.equal(next(undated).last, 102.5);

  const corrected = { ...undated, last: 102.6, previousClose: 100.15 };
  for (let answer = 1; answer <= 8; answer += 1) {
    assert.equal(next(corrected).last, 102.5, `corrected answer ${answer}`);
  }
  assert.equal(next(corrected).last, 102.6);
});

test('a symbol back on the list is remembered through an outage, and its last trade shows again', (context) => {
  const { show, applyTick, live, retain, retainLive, wait } = start(context, et('10:00:05'));
  const row = { last: 102, previousClose: 100, quoteTime: et('10:00:03') };
  show(poll({ ...row, asOf: et('10:00:05') }));
  applyTick(trade('regular', 103, et('10:00:06')));
  assert.equal(live()!.last, 103);
  const leaveAndReturn = () => {
    retainLive([]);
    retain([]);
    assert.equal(live(), undefined);
    wait(3_000);
    retain([SYMBOL]);
  };
  leaveAndReturn();
  show(poll({ ...row, asOf: et('10:00:05') }));
  applyTick(trade('regular', 103, et('10:00:06')));
  assert.equal(live()!.last, 103, 'the relay repeats the last trade to a new stream');

  leaveAndReturn();
  wait(STOCK_SNAPSHOT_MAX_AGE_MS + STOCK_TICK_SWEEP_MS);
  const yesterday = { last: 100, previousClose: 95, quoteTime: et('16:00:00', '2027-01-04') };
  assert.equal(show(poll({ ...yesterday, asOf: et('10:02:30') })).last, 102);
});

test('undated figures are not undone by the trade they came after, or an earlier one', (context) => {
  const { next } = startAnswers(context, et('10:00:05'));
  const dated = { last: 102, previousClose: 100, quoteTime: et('10:00:03') };
  next(dated);
  for (let answer = 0; answer < 9; answer += 1) {
    next({ last: 102.5, previousClose: 100, quoteTime: null });
  }
  assert.equal(next(dated).last, 102.5);
  assert.equal(next({ ...dated, last: 101, quoteTime: et('09:59:50') }).last, 102.5);
  // An undated answer goes on, and one that dates the same price again is taken at its word.
  assert.equal(next({ last: 102, previousClose: 100, quoteTime: null }).last, 102);
  assert.equal(next(dated).last, 102);
  assert.equal(next({ ...dated, last: 101, quoteTime: et('09:59:50') }).last, 102);
});

test('a wrong trade time is got rid of after undated answers too', (context) => {
  const { next } = startAnswers(context, et('10:00:05'));
  const row = { previousClose: 100 };
  next({ ...row, last: 102, quoteTime: et('10:00:30') });
  for (let answer = 0; answer < 9; answer += 1) next({ ...row, last: 102.5, quoteTime: null });
  // The same day and previous close, denied for over two minutes without another undated answer.
  const denial = { ...row, last: 101, quoteTime: et('10:00:10') };
  for (let answer = 1; answer <= 8; answer += 1) {
    assert.equal(next(denial).last, 102.5, `answer ${answer}`);
  }
  assert.equal(next(denial).last, 101);
});

test('an older server is not trusted with a trade time days ahead', (context) => {
  const { show } = start(context);
  show(poll({ last: 102, quoteTime: et('10:00:00', '2027-03-01'), asOf: null }));
  assert.equal(show(poll({ last: 101, quoteTime: et('09:59:00'), asOf: null })).last, 101);
});

test('the day is the exchange\'s, and a session inside one day is told by its previous close', (context) => {
  const { show, wait } = start(context, Date.parse('2027-01-05T22:59:00Z'));
  // Sydney opens at 23:00 UTC, on the next local day but the same UTC one.
  const sydney = { symbol: 'STOCK:BHP.AX', timeZone: 'Australia/Sydney', previousClose: 40 };
  const open = Date.parse('2027-01-05T23:00:05Z');
  show(poll({ ...sydney, last: 42, quoteTime: open }));
  // Foreign exchange rolls at 17:00 New York without a break.
  const euro = { symbol: 'FOREX:EURUSD=X' };
  const rolled = et('17:00:10');
  show(poll({ ...euro, last: 1.15, previousClose: 1.14, quoteTime: rolled }));
  wait(STOCK_SNAPSHOT_MAX_AGE_MS + 1);
  const closed = { last: 40, quoteTime: Date.parse('2027-01-05T05:10:00Z'), asOf: open + 200_000 };
  assert.equal(show(poll({ ...sydney, ...closed })).last, 42);
  const before = { last: 1.14, previousClose: 1.13, quoteTime: rolled - 20_000 };
  assert.equal(show(poll({ ...euro, ...before, asOf: rolled + 200_000 })).last, 1.15);
});

test('an answer without a date replaces a held one only of the same previous close or an earlier day', (context) => {
  const { show, wait } = start(context);
  show(poll({ last: 102, previousClose: 100, quoteTime: et('10:00:00') }));
  const undated = { last: 90, previousClose: 95, quoteTime: null };
  wait(STOCK_SNAPSHOT_MAX_AGE_MS + 1);
  assert.equal(show(poll({ ...undated, asOf: et('10:03:00') })).last, 102);
  assert.equal(show(poll({ ...undated, previousClose: 100, asOf: et('10:03:05') })).last, 90);

  show(poll({ last: 103, previousClose: 100, quoteTime: et('15:59:00'), asOf: et('15:59:05') }));
  wait(STOCK_SNAPSHOT_MAX_AGE_MS + 1);
  const nextDay = et('09:31:00', '2027-01-06');
  assert.equal(show(poll({ ...undated, last: 104, previousClose: 103, asOf: nextDay })).change, 1);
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

  // The next morning is 'pre' again.
  show(poll({ ...row, asOf: et('08:02:30'), extendedChangePercent: 3 }));
  wait(24 * 3_600_000);
  assert.equal(readPlain(), undefined);

  // One cached answer, served for every poll, renews nothing.
  const cached = poll({ ...row, asOf: Date.now() + 1, extendedChangePercent: 3 });
  let shown = show(cached).extendedChangePercent;
  assert.equal(shown, 3);
  for (let elapsed = 0; elapsed <= STOCK_SNAPSHOT_MAX_AGE_MS; elapsed += 5_000) {
    wait(5_000);
    shown = show(cached).extendedChangePercent;
  }
  assert.equal(shown, undefined);
});

test('a polled Ext% runs out by itself when no poll is answered any more', (context) => {
  const { show, wait, polled, retain } = start(context, et('17:00:00'));
  const row = { last: 100, quoteTime: et('16:00:00'), session: 'post' } as const;
  show(poll({ ...row, asOf: et('17:00:00'), extendedChangePercent: 3 }));
  wait(STOCK_SNAPSHOT_MAX_AGE_MS);
  assert.equal(polled()!.extendedChangePercent, 3);
  wait(STOCK_TICK_SWEEP_MS);
  assert.equal(polled()!.extendedChangePercent, undefined);
  assert.equal(polled()!.last, 100);

});

test('a row that leaves the list and comes back in an outage loses its Ext% all the same', (context) => {
  const { show, wait, polled, retain } = start(context, et('17:00:00'));
  const row = { last: 100, quoteTime: et('16:00:00'), session: 'post' } as const;
  show(poll({ ...row, asOf: et('17:00:00'), extendedChangePercent: 3 }));
  wait(60_000);
  retain([]);
  wait(30_000);
  assert.equal(polled()!.extendedChangePercent, 3);
  retain([SYMBOL]);
  wait(30_000 + STOCK_TICK_SWEEP_MS);
  assert.equal(polled()!.extendedChangePercent, undefined);

  // Back in time, it goes on where it was: a plain poll does not blank it.
  show(poll({ ...row, asOf: et('17:05:00'), extendedChangePercent: 4 }));
  retain([]);
  retain([SYMBOL]);
  const plain = show(poll({ ...row, asOf: et('17:05:05'), hasExtended: false }));
  assert.equal(plain.extendedChangePercent, 4);
});

// Second review, the delayed trade: the polled price is the newer one and has to know it.
test('a delayed extended trade loses to a polled print made after it', (context) => {
  for (const [session, tradedAt, printedAt, answeredAt] of [
    ['pre', '07:00:00', '09:19:00', '09:20:00'],
    ['post', '16:10:00', '18:19:00', '18:20:00'],
  ] as const) {
    const quoteTime = session === 'pre' ? et('16:00:00', '2027-01-04') : et('16:00:00');
    const row = { last: 100, quoteTime, session };
    const print = (percentage: number, minutes: number) => ({
      asOf: et(answeredAt) + minutes * 60_000,
      extendedTime: et(printedAt) + minutes * 60_000,
      extendedChangePercent: percentage,
    });
    const { show, applyTick, live, polled, wait } = start(context, et(answeredAt));
    show(poll({ ...row, ...print(3, 0) }));
    applyTick(trade(session, 99, et(tradedAt)));
    assert.equal(live(), undefined, session);
    assert.equal(polled()!.extendedChangePercent, 3);
    show(poll({ ...row, ...print(4, 1) }));
    assert.equal(polled()!.extendedChangePercent, 4);

    // A reconnected stream reports it again, and nothing newer is polled for a while.
    wait(3 * 60_000);
    show(poll({ ...row, asOf: et(answeredAt) + 4 * 60_000, hasExtended: false }));
    applyTick(trade(session, 99, et(tradedAt)));
    assert.equal(live(), undefined, `${session}, after the polled print ran out`);
    context.mock.timers.reset();
  }
});

test('a trade reported hours late is not a price even when no poll asks for Ext%', (context) => {
  const { show, applyTick, live } = start(context, et('09:20:00'));
  const row = { last: 100, quoteTime: et('16:00:00', '2027-01-04'), session: 'pre' } as const;
  show(poll({ ...row, asOf: et('09:20:00'), hasExtended: false }));
  applyTick(trade('pre', 99, et('07:00:00')));
  assert.equal(live(), undefined);
  applyTick(trade('pre', 102, et('09:19:58')));
  assert.equal(live()!.extendedChangePercent, 2);
});

test('a newer polled print replaces an older streamed trade, and a newer trade takes it back', (context) => {
  const { show, applyTick, live } = start(context, et('09:10:00'));
  const row = { last: 100, quoteTime: et('16:00:00', '2027-01-04'), session: 'pre' } as const;
  show(poll({ ...row, asOf: et('09:10:00'), extendedTime: et('09:09:00'), extendedChangePercent: 1 }));
  applyTick(trade('pre', 102, et('09:10:05')));
  assert.equal(live()!.extendedChangePercent, 2);
  const next = { asOf: et('09:11:30'), extendedTime: et('09:11:00'), extendedChangePercent: 4 };
  show(poll({ ...row, ...next }));
  assert.equal(live()!.extendedChangePercent, 4);
  applyTick(trade('pre', 101, et('09:10:59')));
  assert.equal(live()!.extendedChangePercent, 4);
  applyTick(trade('pre', 105, et('09:11:31')));
  assert.equal(live()!.extendedChangePercent, 5);
});

test('a one-minute candle holds every trade of its minute, up to when it was asked for', (context) => {
  const row = { last: 100, quoteTime: et('16:00:00', '2027-01-04'), session: 'pre' } as const;
  const candle = { extendedTime: et('09:19:00'), extendedChangePercent: 3 };
  const readWinner = (asked: string, traded: string, extendedTime = candle.extendedTime) => {
    const { show, applyTick, live, polled } = start(context, et(asked));
    show(poll({ ...row, ...candle, asOf: et(asked), extendedTime }));
    applyTick(trade('pre', 102, et(traded)));
    const winner = live()?.extendedChangePercent === 2 ? 'trade' : 'poll';
    assert.equal(polled()!.extendedChangePercent, 3);
    context.mock.timers.reset();
    return winner;
  };
  assert.equal(readWinner('09:20:30', '09:19:45'), 'poll', 'the candle closed after that trade');
  assert.equal(readWinner('09:20:30', '09:20:00'), 'trade');
  // Asked inside the minute: the candle cannot hold what came later.
  assert.equal(readWinner('09:19:30', '09:19:10'), 'poll');
  assert.equal(readWinner('09:19:30', '09:19:35'), 'trade');
  // The last seconds before the question are the socket's: the chart trails it.
  assert.equal(readWinner('09:19:30', '09:19:25'), 'trade');
  assert.equal(readWinner('09:19:30', '09:18:59'), 'poll');
  // A time off the minute covers that second, not a minute.
  const exact = et('09:19:07');
  assert.equal(readWinner('09:20:00', '09:19:07', exact), 'poll');
  assert.equal(readWinner('09:20:00', '09:19:08', exact), 'trade');
});

test('a lagging provider does not bring back an earlier extended print', (context) => {
  const { show, wait } = start(context, et('09:20:00'));
  const row = { last: 100, quoteTime: et('16:00:00', '2027-01-04'), session: 'pre' } as const;
  show(poll({ ...row, asOf: et('09:20:00'), extendedTime: et('09:19:37'), extendedChangePercent: 3 }));
  const lagging = { extendedTime: et('09:10:00'), extendedChangePercent: 1 };
  assert.equal(show(poll({ ...row, ...lagging, asOf: et('09:20:15') })).extendedChangePercent, 3);
  // The provider re-dates a print to the start of its minute once the minute is over.
  const redated = { asOf: et('09:20:30'), extendedTime: et('09:19:00'), extendedChangePercent: 3.1 };
  assert.equal(show(poll({ ...row, ...redated })).extendedChangePercent, 3.1);
  // The lag confirms nothing, so the held print runs out while it lasts.
  let late: number | undefined = 3.1;
  for (let elapsed = 5_000; elapsed <= STOCK_SNAPSHOT_MAX_AGE_MS + 5_000; elapsed += 5_000) {
    wait(5_000);
    late = show(poll({ ...row, ...lagging, asOf: et('09:20:30') + elapsed })).extendedChangePercent;
    assert.notEqual(late, 1, `${elapsed}`);
  }
  assert.equal(late, undefined, 'neither the old print nor a stale one');
});

test('a quiet stock keeps its Ext% when the chart comes without its quote row', (context) => {
  const { show, wait, polled } = start(context, et('09:20:00'));
  const row = { last: 100, quoteTime: et('16:00:00', '2027-01-04'), session: 'pre' } as const;
  // The quote row carries the time of the question; the last trade was at 09:10.
  show(poll({ ...row, asOf: et('09:20:00'), extendedTime: et('09:20:07'), extendedChangePercent: 3 }));
  for (let elapsed = 5_000; elapsed <= 600_000; elapsed += 5_000) {
    wait(5_000);
    assert.equal(polled()!.extendedChangePercent, 3, `before the answer at ${elapsed}`);
    const candle = { extendedTime: et('09:10:00'), extendedChangePercent: 3 };
    const shown = show(poll({ ...row, ...candle, asOf: et('09:20:00') + elapsed }));
    assert.equal(shown.extendedChangePercent, 3, `${elapsed}`);
  }
});

test('a quote row stamped on a full minute is still not a candle', (context) => {
  const row = { last: 100, quoteTime: et('16:00:00', '2027-01-04'), session: 'pre' } as const;
  for (const sinceMinuteMs of [-100, 0, 400, 2_000]) {
    const { show, applyTick, live, wait } = start(context, et('09:19:45'));
    show(poll({ ...row, asOf: et('09:19:45'), extendedTime: et('09:19:45'), extendedChangePercent: 2 }));
    applyTick(trade('pre', 104, et('09:19:57')));
    const quoteRow = { extendedTime: et('09:20:00'), extendedChangePercent: 3 };
    show(poll({ ...row, ...quoteRow, asOf: et('09:20:00') + sinceMinuteMs }));
    assert.equal(live()!.extendedChangePercent, 4, `asked ${sinceMinuteMs}ms after the minute`);

    // The next charts come without it and end with the last real candle.
    const candle = { extendedTime: et('09:19:00'), extendedChangePercent: 3.2 };
    let shown: number | undefined;
    for (let elapsed = 15_000; elapsed <= STOCK_SNAPSHOT_MAX_AGE_MS + 30_000; elapsed += 15_000) {
      wait(15_000);
      shown = show(poll({ ...row, ...candle, asOf: et('09:20:00') + elapsed })).extendedChangePercent;
    }
    assert.equal(shown, 3.2, 'the candle is believed once the quote row ran out');
    context.mock.timers.reset();
  }
});

test('the quote row is stamped when it was asked for and does not hide a trade just before', (context) => {
  const { show, applyTick, live } = start(context, et('18:20:10'));
  const row = { last: 100, quoteTime: et('16:00:00'), session: 'post' } as const;
  const asked = (clock: string, percentage: number) =>
    poll({
      ...row,
      asOf: et(clock),
      extendedTime: et(clock),
      extendedChangePercent: percentage,
    });
  show(asked('18:20:10', 2.9));
  applyTick(trade('post', 105, et('18:20:25')));
  show(asked('18:20:31', 3));
  assert.equal(live()!.extendedChangePercent, 5, 'the chart trails the socket');
  show(asked('18:20:46', 3));
  assert.equal(live()!.extendedChangePercent, 3, 'by then it has the trade, or a later one');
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

test("the answer's own dates for the extended print reach the merger", (context) => {
  const { applySnapshots } = start(context, et('09:20:00'));
  const row = { session: 'pre', quoteTime: et('16:00:00', '2027-01-04') };
  const fresh = readAnswer({
    ...row,
    asOf: et('09:20:00'),
    extendedAsOf: et('09:20:04'),
    extendedTime: et('09:19:00'),
    extendedChangePercent: 3,
  });
  assert.equal(fresh[0]!.extendedAsOf, et('09:20:04'));
  applySnapshots(fresh);
  const lagging = readAnswer({
    ...row,
    asOf: et('09:20:15'),
    extendedAsOf: et('09:20:16'),
    extendedTime: et('09:10:00'),
    extendedChangePercent: 1,
  });
  assert.equal(applySnapshots(lagging).get(SYMBOL)!.extendedChangePercent, 3);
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

// Second review, finding 2.
test('the same trade reported again does not keep a quote alive', (context) => {
  const { show, applyTick, live, polled, wait } = start(context, et('16:00:59'));
  const row = { last: 100, quoteTime: et('16:00:00'), session: 'post' } as const;
  show(poll({ ...row, asOf: et('16:00:59') }));
  for (let elapsed = 0; elapsed <= 300; elapsed += 15) {
    applyTick(trade('post', 101, et('16:00:59')));
    if (elapsed >= 15) {
      // Without a time of its own, as an older server sends it.
      show(poll({ ...row, asOf: et('16:00:59') + elapsed * 1_000, extendedChangePercent: 3 }));
    }
    wait(15_000);
    if (elapsed >= 90) {
      assert.equal(live(), undefined, `${elapsed}s`);
      assert.equal(polled()!.extendedChangePercent, 3);
    }
  }
});

test('a repeated regular trade does not keep a dead stream alive either', (context) => {
  const { show, applyTick, live, wait } = start(context);
  for (let elapsed = 0; elapsed <= 300; elapsed += 15) {
    show(poll({ last: 100, quoteTime: et('10:00:00'), asOf: et('10:00:00') + elapsed * 1_000 }));
    applyTick(trade('regular', 101, et('10:00:01')));
    if (elapsed > 90) assert.equal(live(), undefined, `${elapsed}s`);
    wait(15_000);
  }
});

test('different trades of one second count in order; a repeat of any of them does not', (context) => {
  const { show, applyTick, live, wait } = start(context);
  const second = et('10:00:01');
  show(poll({ last: 100, quoteTime: et('10:00:00') }));
  applyTick(trade('regular', 101, second));
  applyTick(trade('regular', 102, second));
  assert.equal(live()!.last, 102);
  wait(60_000);
  applyTick(trade('regular', 101, second));
  applyTick(trade('regular', 102, second));
  assert.equal(live()!.last, 102);
  wait(STOCK_TICK_HOLD_MS - 60_000 + STOCK_TICK_SWEEP_MS);
  assert.equal(live(), undefined, 'held from the first report');
});

test('a symbol that is only selected still polls, but its streamed quote is over', (context) => {
  const { show, applyTick, live, retain, retainLive } = start(context);
  show(poll({ last: 100, quoteTime: et('10:00:00') }));
  applyTick(trade('regular', 101, et('10:00:01')));
  assert.equal(live()!.last, 101);

  // The list changes to MSFT while AAPL stays on the chart.
  retainLive(['STOCK:MSFT']);
  retain(['STOCK:MSFT', SYMBOL]);
  assert.equal(live(), undefined);
  const selected = poll({ last: 100.5, quoteTime: et('10:00:00'), asOf: et('10:00:05'), hasExtended: false });
  assert.equal(show(selected).last, 100.5);
  assert.equal(live(), undefined, 'the poll does not bring the trade back over the newer chart');

  // Back on the list, the provider repeats its last trade and then has a new one.
  applyTick(trade('regular', 101, et('10:00:01')));
  assert.equal(live(), undefined);
  applyTick(trade('regular', 102, et('10:00:09')));
  assert.equal(live()!.last, 102);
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
