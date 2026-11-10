import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CHART_EARNINGS_REPORTS,
  buildChartEarnings,
  buildChartEarningsCard,
  formatEarningsCardDate,
  formatEarningsPerShare,
  formatEarningsRevenue,
  getChartEarningsKey,
  getChartEarningsTone,
  getEarningsReportDay,
  placeChartEarnings,
  type ChartEarningsEvent,
} from '../features/chart/lib/chart-earnings.ts';
import {
  EARNINGS_WAVE_PATHS,
  getEarningsGlyphRects,
  getEarningsSilhouettePath,
} from '../features/chart/lib/earnings-marker-shape.ts';
import type { Candle } from '../features/chart/types/market.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const iso = (epochMs: number) => new Date(epochMs).toISOString();

const event = (overrides: Partial<ChartEarningsEvent>): ChartEarningsEvent => ({
  period: '2026-Q2',
  releasedAt: Date.UTC(2026, 3, 30, 20, 30),
  isUpcoming: false,
  isDateProjected: false,
  session: 'after-close',
  periodEndText: "Mar '26",
  eps: { reported: 2.01, estimate: 1.945766 },
  revenue: { reported: 111_184_000_000, estimate: 109_457_588_844 },
  ...overrides,
});

const candle = (time: number): Candle => ({
  time,
  open: 1,
  high: 1,
  low: 1,
  close: 1,
  volume: 1,
});

/** New York regular-session daily bars, stamped at the 9:30 open (13:30 UTC in summer). */
const dailyBars = (firstDay: string, count: number): Candle[] => {
  const bars: Candle[] = [];
  let time = Date.parse(`${firstDay}T13:30:00Z`);
  while (bars.length < count) {
    const weekday = new Date(time).getUTCDay();
    if (weekday !== 0 && weekday !== 6) bars.push(candle(time));
    time += DAY_MS;
  }
  return bars;
};

// ---------------------------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------------------------

test('AAPL: the quote document’s eight report dates, then the next report', () => {
  const events = buildChartEarnings(loadReadyFixture('aapl'));
  assert.equal(events.length, CHART_EARNINGS_REPORTS + 1);
  assert.deepEqual(
    events.map((entry) => entry.period),
    [
      '2024-Q4',
      '2025-Q1',
      '2025-Q2',
      '2025-Q3',
      '2025-Q4',
      '2026-Q1',
      '2026-Q2',
      '2026-Q3',
      '2026-Q4',
    ],
  );
  const april = events.find((entry) => entry.period === '2026-Q2');
  assert.ok(april);
  assert.equal(iso(april.releasedAt), '2026-04-30T20:30:00.000Z');
  assert.equal(april.session, 'after-close');
  assert.equal(april.periodEndText, "Mar '26");
  assert.deepEqual(april.eps, { reported: 2.01, estimate: 1.945766 });
  assert.equal(getChartEarningsTone(april), 'beat');

  const next = events.at(-1);
  assert.ok(next?.isUpcoming);
  assert.equal(iso(next.releasedAt), '2026-11-02T21:30:00.000Z');
  assert.equal(next.isDateProjected, false);
  assert.equal(next.session, 'after-close');
  assert.equal(next.periodEndText, "Sep '26");
  assert.deepEqual(next.eps, { reported: null, estimate: 1.985889 });
  assert.equal(getChartEarningsTone(next), 'upcoming');
});

test('a miss is EPS below its estimate, whatever revenue did', () => {
  const events = buildChartEarnings(loadReadyFixture('jpm'));
  const december = events.find((entry) => entry.period === '2025-Q4');
  assert.ok(december);
  assert.equal(getChartEarningsTone(december), 'miss');
  assert.equal(december.session, 'before-open');
  assert.equal(getChartEarningsTone(event({ eps: { reported: 1, estimate: 1 } })), 'beat');
  assert.equal(
    getChartEarningsTone(
      event({ eps: { reported: 0.587, estimate: 0.696 }, revenue: { reported: 2, estimate: 1 } }),
    ),
    'miss',
  );
  assert.equal(getChartEarningsTone(event({ eps: { reported: 0.12, estimate: null } })), 'neutral');
});

test('a projected next date carries no session and reads as an estimated date', () => {
  const next = buildChartEarnings(loadReadyFixture('nvda')).at(-1);
  assert.ok(next?.isUpcoming);
  assert.equal(next.isDateProjected, true);
  assert.equal(next.session, null);
  const card = buildChartEarningsCard(next);
  assert.equal(card.dateLabel, 'Estimated date');
  assert.equal(card.dateText, "Wed 25 Nov '26");
  assert.equal(card.session, null);
});

test('without its quote document only the scan document’s latest release and the next report show', () => {
  const fixture = loadReadyFixture('aapl');
  const response: FinancialsReady = {
    ...fixture,
    sections: { ...fixture.sections, quote: 'pending' },
  };
  const events = buildChartEarnings(response);
  assert.deepEqual(
    events.map((entry) => [entry.period, iso(entry.releasedAt), entry.session]),
    [
      ['2026-Q3', '2026-07-30T20:33:00.000Z', 'after-close'],
      // The quote document's publication type belongs to its own date, so none is known here.
      ['2026-Q4', '2026-11-02T21:30:00.000Z', null],
    ],
  );
});

