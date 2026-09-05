/**
 * The chart's display time zone.
 *
 * Everything the chart *stores* is a UTC epoch millisecond; a time zone only ever changes
 * how a stamp is spelled on the axis, in a badge or in the data window. So this module
 * exposes exactly two things: the catalogue of zones a user may pick, and the primitive
 * (`getZonedParts`) every formatter uses to read a stamp's wall-clock fields in that zone.
 *
 * The catalogue mirrors the reference terminal's picker — `UTC`, `Exchange`, then 97
 * cities. The `(UTC+2)` prefix in a label is *computed at render time*, never stored, so a
 * zone that observes DST relabels itself twice a year instead of going stale.
 */

/** Picked when nothing is stored. The chart opens in UTC until the user says otherwise. */
export const DEFAULT_CHART_TIMEZONE = 'Etc/UTC';

/**
 * Sentinel preference meaning "follow whichever exchange lists the symbol on screen".
 * It is not an IANA id, so it never reaches a formatter — `resolveChartTimeZone` turns it
 * into a concrete zone first.
 */
export const EXCHANGE_TIMEZONE_ID = 'exchange';

export interface ChartTimezoneEntry {
  /** IANA zone id, or `EXCHANGE_TIMEZONE_ID`. */
  id: string;
  /** City name as the picker shows it, without the offset prefix. */
  city: string;
}

/**
 * The reference terminal's picker list, city label → IANA id. Order here is irrelevant:
 * `buildChartTimezoneOptions` sorts by live UTC offset, then city, the way the reference
 * does.
 */
