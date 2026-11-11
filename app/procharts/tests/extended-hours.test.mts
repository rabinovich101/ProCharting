import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getEffectiveTradingHours,
  getExtendedHoursCandleCloseTime,
  getUsEquityMarketSession,
  symbolHasExtendedTradingHours,
} from '../features/chart/lib/extended-hours.ts';
import { effectiveTradingHours, isUsListingTicker } from '../lib/trading-hours.ts';

const HOUR = 60 * 60 * 1000;

test('extended hours exist for US stock listings on intraday timeframes only', () => {
  for (const ticker of ['AAPL', 'F', 'BRK.B', 'AAC.U', 'GOOGL']) {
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
