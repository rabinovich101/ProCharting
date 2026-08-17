import { timeframeToMilliseconds } from '@/features/chart/lib/timeframes';

/** The reference's start-point badge format: `Re: Sat 27 Sep '25`. */
export const formatReplayBadgeDate = (timestamp: number) => {
  const date = new Date(timestamp);
  const weekday = date.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
  // en-GB renders September as the four-letter "Sept"; the reference badge is always
  // three letters, and a wider month would jitter the badge width.
  const month = date.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }).slice(0, 3);

  return `${weekday} ${date.getUTCDate()} ${month} '${String(date.getUTCFullYear()).slice(-2)}`;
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
