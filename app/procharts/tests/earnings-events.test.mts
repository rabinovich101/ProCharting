import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EARNINGS_MARKER_SIZE_PX,
  formatEarningsEventDate,
  formatEarningsMetricValue,
  formatEarningsSurprisePercent,
  getEarningsEventState,
  getEarningsEventTimestamp,
  getEarningsMarkerX,
  getEarningsQueryDateRange,
  getEarningsRefreshDelayMs,
  getEarningsSessionLabel,
  hasOnlyValidStockEarningsCandidates,
  MAX_EARNINGS_QUERY_YEARS,
  parseStockEarningsPayload,
  resolveEarningsMarkerLogicalIndex,
  shouldShowEarningsMarkers,
  type StockEarningsEvent,
} from '../features/chart/lib/earnings-events.ts';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const event = (overrides: Partial<StockEarningsEvent> = {}): StockEarningsEvent => ({
  id: 'AAOI:2026-08-20:2026:2',
  symbol: 'AAOI',
  date: '2026-08-20',
  hour: 'amc',
  epsActual: 0.42,
  epsEstimate: 0.35,
  revenueActual: 120_000_000,
  revenueEstimate: 115_000_000,
  quarter: 2,
  year: 2026,
  ...overrides,
});

test('matches TradingView universal two-pixel earnings-marker boundary', () => {
  for (const intervalMs of [HOUR_MS, DAY_MS, 4 * DAY_MS, 5 * DAY_MS, 7 * DAY_MS, 30 * DAY_MS]) {
    assert.equal(shouldShowEarningsMarkers(intervalMs, 1.99), false);
    assert.equal(shouldShowEarningsMarkers(intervalMs, 2 - Number.EPSILON), false);
    assert.equal(shouldShowEarningsMarkers(intervalMs, 2), true);
    assert.equal(shouldShowEarningsMarkers(intervalMs, 2.01), true);
    assert.equal(shouldShowEarningsMarkers(intervalMs, 20), true);
  }

  assert.equal(shouldShowEarningsMarkers(Number.NaN, 4), false);
  assert.equal(shouldShowEarningsMarkers(0, 4), false);
  assert.equal(shouldShowEarningsMarkers(DAY_MS, Number.NaN), false);
  assert.equal(shouldShowEarningsMarkers(DAY_MS, -1), false);
});

test('uses the reported session on intraday charts and the event date on daily charts', () => {
  assert.equal(resolveEarningsMarkerLogicalIndex(HOUR_MS, 3, 8), 8);
  assert.equal(resolveEarningsMarkerLogicalIndex(DAY_MS - 1, 3, 8), 8);
  assert.equal(resolveEarningsMarkerLogicalIndex(DAY_MS, 3, 8), 3);
  assert.equal(resolveEarningsMarkerLogicalIndex(7 * DAY_MS, 3, 8), 3);
  assert.equal(resolveEarningsMarkerLogicalIndex(DAY_MS, undefined, 8), 8);
});

test('parses, normalizes, sorts, and deduplicates Finnhub earnings payloads', () => {
  const parsed = parseStockEarningsPayload({
    earningsCalendar: [
      {
        symbol: ' aaoi ',
        date: '2026-08-20',
        hour: 'AMC',
        epsActual: '0.42',
        epsEstimate: 0.35,
        revenueActual: '120000000',
        revenueEstimate: 115_000_000,
        quarter: '2',
        year: 2026,
      },
      {
        symbol: 'AAOI',
        date: '2026-05-08',
        hour: 'bmo',
        epsActual: -0.1,
        epsEstimate: null,
        revenueActual: null,
        revenueEstimate: null,
        quarter: 1,
        year: 2026,
      },
      { symbol: 'AAOI', date: '2026-02-30' },
      { symbol: '', date: '2026-08-20' },
      {
        symbol: 'AAOI',
        date: '2026-08-20',
        hour: 'amc',
        epsActual: 0.42,
        epsEstimate: 0.35,
        revenueActual: 120_000_000,
        revenueEstimate: 115_000_000,
        quarter: 2,
        year: 2026,
      },
    ],
  });

  assert.equal(parsed.length, 2);
  assert.deepEqual(
    parsed[0],
    event({
      id: 'AAOI:2026-05-08:2026:1',
      date: '2026-05-08',
      hour: 'bmo',
      epsActual: -0.1,
      epsEstimate: null,
      revenueActual: null,
      revenueEstimate: null,
      quarter: 1,
    }),
  );
  assert.deepEqual(parsed[1], event());
  assert.deepEqual(parseStockEarningsPayload({ events: parsed }), parsed);
  assert.deepEqual(parseStockEarningsPayload({ unexpected: [] }), []);
  assert.equal(hasOnlyValidStockEarningsCandidates([]), true);
  assert.equal(hasOnlyValidStockEarningsCandidates([{ symbol: 'AAOI', date: '2026-08-20' }]), true);
  assert.equal(hasOnlyValidStockEarningsCandidates([{}]), false);
  assert.equal(
    hasOnlyValidStockEarningsCandidates([
      { symbol: 'AAOI', date: '2026-08-20' },
      { symbol: 'AAOI', date: '2026-02-30' },
    ]),
    false,
  );
});

