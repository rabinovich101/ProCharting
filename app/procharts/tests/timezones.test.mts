import assert from 'node:assert/strict';

// Both modules under test reach `window.localStorage` directly (there is no storage hook in
// this repo), so stand one up before importing them.
const store = new Map<string, string>();
let throwOnWrite = false;

(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      if (throwOnWrite) throw new Error('quota');
      store.set(key, value);
    },
    removeItem: (key: string) => void store.delete(key),
  },
};

const {
  CHART_TIMEZONE_CITIES,
  CHART_TIMEZONE_STORAGE_KEY,
  DEFAULT_CHART_TIMEZONE,
  EXCHANGE_TIMEZONE_ID,
  buildChartTimezoneOptions,
  formatTimeZoneOffsetLabel,
  getChartTimezoneLabel,
  getTimeZoneOffsetMinutes,
  getZonedParts,
  isSupportedChartTimezone,
  normalizeChartTimezone,
  persistChartTimezone,
  readStoredChartTimezone,
  resolveChartTimeZone,
} = await import('../features/chart/lib/timezones.ts');

const {
  formatAxisTimeLabel,
  formatChartClock,
  formatTimelineTickLabel,
  getTimelineTickBucket,
  getTimelineTickEmphasis,
  isTimelineMajorTick,
} = await import('../features/chart/lib/time-format.ts');

const { VENUE_TIME_ZONE, getSymbolExchangeTimeZone } = await import(
  '../features/chart/lib/symbol-venue.ts'
);

/** 2025-09-05T12:00:00Z — northern summer, so the DST zones are on their summer offset. */
const SUMMER = Date.UTC(2025, 8, 5, 12, 0, 0);
/** 2025-01-15T12:00:00Z — the same zones on standard time. */
const WINTER = Date.UTC(2025, 0, 15, 12, 0, 0);

// ---- zoned parts ----------------------------------------------------------------------

assert.deepEqual(getZonedParts(SUMMER, 'Etc/UTC'), {
  year: 2025,
  month: 9,
  day: 5,
  hour: 12,
  minute: 0,
  second: 0,
});
// New York is five hours behind UTC in January and four in September; the parts have to
// move with it, because every label branch is decided from them.
assert.equal(getZonedParts(SUMMER, 'America/New_York').hour, 8);
assert.equal(getZonedParts(WINTER, 'America/New_York').hour, 7);
// Midnight must read as hour 0, never 24 — the axis's "show the date" rule tests for it.
assert.equal(getZonedParts(Date.UTC(2025, 8, 5, 0, 0, 0), 'Etc/UTC').hour, 0);

// ---- offsets --------------------------------------------------------------------------

assert.equal(getTimeZoneOffsetMinutes('Etc/UTC', SUMMER), 0);
assert.equal(getTimeZoneOffsetMinutes('America/New_York', SUMMER), -240);
assert.equal(getTimeZoneOffsetMinutes('America/New_York', WINTER), -300);
assert.equal(getTimeZoneOffsetMinutes('Asia/Kolkata', SUMMER), 330);
assert.equal(getTimeZoneOffsetMinutes('Asia/Kathmandu', SUMMER), 345);
assert.equal(getTimeZoneOffsetMinutes('Pacific/Chatham', SUMMER), 765);
// Mexico City abolished DST, so both samples must agree.
assert.equal(getTimeZoneOffsetMinutes('America/Mexico_City', SUMMER), -360);
assert.equal(getTimeZoneOffsetMinutes('America/Mexico_City', WINTER), -360);

assert.equal(formatTimeZoneOffsetLabel(0), 'UTC');
assert.equal(formatTimeZoneOffsetLabel(-240), 'UTC-4');
assert.equal(formatTimeZoneOffsetLabel(330), 'UTC+5:30');
assert.equal(formatTimeZoneOffsetLabel(345), 'UTC+5:45');
assert.equal(formatTimeZoneOffsetLabel(765), 'UTC+12:45');
assert.equal(formatTimeZoneOffsetLabel(-570), 'UTC-9:30');

// ---- the catalogue --------------------------------------------------------------------

// The reference terminal's picker: UTC, Exchange, then 97 cities.
assert.equal(CHART_TIMEZONE_CITIES.length, 97);
assert.equal(new Set(CHART_TIMEZONE_CITIES.map((entry) => entry.id)).size, 97);
// Every id has to be a zone this runtime actually knows, or a formatter throws mid-frame.
for (const entry of CHART_TIMEZONE_CITIES) {
  assert.doesNotThrow(
    () => new Intl.DateTimeFormat('en-US', { timeZone: entry.id }).format(SUMMER),
    `unknown IANA zone: ${entry.id}`,
  );
}