test('nothing for a fund, or before the scan document is stored', () => {
  assert.deepEqual(buildChartEarnings(loadReadyFixture('spy')), []);
  const fixture = loadReadyFixture('aapl');
  assert.deepEqual(
    buildChartEarnings({ ...fixture, sections: { ...fixture.sections, tradingview: 'pending' } }),
    [],
  );
});

test('a next date the documents have not moved past yet is not shown as upcoming', () => {
  const fixture = loadReadyFixture('aapl');
  const tradingview = fixture.tradingview;
  assert.ok(tradingview);
  const events = buildChartEarnings({
    ...fixture,
    tradingview: { ...tradingview, earningsReleaseNextDate: Date.UTC(2026, 6, 30, 20, 33) },
  });
  assert.equal(events.length, CHART_EARNINGS_REPORTS);
  assert.ok(events.every((entry) => !entry.isUpcoming));
});

test('keys tell reports apart and survive a new answer with the same report', () => {
  const [first, second] = buildChartEarnings(loadReadyFixture('aapl'));
  assert.ok(first && second);
  assert.notEqual(getChartEarningsKey(first), getChartEarningsKey(second));
  assert.equal(
    getChartEarningsKey(first),
    getChartEarningsKey(buildChartEarnings(loadReadyFixture('aapl'))[0]!),
  );
});

// ---------------------------------------------------------------------------------------------
// The report day and the card's text
// ---------------------------------------------------------------------------------------------

test('the report day is New York’s for a timed release and the stamp’s own for a date', () => {
  // 20:05 New York on May 1 is 00:05 UTC on May 2.
  assert.equal(
    iso(getEarningsReportDay(Date.UTC(2026, 4, 2, 0, 5)) * DAY_MS),
    '2026-05-01T00:00:00.000Z',
  );
  assert.equal(
    iso(getEarningsReportDay(Date.UTC(2026, 4, 2)) * DAY_MS),
    '2026-05-02T00:00:00.000Z',
  );
  assert.equal(formatEarningsCardDate(Date.UTC(2026, 3, 30, 20, 30)), "Thu 30 Apr '26");
  assert.equal(formatEarningsCardDate(Date.UTC(2026, 10, 2, 21, 30)), "Mon 02 Nov '26");
});

test('figures print as TradingView’s card prints them', () => {
  assert.equal(formatEarningsPerShare(2.1), '2.10');
  assert.equal(formatEarningsPerShare(1.945766), '1.946');
  assert.equal(formatEarningsPerShare(-0.1093), '−0.109');
  assert.equal(formatEarningsPerShare(-0.0001), '0.00');
  assert.equal(formatEarningsPerShare(1234.5), '1,234.50');
  assert.equal(formatEarningsRevenue(108_800_000_000), '108.8 B');
  assert.equal(formatEarningsRevenue(1_880_000), '1.88 M');
  assert.equal(formatEarningsRevenue(-478_460_000), '−478.46 M');
  assert.equal(formatEarningsRevenue(999_996_000_000), '1 T');
  assert.equal(formatEarningsRevenue(512), '512');
});

test('the AAPL April card reads as TradingView’s', () => {
  const card = buildChartEarningsCard(event({}));
  assert.equal(card.tone, 'beat');
  assert.equal(card.shape, 'up');
  assert.equal(card.dateLabel, 'Date');
  assert.equal(card.dateText, "Thu 30 Apr '26");
  assert.equal(card.session, 'after-close');
  assert.equal(card.periodEndText, "Mar '26");
  assert.deepEqual(card.groups, [
    {
      title: 'Earnings',
      rows: [
        { label: 'Reported', value: '2.01', tone: null },
        { label: 'Estimate', value: '1.946', tone: null },
        { label: 'Surprise', value: '0.064 (3.30%)', tone: 'up' },
      ],
    },
    {
      title: 'Revenue',
      rows: [
        { label: 'Reported', value: '111.18 B', tone: null },
        { label: 'Estimate', value: '109.46 B', tone: null },
        { label: 'Surprise', value: '1.73 B (1.58%)', tone: 'up' },
      ],
    },
  ]);
});

test('a miss signs its amount but not its percent; rows without a figure drop out', () => {
  const miss = buildChartEarningsCard(
    event({
      eps: { reported: 0.587, estimate: 0.69627 },
      revenue: { reported: null, estimate: null },
    }),
  );
  assert.equal(miss.shape, 'down');
  assert.deepEqual(miss.groups, [
    {
      title: 'Earnings',
      rows: [
        { label: 'Reported', value: '0.587', tone: null },
        { label: 'Estimate', value: '0.696', tone: null },
        { label: 'Surprise', value: '−0.109 (15.69%)', tone: 'down' },
      ],
    },
  ]);
  const upcoming = buildChartEarningsCard(
    event({
      isUpcoming: true,
      eps: { reported: null, estimate: 2.472 },
      revenue: { reported: null, estimate: null },
    }),
  );
  assert.equal(upcoming.shape, 'square');
  assert.deepEqual(upcoming.groups, [
    { title: 'Earnings', rows: [{ label: 'Estimate', value: '2.472', tone: null }] },
  ]);
});