export const CHART_TIMEZONE_CITIES: readonly ChartTimezoneEntry[] = [
  { id: 'Pacific/Honolulu', city: 'Honolulu' },
  { id: 'America/Anchorage', city: 'Anchorage' },
  { id: 'America/Juneau', city: 'Juneau' },
  { id: 'America/Los_Angeles', city: 'Los Angeles' },
  { id: 'America/Phoenix', city: 'Phoenix' },
  { id: 'America/Vancouver', city: 'Vancouver' },
  { id: 'America/Denver', city: 'Denver' },
  { id: 'America/Mexico_City', city: 'Mexico City' },
  { id: 'America/El_Salvador', city: 'San Salvador' },
  { id: 'America/Bogota', city: 'Bogota' },
  { id: 'America/Chicago', city: 'Chicago' },
  { id: 'America/Lima', city: 'Lima' },
  { id: 'America/Caracas', city: 'Caracas' },
  { id: 'America/New_York', city: 'New York' },
  { id: 'America/Santiago', city: 'Santiago' },
  { id: 'America/Toronto', city: 'Toronto' },
  { id: 'America/Argentina/Buenos_Aires', city: 'Buenos Aires' },
  { id: 'America/Halifax', city: 'Halifax' },
  { id: 'America/Sao_Paulo', city: 'Sao Paulo' },
  { id: 'Atlantic/Azores', city: 'Azores' },
  { id: 'Atlantic/Reykjavik', city: 'Reykjavik' },
  { id: 'Africa/Casablanca', city: 'Casablanca' },
  { id: 'Europe/Dublin', city: 'Dublin' },
  { id: 'Africa/Lagos', city: 'Lagos' },
  { id: 'Europe/Lisbon', city: 'Lisbon' },
  { id: 'Europe/London', city: 'London' },
  { id: 'Africa/Tunis', city: 'Tunis' },
  { id: 'Europe/Amsterdam', city: 'Amsterdam' },
  { id: 'Europe/Belgrade', city: 'Belgrade' },
  { id: 'Europe/Berlin', city: 'Berlin' },
  { id: 'Europe/Bratislava', city: 'Bratislava' },
  { id: 'Europe/Brussels', city: 'Brussels' },
  { id: 'Europe/Budapest', city: 'Budapest' },
  { id: 'Europe/Copenhagen', city: 'Copenhagen' },
  { id: 'Africa/Johannesburg', city: 'Johannesburg' },
  { id: 'Europe/Ljubljana', city: 'Ljubljana' },
  { id: 'Europe/Luxembourg', city: 'Luxembourg' },
  { id: 'Europe/Madrid', city: 'Madrid' },
  { id: 'Europe/Malta', city: 'Malta' },
  { id: 'Europe/Oslo', city: 'Oslo' },
  { id: 'Europe/Paris', city: 'Paris' },
  { id: 'Europe/Prague', city: 'Prague' },
  { id: 'Europe/Rome', city: 'Rome' },
  { id: 'Europe/Stockholm', city: 'Stockholm' },
  { id: 'Europe/Vienna', city: 'Vienna' },
  { id: 'Europe/Warsaw', city: 'Warsaw' },
  { id: 'Europe/Zagreb', city: 'Zagreb' },
  { id: 'Europe/Zurich', city: 'Zurich' },
  { id: 'Europe/Athens', city: 'Athens' },
  { id: 'Asia/Bahrain', city: 'Bahrain' },
  { id: 'Europe/Bucharest', city: 'Bucharest' },
  { id: 'Africa/Cairo', city: 'Cairo' },
  { id: 'Europe/Helsinki', city: 'Helsinki' },
  { id: 'Europe/Istanbul', city: 'Istanbul' },
  { id: 'Asia/Jerusalem', city: 'Jerusalem' },
  { id: 'Asia/Kuwait', city: 'Kuwait' },
  { id: 'Europe/Moscow', city: 'Moscow' },
  { id: 'Africa/Nairobi', city: 'Nairobi' },
  { id: 'Asia/Nicosia', city: 'Nicosia' },
  { id: 'Asia/Qatar', city: 'Qatar' },
  { id: 'Europe/Riga', city: 'Riga' },
  { id: 'Asia/Riyadh', city: 'Riyadh' },
  { id: 'Europe/Sofia', city: 'Sofia' },
  { id: 'Europe/Tallinn', city: 'Tallinn' },
  { id: 'Europe/Vilnius', city: 'Vilnius' },
  { id: 'Asia/Tehran', city: 'Tehran' },
  { id: 'Asia/Dubai', city: 'Dubai' },
  { id: 'Asia/Muscat', city: 'Muscat' },
  { id: 'Asia/Kabul', city: 'Kabul' },
  { id: 'Asia/Ashgabat', city: 'Ashgabat' },
  { id: 'Asia/Almaty', city: 'Astana' },
  { id: 'Asia/Karachi', city: 'Karachi' },
  { id: 'Asia/Colombo', city: 'Colombo' },
  { id: 'Asia/Kolkata', city: 'Kolkata' },
  { id: 'Asia/Kathmandu', city: 'Kathmandu' },
  { id: 'Asia/Dhaka', city: 'Dhaka' },
  { id: 'Asia/Yangon', city: 'Yangon' },
  { id: 'Asia/Bangkok', city: 'Bangkok' },
  { id: 'Asia/Ho_Chi_Minh', city: 'Ho Chi Minh' },
  { id: 'Asia/Jakarta', city: 'Jakarta' },
  { id: 'Asia/Chongqing', city: 'Chongqing' },
  { id: 'Asia/Hong_Kong', city: 'Hong Kong' },
  { id: 'Asia/Kuala_Lumpur', city: 'Kuala Lumpur' },
  { id: 'Asia/Manila', city: 'Manila' },
  { id: 'Australia/Perth', city: 'Perth' },
  { id: 'Asia/Shanghai', city: 'Shanghai' },
  { id: 'Asia/Singapore', city: 'Singapore' },
  { id: 'Asia/Taipei', city: 'Taipei' },
  { id: 'Asia/Seoul', city: 'Seoul' },
  { id: 'Asia/Tokyo', city: 'Tokyo' },
  { id: 'Australia/Adelaide', city: 'Adelaide' },
  { id: 'Australia/Brisbane', city: 'Brisbane' },
  { id: 'Australia/Sydney', city: 'Sydney' },
  { id: 'Pacific/Norfolk', city: 'Norfolk Island' },
  { id: 'Pacific/Auckland', city: 'New Zealand' },
  { id: 'Pacific/Chatham', city: 'Chatham Islands' },
  { id: 'Pacific/Fakaofo', city: 'Tokelau' },
];

