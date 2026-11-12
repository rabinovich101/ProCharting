import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getEffectiveTradingHours,
  getExtendedHoursCandleCloseTime,
  getPaneSessionOpenMinutes,
  getPreviousRegularSessionClose,
  getUsEquityMarketSession,
  isRegularSessionBar,
  paneCanShowExtendedHours,
  symbolHasExtendedTradingHours,
} from '../features/chart/lib/extended-hours.ts';
import { drawSessionBands } from '../features/chart/lib/painters/session-bands.ts';
import { PALETTES } from '../features/chart/lib/palettes.ts';
import { effectiveTradingHours, isUsListingTicker } from '../lib/trading-hours.ts';

const HOUR = 60 * 60 * 1000;

test('extended hours exist for US stock listings on intraday timeframes only', () => {
  for (const ticker of ['AAPL', 'F', 'BRK.B', 'AAC.U', 'GOOGL', 'MKC.V']) {
    assert.equal(isUsListingTicker(ticker), true, ticker);
  }
  // Index, futures, forex and the Yahoo spellings of foreign listings.
  for (const ticker of ['^GSPC', 'GC=F', 'EURUSD=X', 'VOD.L', 'LI.V', 'APC.F', 'APC.DE', 'BTCUSDT']) {
    assert.equal(isUsListingTicker(ticker), false, ticker);
  }
  assert.equal(effectiveTradingHours('extended', 'AAPL', '1h'), 'extended');
  assert.equal(effectiveTradingHours('extended', 'AAPL', '1d'), 'regular');
  assert.equal(effectiveTradingHours('extended', 'VOD.L', '5m'), 'regular');
  assert.equal(effectiveTradingHours('regular', 'AAPL', '5m'), 'regular');

  assert.equal(
    getEffectiveTradingHours({ symbol: 'STOCK:AAPL', timeframe: '5m', tradingHours: 'extended' }),
    'extended',
  );
  for (const symbol of ['INDEX:^GSPC', 'BTCUSDT', 'FOREX:EURUSD=X', 'COMMODITY:GC=F']) {
    assert.equal(
      getEffectiveTradingHours({ symbol, timeframe: '5m', tradingHours: 'extended' }),
      'regular',
      symbol,
    );
  }
  assert.equal(
    getEffectiveTradingHours({ symbol: 'STOCK:AAPL', timeframe: '1w', tradingHours: 'extended' }),
    'regular',
  );
  assert.equal(getEffectiveTradingHours({ symbol: 'STOCK:AAPL', timeframe: '5m' }), 'regular');
  assert.equal(symbolHasExtendedTradingHours('STOCK:AAPL'), true);
  assert.equal(symbolHasExtendedTradingHours('INDEX:^GSPC'), false);
});

test('bars take the session of their open, in New York time, across daylight saving', () => {
  const cases: Array<[string, string]> = [
    // Summer (EDT, UTC-4).
    ['2026-08-21T07:59:00Z', 'closed'],
    ['2026-08-21T08:00:00Z', 'pre'],
    ['2026-08-21T13:00:00Z', 'pre'], // the 09:00 hourly bar runs to 10:00 and is pre-market
    ['2026-08-21T13:29:00Z', 'pre'],
    ['2026-08-21T13:30:00Z', 'regular'],
    ['2026-08-21T19:59:00Z', 'regular'],
    ['2026-08-21T20:00:00Z', 'post'],
    ['2026-08-21T23:59:00Z', 'post'],
    ['2026-08-22T00:00:00Z', 'closed'],
    // Winter (EST, UTC-5): post-market crosses the UTC midnight.
    ['2026-11-10T09:00:00Z', 'pre'],
    ['2026-11-10T14:30:00Z', 'regular'],
    ['2026-11-10T21:00:00Z', 'post'],
    ['2026-11-11T00:59:00Z', 'post'],
    ['2026-11-11T01:00:00Z', 'closed'],
    // The day after Thanksgiving closes at 13:00 and its post-market at 17:00.
    ['2026-11-27T17:59:00Z', 'regular'],
    ['2026-11-27T18:00:00Z', 'post'],
    ['2026-11-27T21:59:00Z', 'post'],
    ['2026-11-27T22:00:00Z', 'closed'],
  ];
  for (const [time, session] of cases) {
    assert.equal(getUsEquityMarketSession(Date.parse(time)), session, time);
  }
});