const options = buildChartTimezoneOptions(SUMMER, 'America/New_York');
assert.equal(options.length, 99);
assert.equal(options[0]!.id, DEFAULT_CHART_TIMEZONE);
assert.equal(options[0]!.label, 'UTC');
assert.equal(options[1]!.id, EXCHANGE_TIMEZONE_ID);
assert.equal(options[1]!.label, 'Exchange');
// Cities sort by live offset, then alphabetically inside an offset — the reference's order.
const cityRows = options.slice(2);
for (let index = 1; index < cityRows.length; index += 1) {
  const previous = cityRows[index - 1]!;
  const current = cityRows[index]!;
  assert.ok(
    previous.offsetMinutes < current.offsetMinutes ||
      (previous.offsetMinutes === current.offsetMinutes && previous.city <= current.city),
    `picker out of order at ${previous.label} → ${current.label}`,
  );
}
assert.equal(cityRows[0]!.label, '(UTC-10) Honolulu');
assert.equal(cityRows.at(-1)!.label, '(UTC+13) Tokelau');
// The offset prefix is computed, never stored, so New York relabels across a changeover.
assert.ok(options.some((option) => option.label === '(UTC-4) New York'));
assert.ok(
  buildChartTimezoneOptions(WINTER).some((option) => option.label === '(UTC-5) New York'),
);

// ---- normalising and resolving --------------------------------------------------------

assert.ok(isSupportedChartTimezone('Europe/Paris'));
assert.ok(isSupportedChartTimezone(EXCHANGE_TIMEZONE_ID));
assert.ok(!isSupportedChartTimezone('Mars/Olympus_Mons'));
assert.ok(!isSupportedChartTimezone(undefined));
// A snapshot written before the picker existed, or by a build that named a zone this one
// dropped, has to land on UTC rather than reach a formatter.
assert.equal(normalizeChartTimezone(undefined), DEFAULT_CHART_TIMEZONE);
assert.equal(normalizeChartTimezone('Mars/Olympus_Mons'), DEFAULT_CHART_TIMEZONE);
assert.equal(normalizeChartTimezone('Asia/Tokyo'), 'Asia/Tokyo');

// `Exchange` is a sentinel, not an IANA id: it never reaches a formatter unresolved.
assert.equal(resolveChartTimeZone(EXCHANGE_TIMEZONE_ID, 'America/New_York'), 'America/New_York');
assert.equal(resolveChartTimeZone(EXCHANGE_TIMEZONE_ID, null), DEFAULT_CHART_TIMEZONE);
assert.equal(resolveChartTimeZone('Europe/Paris', 'America/New_York'), 'Europe/Paris');

assert.equal(getChartTimezoneLabel('Etc/UTC', null, SUMMER), 'UTC');
assert.equal(getChartTimezoneLabel('Europe/Paris', null, SUMMER), '(UTC+2) Paris');
assert.equal(
  getChartTimezoneLabel(EXCHANGE_TIMEZONE_ID, 'America/New_York', SUMMER),
  'Exchange (UTC-4)',
);

// ---- venue clocks ---------------------------------------------------------------------

assert.equal(getSymbolExchangeTimeZone('BTCUSDT'), 'Etc/UTC');
assert.equal(getSymbolExchangeTimeZone('STOCK:AAPL'), 'America/New_York');
assert.equal(getSymbolExchangeTimeZone('INDEX:^GSPC'), 'America/New_York');
// Every venue must name a zone, or `Exchange` silently resolves to undefined for one of them.
for (const [venue, zone] of Object.entries(VENUE_TIME_ZONE)) {
  assert.ok(isSupportedChartTimezone(zone), `venue ${venue} names an unsupported zone: ${zone}`);
}

// ---- the formatters agree with their own branch ----------------------------------------

const DAY_STEP = { unit: 'day', step: 1, durationMs: 86_400_000 } as const;
const HOUR_STEP = { unit: 'hour', step: 1, durationMs: 3_600_000 } as const;
const MONTH_STEP = { unit: 'month', step: 1, durationMs: 2_592_000_000 } as const;