const SUPPORTED_TIMEZONE_IDS = new Set<string>([
  DEFAULT_CHART_TIMEZONE,
  EXCHANGE_TIMEZONE_ID,
  ...CHART_TIMEZONE_CITIES.map((entry) => entry.id),
]);

/**
 * One `Intl.DateTimeFormat` per zone. Constructing one costs ~50µs and the axis asks for
 * parts once per tick per frame, so building them on demand would show up in the render
 * loop; they are immutable, so caching them forever is safe.
 */
const zonedFormatterCache = new Map<string, Intl.DateTimeFormat>();

const getZonedFormatter = (timeZone: string) => {
  const cached = zonedFormatterCache.get(timeZone);
  if (cached) return cached;

  // `en-US` + `hourCycle: 'h23'` is a parsing contract, not a display choice: it pins the
  // part values to ASCII digits and a 0–23 hour so the arithmetic below never has to guess.
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  zonedFormatterCache.set(timeZone, formatter);

  return formatter;
};

export interface ZonedParts {
  year: number;
  /** 1–12, not the `Date` API's 0–11. */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/**
 * A stamp's wall-clock fields in `timeZone`. Every branch that used to ask a `Date` for
 * `getUTCHours()`/`getUTCMonth()` asks this instead, so the decision a formatter makes
 * ("is this midnight?", "is this January?") is made in the same zone the text is rendered
 * in. Mixing the two is what made the old axis bold the wrong tick for non-UTC viewers.
 */
export const getZonedParts = (timestamp: number, timeZone: string): ZonedParts => {
  const parts = getZonedFormatter(timeZone).formatToParts(new Date(timestamp));
  const read = (type: Intl.DateTimeFormatPartTypes) => {
    const value = parts.find((entry) => entry.type === type)?.value;
    return value ? Number.parseInt(value, 10) : 0;
  };

  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    // Some ICU builds still spell midnight `24` under h23 for the `hour` part alone.
    hour: read('hour') % 24,
    minute: read('minute'),
    second: read('second'),
  };
};

/** Milliseconds since the epoch of a wall clock reading, treated as if it were UTC. */
const partsAsUtcMs = (parts: ZonedParts) =>
  Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);

/**
 * How far `timeZone` runs ahead of UTC at `timestamp`, in minutes. Derived from the same
 * formatter the labels use, so a zone can never report an offset its own labels disagree
 * with, and DST is handled because the answer is asked per instant.
 */
export const getTimeZoneOffsetMinutes = (timeZone: string, timestamp: number = Date.now()) => {
  const zoned = partsAsUtcMs(getZonedParts(timestamp, timeZone));
  // The stamp's own seconds are dropped on both sides: the parts have second resolution,
  // and every real offset is a whole number of minutes.
  return Math.round((zoned - Math.floor(timestamp / 1000) * 1000) / 60_000);
};

/** `UTC`, `UTC-4`, `UTC+5:30` — the prefix the picker puts in front of a city. */
export const formatTimeZoneOffsetLabel = (offsetMinutes: number) => {
  if (offsetMinutes === 0) return 'UTC';

  const sign = offsetMinutes < 0 ? '-' : '+';
  const total = Math.abs(offsetMinutes);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;

  return minutes === 0
    ? `UTC${sign}${hours}`
    : `UTC${sign}${hours}:${String(minutes).padStart(2, '0')}`;
};

export interface ChartTimezoneOption extends ChartTimezoneEntry {
  /** `(UTC+2) Paris`, or just `UTC` / `Exchange` for the two special rows. */
  label: string;
  offsetMinutes: number;
}

/**
 * The picker's rows, in the reference's order: `UTC` and `Exchange` pinned to the top,
 * then the cities sorted by live offset and alphabetically inside an offset. Recomputed
 * per open so a DST changeover is reflected without a reload.
 */
