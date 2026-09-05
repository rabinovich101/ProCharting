import { isDailyPlusTimeframe, timeframeToMilliseconds } from '@/features/chart/lib/timeframes';
import type { TimeStep } from '@/features/chart/lib/timeframes';
import { DEFAULT_CHART_TIMEZONE, getZonedParts } from '@/features/chart/lib/timezones';

/**
 * Every formatter here takes the display time zone explicitly and defaults to UTC, so a
 * caller that has not been threaded yet renders the same text it always did instead of
 * silently falling back to the viewer's machine clock.
 *
 * The rule these share: a label's *branch* and a label's *text* must be decided in the
 * same zone. The pre-timezone code asked a `Date` for `getUTCHours()` but printed with
 * `toLocaleTimeString`, so for anyone outside UTC the "midnight ⇒ show the date" rule fired
 * on the wrong bar and the month/year emphasis bolded the wrong tick. `getZonedParts` is
 * the single source both sides now read.
 */

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const pad2 = (value: number) => String(value).padStart(2, '0');

/**
 * The date grammar every time-axis badge shares: `Sat 27 Sep '25`, spelled in `timeZone`.
 */
const formatBadgeDate = (timestamp: number, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: '2-digit',
    timeZone,
  }).formatToParts(new Date(timestamp));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? '';

  // en-GB renders September as the four-letter "Sept"; the badge is always three letters,
  // and a wider month would jitter the badge width.
  return `${part('weekday')} ${part('day')} ${part('month').slice(0, 3)} '${part('year')}`;
};

/** The reference's start-point badge format: `Re: Sat 27 Sep '25`. */
export const formatReplayBadgeDate = (timestamp: number, timeZone: string = DEFAULT_CHART_TIMEZONE) =>
  formatBadgeDate(timestamp, timeZone);

/**
 * The time-axis badge under the crosshair and under a drawing's time anchor. A 1d/1w/1M bar
 * spans a whole day or longer, so the clock is dropped and the date is the whole label: a
 * daily bar carries no meaningful time of day — a stock daily is stamped at the session
 * open, so the clock read `16:30` — and the badge has to agree with the date-only tick it
 * covers.
 */
export const formatAxisTimeLabel = (
  timestamp: number,
  timeframe: string,
  timeZone: string = DEFAULT_CHART_TIMEZONE
) => {
  if (isDailyPlusTimeframe(timeframe)) return formatBadgeDate(timestamp, timeZone);

  const parts = getZonedParts(timestamp, timeZone);
  return `${MONTH_NAMES[parts.month - 1]} ${parts.day}, ${pad2(parts.hour)}:${pad2(parts.minute)}`;
};

/**
 * How far the display zone's wall clock runs ahead of UTC at `timestamp`, in milliseconds.
 * Added to a stamp before bucketing so a sub-day bucket boundary lands on a round local
 * time rather than a round UTC one.
 */
const getZoneShiftMs = (timestamp: number, timeZone: string) => {
  const { year, month, day, hour, minute, second } = getZonedParts(timestamp, timeZone);
  return Date.UTC(year, month - 1, day, hour, minute, second) - Math.floor(timestamp / 1000) * 1000;
};

/**
 * Which label group a tick belongs to. Two ticks sharing a bucket collapse to one label, so
 * the bucket has to be computed in the display zone: in UTC-only arithmetic a viewer on
 * `Asia/Kolkata` would get day labels breaking 5.5 hours into their afternoon.
 */
export const getTimelineTickBucket = (
  timestamp: number,
  step: TimeStep,
  timeZone: string = DEFAULT_CHART_TIMEZONE
) => {
  if (step.unit === 'month') {
    const { year, month } = getZonedParts(timestamp, timeZone);
    return Math.floor((year * 12 + (month - 1)) / step.step);
  }
  if (step.unit === 'year') {
    return Math.floor(getZonedParts(timestamp, timeZone).year / step.step);
  }
  if (step.unit === 'week' || step.unit === 'day') {
    const { year, month, day } = getZonedParts(timestamp, timeZone);
    return Math.floor(Date.UTC(year, month - 1, day) / step.durationMs);
  }

  // Sub-day steps divide evenly into a day in every zone with a whole- or half-hour
  // offset, so bucketing the raw stamp keeps ticks on round wall-clock times.
  return Math.floor((timestamp + getZoneShiftMs(timestamp, timeZone)) / step.durationMs);
};

/** True when the stamp falls on midnight of the display zone's calendar day. */
const isZonedMidnight = (timestamp: number, timeZone: string) => {
  const { hour, minute } = getZonedParts(timestamp, timeZone);
  return hour === 0 && minute === 0;
};

/** The x-axis tick's text. */
export const formatTimelineTickLabel = (
  timestamp: number,
  step: TimeStep,
  timeZone: string = DEFAULT_CHART_TIMEZONE
) => {
  const parts = getZonedParts(timestamp, timeZone);

  if (step.unit === 'year') return String(parts.year);
  if (step.unit === 'month') {
    return parts.month === 1 ? String(parts.year) : MONTH_NAMES[parts.month - 1];
  }
  if (step.unit === 'week' || step.unit === 'day') {
    return `${MONTH_NAMES[parts.month - 1]} ${parts.day}`;
  }
  if (parts.hour === 0 && parts.minute === 0) {
    return `${MONTH_NAMES[parts.month - 1]} ${parts.day}`;
  }

  return `${pad2(parts.hour)}:${pad2(parts.minute)}`;
};

/** Whether a tick is bolded as a month or year boundary. */
export const getTimelineTickEmphasis = (
  timestamp: number,
  step: TimeStep,
  timeZone: string = DEFAULT_CHART_TIMEZONE
): 'none' | 'month' | 'year' => {
  const parts = getZonedParts(timestamp, timeZone);

  if (step.unit === 'year' || (step.unit === 'month' && parts.month === 1)) return 'year';

  const showsCalendarDate =
    step.unit === 'week' || step.unit === 'day' || (parts.hour === 0 && parts.minute === 0);

  return showsCalendarDate && parts.day === 1 ? 'month' : 'none';
};

/** Whether a tick sits on a day boundary, which the axis paints as a major gridline. */
export const isTimelineMajorTick = (timestamp: number, timeZone: string = DEFAULT_CHART_TIMEZONE) =>
  isZonedMidnight(timestamp, timeZone);

/** The chart clock's readout: `17:05:44 UTC`, `19:05:44 UTC+2`. */
export const formatChartClock = (timestamp: number, timeZone: string, offsetLabel: string) => {
  const { hour, minute, second } = getZonedParts(timestamp, timeZone);
  return `${pad2(hour)}:${pad2(minute)}:${pad2(second)} ${offsetLabel}`;
};

/** The data window's `Date` row. */
export const formatZonedDate = (timestamp: number, timeZone: string = DEFAULT_CHART_TIMEZONE) => {
  const { year, month, day } = getZonedParts(timestamp, timeZone);
  return `${pad2(day)}/${pad2(month)}/${year}`;
};

/** The data window's `Time` row. */
export const formatZonedTime = (timestamp: number, timeZone: string = DEFAULT_CHART_TIMEZONE) => {
  const { hour, minute } = getZonedParts(timestamp, timeZone);
  return `${pad2(hour)}:${pad2(minute)}`;
};

export const formatCountdown = (timeframe: string, candleOpenTime: number) => {
  const remainingMs = candleOpenTime + timeframeToMilliseconds(timeframe) - Date.now();
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return '';

  const totalSeconds = Math.floor(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};