// 2025-09-05T00:00Z is midnight in UTC and 20:00 the previous evening in New York. This is
// the case the pre-timezone code got wrong: it tested `getUTCHours() === 0` and then printed
// with the viewer's own clock, so a New York viewer saw "20:00" on a tick the axis had
// already decided was a date boundary.
const UTC_MIDNIGHT = Date.UTC(2025, 8, 5, 0, 0, 0);
assert.equal(formatTimelineTickLabel(UTC_MIDNIGHT, HOUR_STEP, 'Etc/UTC'), 'Sep 5');
assert.ok(isTimelineMajorTick(UTC_MIDNIGHT, 'Etc/UTC'));
assert.equal(formatTimelineTickLabel(UTC_MIDNIGHT, HOUR_STEP, 'America/New_York'), '20:00');
assert.ok(!isTimelineMajorTick(UTC_MIDNIGHT, 'America/New_York'));
// …and the New York midnight of the same night is the boundary for a New York viewer.
const NY_MIDNIGHT = Date.UTC(2025, 8, 5, 4, 0, 0);
assert.equal(formatTimelineTickLabel(NY_MIDNIGHT, HOUR_STEP, 'America/New_York'), 'Sep 5');
assert.ok(isTimelineMajorTick(NY_MIDNIGHT, 'America/New_York'));

// The month/year emphasis follows the same rule: the first of the month is decided in the
// display zone, not in UTC.
const FIRST_UTC = Date.UTC(2025, 8, 1, 0, 0, 0);
assert.equal(getTimelineTickEmphasis(FIRST_UTC, DAY_STEP, 'Etc/UTC'), 'month');
assert.equal(getTimelineTickEmphasis(FIRST_UTC, DAY_STEP, 'America/New_York'), 'none');
assert.equal(getTimelineTickEmphasis(Date.UTC(2025, 0, 10), MONTH_STEP, 'Etc/UTC'), 'year');
assert.equal(formatTimelineTickLabel(Date.UTC(2025, 0, 10), MONTH_STEP, 'Etc/UTC'), '2025');
assert.equal(formatTimelineTickLabel(Date.UTC(2025, 5, 10), MONTH_STEP, 'Etc/UTC'), 'Jun');

// Two stamps inside one zoned calendar day collapse to a single day tick; the same two
// straddle a boundary in a zone that is far enough away.
assert.equal(
  getTimelineTickBucket(Date.UTC(2025, 8, 5, 1, 0), DAY_STEP, 'Etc/UTC'),
  getTimelineTickBucket(Date.UTC(2025, 8, 5, 23, 0), DAY_STEP, 'Etc/UTC'),
);
assert.notEqual(
  getTimelineTickBucket(Date.UTC(2025, 8, 5, 1, 0), DAY_STEP, 'Asia/Tokyo'),
  getTimelineTickBucket(Date.UTC(2025, 8, 5, 23, 0), DAY_STEP, 'Asia/Tokyo'),
);

// The crosshair badge drops the clock on a daily-or-longer bar and keeps it below that.
assert.equal(formatAxisTimeLabel(SUMMER, '1d', 'Etc/UTC'), "Fri 5 Sep '25");
assert.equal(formatAxisTimeLabel(SUMMER, '1h', 'Etc/UTC'), 'Sep 5, 12:00');
assert.equal(formatAxisTimeLabel(SUMMER, '1h', 'Asia/Kolkata'), 'Sep 5, 17:30');
// A zone far enough east rolls the badge's calendar day, date-only bars included.
assert.equal(formatAxisTimeLabel(SUMMER, '1d', 'Pacific/Auckland'), "Sat 6 Sep '25");

assert.equal(formatChartClock(SUMMER, 'Etc/UTC', 'UTC'), '12:00:00 UTC');
assert.equal(formatChartClock(SUMMER, 'Asia/Kolkata', 'UTC+5:30'), '17:30:00 UTC+5:30');

// ---- device-local storage --------------------------------------------------------------

store.clear();
assert.equal(readStoredChartTimezone(), null);
persistChartTimezone('Europe/Paris');
assert.equal(store.get(CHART_TIMEZONE_STORAGE_KEY), 'Europe/Paris');
assert.equal(readStoredChartTimezone(), 'Europe/Paris');
// A zone this build no longer offers reads back as "nothing stored", so the caller keeps
// its own default instead of charting in a zone it cannot name.
store.set(CHART_TIMEZONE_STORAGE_KEY, 'Mars/Olympus_Mons');
assert.equal(readStoredChartTimezone(), null);
persistChartTimezone('Mars/Olympus_Mons');
assert.equal(store.get(CHART_TIMEZONE_STORAGE_KEY), DEFAULT_CHART_TIMEZONE);

throwOnWrite = true;
assert.doesNotThrow(() => persistChartTimezone('Asia/Tokyo'));

console.log('timezones: ok');
