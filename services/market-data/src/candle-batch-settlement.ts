import { INTERVAL_MS, type Interval } from './intervals.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SIP_DELAY_MS = 15 * MINUTE_MS;
const LIVE_REQUEST_WINDOW_MS = 3 * DAY_MS;
const NEW_YORK_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
});

interface LocalDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

interface SettledCandidate {
  time: number;
  settlementEnd: number;
}

const newYorkParts = (time: number): LocalDateTime => {
  const parts = new Map(
    NEW_YORK_FORMATTER.formatToParts(new Date(time)).map((part) => [part.type, part.value]),
  );
  const number = (key: Intl.DateTimeFormatPartTypes): number => Number(parts.get(key));
  return {
    year: number('year'),
    month: number('month'),
    day: number('day'),
    hour: number('hour'),
    minute: number('minute'),
  };
};

/** Converts a New York wall-clock time to its UTC epoch without hard-coding either DST offset. */
const newYorkTime = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number => {
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  let estimate = desired;
  for (let iteration = 0; iteration < 3; iteration += 1) {
    const actual = newYorkParts(estimate);
    const represented = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
    );
    const adjustment = desired - represented;
    estimate += adjustment;
    if (adjustment === 0) break;
  }
  return estimate;
};

const localDate = (baseDate: number, daysBack: number): { year: number; month: number; day: number; weekday: number; } => {
  const value = new Date(baseDate - daysBack * DAY_MS);
  return {
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
    weekday: value.getUTCDay(),
  };
};

const intradayCandidates = (
  interval: Exclude<Interval, '1w' | '1M'>,
  baseDate: number,
): SettledCandidate[] => {
  const candidates: SettledCandidate[] = [];
  for (let daysBack = 0; daysBack < 14; daysBack += 1) {
    const date = localDate(baseDate, daysBack);
    if (date.weekday === 0 || date.weekday === 6) continue;
    const open = newYorkTime(date.year, date.month, date.day, 9, 30);
    const close = newYorkTime(date.year, date.month, date.day, 16, 0);

    if (interval === '1d') {
      candidates.push({ time: open, settlementEnd: close });
      continue;
    }

    if (interval === '4h' || interval === '8h' || interval === '12h') {
      const duration = INTERVAL_MS[interval];
      const buckets = new Map<number, number>();
      for (let sourceTime = open; sourceTime < close; sourceTime += HOUR_MS) {
        const bucket = Math.floor(sourceTime / duration) * duration;
        buckets.set(bucket, Math.min(sourceTime + HOUR_MS, close));
      }
      for (const [time, settlementEnd] of buckets) candidates.push({ time, settlementEnd });
      continue;
    }

    const duration = INTERVAL_MS[interval];
    for (let time = open; time < close; time += duration) {
      candidates.push({ time, settlementEnd: Math.min(time + duration, close) });
    }
  }
  return candidates;
};

const weeklyCutoff = (observation: number, endTime: number, baseDate: number): number => {
  const current = new Date(baseDate);
  const daysSinceMonday = (current.getUTCDay() + 6) % 7;
  const weekStart = baseDate - daysSinceMonday * DAY_MS;
  const monday = new Date(weekStart);
  const fridayClose = newYorkTime(
    monday.getUTCFullYear(),
    monday.getUTCMonth() + 1,
    monday.getUTCDate() + 4,
    16,
    0,
  );
  return observation >= fridayClose + SIP_DELAY_MS
    ? Math.min(endTime, fridayClose)
    : Math.min(endTime, weekStart - 1);
};

const monthlyCutoff = (observation: number, endTime: number, current: LocalDateTime): number => {
  const monthStart = Date.UTC(current.year, current.month - 1, 1);
  const lastDate = new Date(Date.UTC(current.year, current.month, 0));
  while (lastDate.getUTCDay() === 0 || lastDate.getUTCDay() === 6) {
    lastDate.setUTCDate(lastDate.getUTCDate() - 1);
  }
  const lastClose = newYorkTime(
    lastDate.getUTCFullYear(),
    lastDate.getUTCMonth() + 1,
    lastDate.getUTCDate(),
    16,
    0,
  );
  return observation >= lastClose + SIP_DELAY_MS
    ? Math.min(endTime, lastClose)
    : Math.min(endTime, monthStart - 1);
};

/**
 * Maximum canonical candle key that can be settled at the requested observation time. Historical
 * reads retain their exact inclusive end; live reads exclude Yahoo's forming row and respect the
 * regular US session, UTC-floored higher-hour buckets, weekends, and both New York DST offsets.
 * Holiday and early-close days remain conservative because absent rows simply make the database
 * choose the prior covered cohort.
 */
export const settledCandleBatchEndTime = (
  interval: Interval,
  endTime: number,
  now = Date.now(),
): number => {
  if (endTime < now - LIVE_REQUEST_WINDOW_MS) return endTime;
  const observation = Math.min(endTime, now);
  const current = newYorkParts(observation);
  const baseDate = Date.UTC(current.year, current.month - 1, current.day);
  if (interval === '1w') return weeklyCutoff(observation, endTime, baseDate);
  if (interval === '1M') return monthlyCutoff(observation, endTime, current);

  const latest = intradayCandidates(interval, baseDate)
    .filter(
      (candidate) =>
        candidate.time <= endTime && candidate.settlementEnd + SIP_DELAY_MS <= observation,
    )
    .sort((left, right) => left.time - right.time)
    .at(-1);
  return latest?.time ?? 0;
};
