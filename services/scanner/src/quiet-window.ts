/**
 * The daily stretch in which the financials worker makes no upstream calls.
 *
 * The production VM reboots at 08:00 Asia/Jerusalem (a root cron), and its data disk stays
 * saturated until about 08:40 while Postgres recovers and every service restarts. A pass started
 * just before 08:00 is killed mid-write, and one started before 08:50 competes with that recovery
 * for the disk. The window is defined on the VM's local clock, so it is computed in that zone with
 * `Intl` and moves with daylight saving time instead of drifting by an hour twice a year.
 */
const QUIET_WINDOW_TIME_ZONE = 'Asia/Jerusalem';
const QUIET_WINDOW_START_MS = (7 * 60 + 55) * 60_000;
const QUIET_WINDOW_END_MS = (8 * 60 + 50) * 60_000;

const localClockFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: QUIET_WINDOW_TIME_ZONE,
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Milliseconds since local midnight in Asia/Jerusalem. Its offsets are whole hours. */
const readLocalTimeOfDayMs = (nowMs: number): number => {
  const parts = localClockFormatter.formatToParts(nowMs);
  const readPart = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const seconds = (readPart('hour') * 60 + readPart('minute')) * 60 + readPart('second');
  return seconds * 1_000 + (((nowMs % 1_000) + 1_000) % 1_000);
};

/** True from 07:55 (inclusive) to 08:50 (exclusive) Asia/Jerusalem local time. */
export const isInQuietWindow = (nowMs: number): boolean => {
  const timeOfDayMs = readLocalTimeOfDayMs(nowMs);
  return timeOfDayMs >= QUIET_WINDOW_START_MS && timeOfDayMs < QUIET_WINDOW_END_MS;
};

/**
 * How long until the window ends, or 0 outside it. No daylight-saving change falls inside the
 * window (Israel changes clocks at 02:00), so local time and elapsed time advance together here.
 */
export const getQuietWindowRemainingMs = (nowMs: number): number => {
  const timeOfDayMs = readLocalTimeOfDayMs(nowMs);
  if (timeOfDayMs < QUIET_WINDOW_START_MS || timeOfDayMs >= QUIET_WINDOW_END_MS) return 0;
  return QUIET_WINDOW_END_MS - timeOfDayMs;
};