export const buildChartTimezoneOptions = (
  at: number = Date.now(),
  exchangeTimeZone: string | null = null
): ChartTimezoneOption[] => {
  const cities = CHART_TIMEZONE_CITIES.map((entry) => {
    const offsetMinutes = getTimeZoneOffsetMinutes(entry.id, at);
    return {
      ...entry,
      offsetMinutes,
      label: `(${formatTimeZoneOffsetLabel(offsetMinutes)}) ${entry.city}`,
    };
  }).sort((a, b) => a.offsetMinutes - b.offsetMinutes || a.city.localeCompare(b.city));

  return [
    { id: DEFAULT_CHART_TIMEZONE, city: 'UTC', label: 'UTC', offsetMinutes: 0 },
    {
      id: EXCHANGE_TIMEZONE_ID,
      city: 'Exchange',
      label: 'Exchange',
      offsetMinutes: exchangeTimeZone ? getTimeZoneOffsetMinutes(exchangeTimeZone, at) : 0,
    },
    ...cities,
  ];
};

/** Whether `value` is a zone this build offers. Anything else falls back to UTC. */
export const isSupportedChartTimezone = (value: unknown): value is string =>
  typeof value === 'string' && SUPPORTED_TIMEZONE_IDS.has(value);

/**
 * Read a stored preference. A snapshot written by an older build has no timezone at all,
 * and one written by a newer build may name a zone this build dropped — both land on UTC
 * rather than throwing inside a formatter mid-frame.
 */
export const normalizeChartTimezone = (value: unknown): string =>
  isSupportedChartTimezone(value) ? value : DEFAULT_CHART_TIMEZONE;

/**
 * Turn a stored preference into a zone a formatter can take. Only `Exchange` needs
 * resolving; every other value is already an IANA id.
 */
export const resolveChartTimeZone = (
  preference: string,
  exchangeTimeZone: string | null | undefined
) =>
  preference === EXCHANGE_TIMEZONE_ID
    ? (exchangeTimeZone ?? DEFAULT_CHART_TIMEZONE)
    : normalizeChartTimezone(preference);

/** The short label the picker trigger and the chart clock show for a preference. */
export const getChartTimezoneShortLabel = (
  preference: string,
  exchangeTimeZone: string | null | undefined,
  at: number = Date.now()
) => {
  const zone = resolveChartTimeZone(preference, exchangeTimeZone);
  return formatTimeZoneOffsetLabel(getTimeZoneOffsetMinutes(zone, at));
};

/**
 * The full label for a preference — what the settings row reads. `Exchange` keeps its own
 * name and carries the resolved city's offset so the row still says which clock it means.
 */
export const getChartTimezoneLabel = (
  preference: string,
  exchangeTimeZone: string | null | undefined,
  at: number = Date.now()
) => {
  if (preference === EXCHANGE_TIMEZONE_ID) {
    const zone = exchangeTimeZone ?? DEFAULT_CHART_TIMEZONE;
    return `Exchange (${formatTimeZoneOffsetLabel(getTimeZoneOffsetMinutes(zone, at))})`;
  }
  if (preference === DEFAULT_CHART_TIMEZONE) return 'UTC';

  const entry = CHART_TIMEZONE_CITIES.find((city) => city.id === preference);
  if (!entry) return 'UTC';

  return `(${formatTimeZoneOffsetLabel(getTimeZoneOffsetMinutes(entry.id, at))}) ${entry.city}`;
};

/**
 * Device-local copy of the preference.
 *
 * The account layout is the cross-device authority, but it cannot be the only store: a
 * signed-out visitor has no layout autosave at all, and a signed-in one still has to
 * survive the window between a reload and Supabase answering. So every change is written
 * here immediately and read back on mount; a restored layout then overrides it, because a
 * layout carries what the user chose on whichever device they were last on.
 *
 * Not user-scoped, deliberately: this is a display preference for the machine, and it is
 * superseded the moment an account layout lands.
 */
export const CHART_TIMEZONE_STORAGE_KEY = 'procharting.chartTimezone:v1';

export const readStoredChartTimezone = (): string | null => {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(CHART_TIMEZONE_STORAGE_KEY);
    return isSupportedChartTimezone(raw) ? raw : null;
  } catch {
    return null;
  }
};

export const persistChartTimezone = (timezone: string): void => {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(CHART_TIMEZONE_STORAGE_KEY, normalizeChartTimezone(timezone));
  } catch {
    // Storage can be unavailable in private browsing or after quota exhaustion.
  }
};