test("early closes follow NYSE's published calendar, 2019-2028", () => {
  // NYSE (2026-2028 published) and the exchange_calendars XNYS rules (2019-2025).
  const earlyCloses = new Set([
    '2019-07-03', '2019-11-29', '2019-12-24',
    '2020-11-27', '2020-12-24',
    '2021-11-26',
    '2022-11-25',
    '2023-07-03', '2023-11-24',
    '2024-07-03', '2024-11-29', '2024-12-24',
    '2025-07-03', '2025-11-28', '2025-12-24',
    '2026-11-27', '2026-12-24',
    '2027-11-26',
    '2028-07-03', '2028-11-24',
  ]);
  for (let day = Date.UTC(2019, 0, 1); day < Date.UTC(2029, 0, 1); day += 24 * HOUR) {
    const date = new Date(day).toISOString().slice(0, 10);
    const weekday = new Date(day).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    // 14:30 New York is regular on a full day and post-market after a 13:00 close.
    const atNewYork1430 = [`${date}T18:30:00Z`, `${date}T19:30:00Z`]
      .map((time) => Date.parse(time))
      .find(
        (time) =>
          new Date(time).toLocaleString('en-US', {
            timeZone: 'America/New_York',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }) === '14:30',
      )!;
    const session = getUsEquityMarketSession(atNewYork1430);
    assert.equal(
      session === 'post',
      earlyCloses.has(date),
      `${date}: expected ${earlyCloses.has(date) ? 'an early close' : 'a full day'}`,
    );
  }
});

test('an extended bar closes at its interval end or the session close, whichever comes first', () => {
  const winter1600 = Date.parse('2026-11-10T21:00:00Z');
  // The 16:00 12h bar ends at 20:00, not at 04:00 the next day.
  assert.equal(
    getExtendedHoursCandleCloseTime(winter1600, 12 * HOUR),
    Date.parse('2026-11-11T01:00:00Z'),
  );
  assert.equal(getExtendedHoursCandleCloseTime(winter1600, HOUR), winter1600 + HOUR);
  // On an early-close day the 16:00 4h bar ends at 17:00.
  assert.equal(
    getExtendedHoursCandleCloseTime(Date.parse('2026-11-27T21:00:00Z'), 4 * HOUR),
    Date.parse('2026-11-27T22:00:00Z'),
  );
  // Summer: the 04:00 12h bar runs its whole 12 hours.
  const summer0400 = Date.parse('2026-08-21T08:00:00Z');
  assert.equal(getExtendedHoursCandleCloseTime(summer0400, 12 * HOUR), summer0400 + 12 * HOUR);
});

test('a pane can show extended hours on a US stock intraday; its hours then count from 04:00', () => {
  assert.equal(paneCanShowExtendedHours({ symbol: 'STOCK:AAPL', timeframe: '15m' }), true);
  assert.equal(paneCanShowExtendedHours({ symbol: 'STOCK:AAPL', timeframe: '1d' }), false);
  assert.equal(paneCanShowExtendedHours({ symbol: 'BTCUSDT', timeframe: '15m' }), false);
  assert.equal(
    getPaneSessionOpenMinutes({ symbol: 'STOCK:AAPL', timeframe: '1h', tradingHours: 'extended' }),
    4 * 60,
  );
  assert.equal(getPaneSessionOpenMinutes({ symbol: 'STOCK:AAPL', timeframe: '1h' }), 9 * 60 + 30);
  assert.equal(
    getPaneSessionOpenMinutes({ symbol: 'STOCK:AAPL', timeframe: '1d', tradingHours: 'extended' }),
    9 * 60 + 30,
  );
});