test('classifies reported beats and misses while preserving estimates', () => {
  assert.equal(getEarningsEventState(event()), 'positive');
  assert.equal(getEarningsEventState(event({ epsActual: 0.35 })), 'positive');
  assert.equal(getEarningsEventState(event({ epsActual: 0.2 })), 'negative');
  assert.equal(
    getEarningsEventState(
      event({ epsActual: null, epsEstimate: null, revenueActual: 90, revenueEstimate: 100 }),
    ),
    'negative',
  );
  assert.equal(
    getEarningsEventState(
      event({ epsActual: null, epsEstimate: 0.35, revenueActual: null, revenueEstimate: 100 }),
    ),
    'estimated',
  );
});

test('formats tooltip values, dates, sessions, and timestamps consistently', () => {
  assert.equal(formatEarningsMetricValue(1.23456, 'eps'), '1.2346');
  assert.equal(formatEarningsMetricValue(1_250_000_000, 'revenue'), '$1.25B');
  assert.equal(formatEarningsMetricValue(null, 'eps'), '—');
  assert.equal(formatEarningsSurprisePercent(120, 100), '+20%');
  assert.equal(formatEarningsSurprisePercent(80, 100), '-20%');
  assert.equal(formatEarningsSurprisePercent(1, 0), '—');
  assert.equal(formatEarningsEventDate('2026-08-20'), 'Aug 20, 2026');
  assert.equal(formatEarningsEventDate('invalid'), '—');
  assert.equal(getEarningsSessionLabel('bmo'), 'Before market open');
  assert.equal(getEarningsSessionLabel('amc'), 'After market close');
  assert.equal(getEarningsSessionLabel('dmh'), 'During market hours');
  assert.equal(getEarningsSessionLabel(null), 'Session not reported');
  assert.equal(getEarningsEventTimestamp(event({ hour: 'bmo' })), Date.UTC(2026, 7, 20, 13));
  assert.equal(getEarningsEventTimestamp(event({ hour: 'amc' })), Date.UTC(2026, 7, 20, 21));
  assert.equal(getEarningsEventTimestamp(event({ hour: null })), Date.UTC(2026, 7, 20, 17));
});

test('centers the fixed-size marker and keeps request dates stable within calendar years', () => {
  assert.equal(EARNINGS_MARKER_SIZE_PX, 22);
  assert.equal(MAX_EARNINGS_QUERY_YEARS, 10);
  assert.equal(
    getEarningsMarkerX(10, { startIndex: 5, candlesPerView: 10 }, { left: 12, width: 100 }),
    67,
  );

  const candles = [
    { time: Date.UTC(2024, 0, 2) },
    { time: Date.UTC(2025, 5, 2) },
    { time: Date.UTC(2026, 7, 20) },
  ];
  assert.deepEqual(getEarningsQueryDateRange(candles, { startIndex: 1, candlesPerView: 1 }), {
    from: '2024-01-01',
    to: '2026-12-31',
  });
  assert.deepEqual(getEarningsQueryDateRange(candles, { startIndex: 0, candlesPerView: 3 }), {
    from: '2023-01-01',
    to: '2027-12-31',
  });
  assert.deepEqual(getEarningsQueryDateRange(candles, { startIndex: 99, candlesPerView: 50 }), {
    from: '2025-01-01',
    to: '2027-12-31',
  });
  assert.deepEqual(
    getEarningsQueryDateRange([], { startIndex: 0, candlesPerView: 100 }, Date.UTC(2023, 5, 1)),
    { from: '2023-01-01', to: '2023-12-31' },
  );
  assert.deepEqual(
    getEarningsQueryDateRange([{ time: Date.UTC(2000, 0, 1) }, { time: Date.UTC(2026, 0, 1) }], {
      startIndex: 0,
      candlesPerView: 2,
    }),
    { from: '2018-01-01', to: '2027-12-31' },
  );
});

test('schedules cache expiry normally and retries missing or newly expired requests', () => {
  const now = Date.UTC(2026, 7, 20);
  const retryDelayMs = 60_000;

  assert.equal(getEarningsRefreshDelayMs([], now, retryDelayMs), null);
  assert.equal(getEarningsRefreshDelayMs([now + 10_000, now + 5_000], now, retryDelayMs), 5_000);
  assert.equal(getEarningsRefreshDelayMs([now + 10_000, undefined], now, retryDelayMs), 60_000);
  assert.equal(getEarningsRefreshDelayMs([now + 10_000, now], now, retryDelayMs), 60_000);
  assert.equal(getEarningsRefreshDelayMs([now + 10_000, now - 1], now, retryDelayMs), 60_000);
});