// ---------------------------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------------------------

const AAPL_APRIL = event({});
const NEW_YORK = 'America/New_York';

test('daily: the report day’s bar, after the close too; a weekend report takes the next bar', () => {
  const bars = dailyBars('2026-04-27', 10); // Mon Apr 27 .. Fri May 8
  const [april] = placeChartEarnings([AAPL_APRIL], bars, '1d', NEW_YORK);
  assert.ok(april);
  assert.equal(iso(bars[april.index]!.time), '2026-04-30T13:30:00.000Z');

  const saturday = event({ releasedAt: Date.UTC(2026, 4, 2) });
  const [weekend] = placeChartEarnings([saturday], bars, '1d', NEW_YORK);
  assert.equal(iso(bars[weekend!.index]!.time), '2026-05-04T13:30:00.000Z');
});

test('weekly: the week’s bar', () => {
  const weeks = [
    Date.parse('2026-04-20T04:00:00Z'),
    Date.parse('2026-04-27T04:00:00Z'),
    Date.parse('2026-05-04T04:00:00Z'),
  ].map(candle);
  const [placement] = placeChartEarnings([AAPL_APRIL], weeks, '1w', NEW_YORK);
  assert.equal(placement?.index, 1);
});

test('intraday: the first bar at or after the release, so after the close it is the next open', () => {
  // 1h regular-session bars on Nov 2 and Nov 3 2026 (New York is UTC-5): 14:30 .. 20:30 UTC.
  const bars = [Date.UTC(2026, 10, 2), Date.UTC(2026, 10, 3)].flatMap((day) =>
    Array.from({ length: 7 }, (_, hour) => candle(day + 14.5 * HOUR_MS + hour * HOUR_MS)),
  );
  const november = event({ releasedAt: Date.UTC(2026, 10, 2, 21, 30) });
  const [placement] = placeChartEarnings([november], bars, '1h', NEW_YORK);
  assert.equal(iso(bars[placement!.index]!.time), '2026-11-03T14:30:00.000Z');

  const midSession = event({ releasedAt: Date.UTC(2026, 10, 2, 16, 30) });
  const [atBar] = placeChartEarnings([midSession], bars, '1h', NEW_YORK);
  assert.equal(iso(bars[atBar!.index]!.time), '2026-11-02T16:30:00.000Z');
});

test('past the last bar the slot under its date; before the history and on 1M nothing', () => {
  const bars = dailyBars('2026-04-27', 10);
  const upcoming = event({ isUpcoming: true, releasedAt: Date.UTC(2026, 4, 20, 20, 30) });
  const [future] = placeChartEarnings([upcoming], bars, '1d', NEW_YORK);
  assert.ok(future);
  assert.ok(future.index >= bars.length, `index ${future.index} is past the bars`);
  assert.ok(future.index < bars.length + 12, `index ${future.index} is near the 20th`);

  const early = event({ releasedAt: Date.UTC(2026, 0, 29, 21, 30) });
  assert.deepEqual(placeChartEarnings([early], bars, '1d', NEW_YORK), []);
  assert.deepEqual(placeChartEarnings([AAPL_APRIL], bars, '1M', NEW_YORK), []);
});

// ---------------------------------------------------------------------------------------------
// The shape: one geometry for the canvas, the card and the gallery
// ---------------------------------------------------------------------------------------------

test('the gallery draws the same marker geometry the app paints', () => {
  const gallery = readFileSync(
    fileURLToPath(
      new URL('../../../design/gallery/components/chart-earnings-markers.html', import.meta.url),
    ),
    'utf8',
  );
  for (const shape of ['up', 'down', 'square'] as const) {
    assert.ok(
      gallery.includes(`d="${getEarningsSilhouettePath(shape)}"`),
      `the gallery lacks the ${shape} silhouette`,
    );
    const glyph = getEarningsGlyphRects(shape)
      .map(([x, y, width, height], index) =>
        index === 0
          ? `M${x} ${y}h${width}v${height}H${x}z`
          : `M${x} ${y}h${width}v${height}h-${width}z`,
      )
      .join('');
    assert.ok(gallery.includes(glyph), `the gallery lacks the ${shape} "E": ${glyph}`);
  }
  assert.ok(gallery.includes(EARNINGS_WAVE_PATHS.join('')), 'the gallery lacks the waves');
  assert.equal(
    getEarningsSilhouettePath('up'),
    'M3 24L3 9.77A2 2 0 0 1 3.92 8.09L12.92 2.32A2 2 0 0 1 15.08 2.32L24.08 8.09A2 2 0 0 1 25 9.77L25 24A2 2 0 0 1 23 26L5 26A2 2 0 0 1 3 24Z',
  );
});