/** Extended-hours bars of one interval for New York dates, 04:00 to the session close. */
const extendedBars = (dates: string[], intervalMs: number) =>
  dates.flatMap((date) => {
    const open = Date.parse(`${date}T04:00:00-05:00`);
    const close = getExtendedHoursCandleCloseTime(open, 16 * HOUR);
    const bars = [];
    for (let time = open; time < close; time += intervalMs) {
      bars.push({ time, open: 1, high: 2, low: 0.5, close: time, volume: 1 });
    }
    return bars;
  });

test('the previous close of an extended series is the regular close, never a post-market print', () => {
  // Winter: post-market runs past the UTC midnight, so a UTC day would split it.
  const dates = ['2026-11-09', '2026-11-10'];
  const closeOn = (date: string, newYorkHour: number, minute = 0) =>
    Date.parse(`${date}T${String(newYorkHour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-05:00`);
  for (const [interval, intervalMs] of [['1m', 60_000], ['30m', 30 * 60_000], ['1h', HOUR], ['4h', 4 * HOUR], ['12h', 12 * HOUR]] as const) {
    const bars = extendedBars(dates, intervalMs);
    // Each bar's close is its own open time, so the answer names the bar it came from.
    const expected = closeOn('2026-11-09', 16) - intervalMs;
    assert.equal(
      getPreviousRegularSessionClose(bars, bars.length - 1, intervalMs),
      expected,
      `${interval}: the bar that ends at 16:00 on the previous day`,
    );
  }
  // Anchored on a pre-market bar of the second day, the answer is the same day before.
  const bars = extendedBars(dates, HOUR);
  const anchor = bars.findIndex((bar) => bar.time === closeOn('2026-11-10', 5));
  assert.equal(getPreviousRegularSessionClose(bars, anchor, HOUR), closeOn('2026-11-09', 15));
  // No earlier day, no previous close.
  assert.equal(getPreviousRegularSessionClose(bars, 3, HOUR), null);
  // The day after Thanksgiving closes at 13:00, so its 12:00 hourly bar is the close.
  const afterEarlyClose = extendedBars(['2026-11-27', '2026-11-30'], HOUR);
  assert.equal(
    getPreviousRegularSessionClose(afterEarlyClose, afterEarlyClose.length - 1, HOUR),
    closeOn('2026-11-27', 12),
  );
});

interface FillCall {
  fillStyle: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

test('the band painter fills one rect per run of pre- or post-market bars, edge to edge', () => {
  const day = (date: string, hour: number, minute = 0) =>
    Date.parse(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-05:00`);
  // 1h bars: 07:00-09:00 pre, 09:30.. regular is skipped on the hour grid (09:00 is pre),
  // 18:00-19:00 post, then the next morning's 04:00-05:00 pre right after it.
  const times = [
    day('2026-11-09', 7),
    day('2026-11-09', 8),
    day('2026-11-09', 9),
    day('2026-11-09', 10),
    day('2026-11-09', 18),
    day('2026-11-09', 19),
    day('2026-11-10', 4),
    day('2026-11-10', 5),
  ];
  const visibleIndexedCandles = times.map((time, index) => ({
    candle: { time, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 },
    index,
  }));
  const calls: FillCall[] = [];
  const ctx = {
    fillStyle: '',
    fillRect(x: number, y: number, width: number, height: number) {
      calls.push({ fillStyle: String(this.fillStyle), x, y, width, height });
    },
  } as unknown as CanvasRenderingContext2D;
  const candleSpacing = 10.4;
  const chartArea = { left: 18, top: 0, width: 600, height: 300 };
  const counts = drawSessionBands({
    ctx,
    palette: PALETTES.light,
    chartArea,
    dpr: 2,
    candleSpacing,
    visibleIndexedCandles,
    xForIndex: (index) => chartArea.left + (index + 0.5) * candleSpacing,
  });
  assert.deepEqual(counts, { pre: 2, post: 1 });
  assert.deepEqual(
    calls.map(({ fillStyle }) => fillStyle),
    [PALETTES.light.sessionPreMarket, PALETTES.light.sessionPostMarket, PALETTES.light.sessionPreMarket],
  );
  // Full plot height; edges on device pixels; the post run and the next pre run share an edge.
  for (const call of calls) {
    assert.equal(call.y, 0);
    assert.equal(call.height, 300);
    assert.equal((call.x * 2) % 1, 0);
    assert.equal(((call.x + call.width) * 2) % 1, 0);
  }
  assert.equal(calls[0]!.x, 18);
  assert.equal(calls[0]!.x + calls[0]!.width, 49);
  assert.equal(calls[1]!.x + calls[1]!.width, calls[2]!.x);
});

test('sessions hold across the weekends the clocks change', () => {
  const cases: Array<[string, string]> = [
    // Spring forward, Sunday 2026-03-08. Friday is still EST, so its post-market runs past 00:00 UTC.
    ['2026-03-07T00:30:00Z', 'post'], // 19:30 EST Friday
    ['2026-03-07T01:00:00Z', 'closed'], // 20:00 EST Friday
    ['2026-03-09T07:59:00Z', 'closed'], // 03:59 EDT Monday
    ['2026-03-09T08:00:00Z', 'pre'], // 04:00 EDT Monday
    ['2026-03-09T13:30:00Z', 'regular'], // 09:30 EDT Monday
    // Fall back, Sunday 2026-11-01. Friday is still EDT, so its post-market ends at 00:00 UTC.
    ['2026-10-30T23:59:00Z', 'post'], // 19:59 EDT Friday
    ['2026-10-31T00:00:00Z', 'closed'], // 20:00 EDT Friday
    ['2026-11-02T08:59:00Z', 'closed'], // 03:59 EST Monday
    ['2026-11-02T09:00:00Z', 'pre'], // 04:00 EST Monday
    ['2026-11-02T14:30:00Z', 'regular'], // 09:30 EST Monday
  ];
  for (const [time, session] of cases) {
    assert.equal(getUsEquityMarketSession(Date.parse(time)), session, time);
  }
});

test('a regular-session bar opens at or after 09:30 and ends by the close', () => {
  const at = (date: string, hour: number, minute = 0) =>
    Date.parse(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-05:00`);
  const cases: Array<[string, number, number, boolean]> = [
    ['1m 15:59', at('2026-11-10', 15, 59), 60_000, true],
    ['30m 09:30', at('2026-11-10', 9, 30), 30 * 60_000, true],
    ['1h 15:00', at('2026-11-10', 15), HOUR, true],
    ['4h 12:00', at('2026-11-10', 12), 4 * HOUR, true],
    ['1h 09:00 spans the open', at('2026-11-10', 9), HOUR, false],
    ['8h 12:00 runs into post-market', at('2026-11-10', 12), 8 * HOUR, false],
    ['4h 12:00 after an early close', at('2026-11-27', 12), 4 * HOUR, false],
    ['1m 16:00', at('2026-11-10', 16), 60_000, false],
  ];
  for (const [label, time, intervalMs, expected] of cases) {
    assert.equal(isRegularSessionBar(time, intervalMs), expected, label);
  }
});

test('the previous regular close is exact or absent, never a midday or post-market price', () => {
  const closeOn = (date: string, hour: number, minute = 0) =>
    Date.parse(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-05:00`);
  // 8h bars (04:00-12:00, 12:00-20:00) never end at the close.
  const eightHour = extendedBars(['2026-11-09', '2026-11-10'], 8 * HOUR);
  assert.equal(getPreviousRegularSessionClose(eightHour, eightHour.length - 1, 8 * HOUR), null);
  // After the 13:00 early close no 4h or 12h bar ends at the close.
  for (const intervalMs of [4 * HOUR, 12 * HOUR]) {
    const bars = extendedBars(['2026-11-27', '2026-11-30'], intervalMs);
    assert.equal(getPreviousRegularSessionClose(bars, bars.length - 1, intervalMs), null);
  }
  // A thin stock with no trades in its last regular minutes: the last regular bar is the close.
  const thin = extendedBars(['2026-11-09', '2026-11-10'], 60_000).filter(
    (bar) => bar.time < closeOn('2026-11-09', 15, 58) || bar.time >= closeOn('2026-11-09', 16),
  );
  assert.equal(
    getPreviousRegularSessionClose(thin, thin.length - 1, 60_000),
    closeOn('2026-11-09', 15, 57),
  );
});
