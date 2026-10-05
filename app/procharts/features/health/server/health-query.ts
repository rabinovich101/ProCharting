export const HEALTH_LOG_LEVELS = ['all', 'debug', 'info', 'warn', 'error', 'unknown'] as const;
export const HEALTH_TIME_RANGES = ['15', '60', '360', '1440'] as const;

export interface HealthQuery {
  service: string;
  level: (typeof HEALTH_LOG_LEVELS)[number];
  query: string;
  since: (typeof HEALTH_TIME_RANGES)[number];
}

/** Keep the collector query finite and prevent selectors from becoming paths or commands. */
export function parseHealthQuery(parameters: URLSearchParams): HealthQuery | null {
  const service = parameters.get('service') ?? '';
  const level = parameters.get('level') || 'all';
  const query = parameters.get('query')?.trim() ?? '';
  const since = parameters.get('since') || '60';
  if (
    (service !== '' && !/^[a-z][a-z0-9-]{0,63}$/.test(service)) ||
    !HEALTH_LOG_LEVELS.some((candidate) => candidate === level) ||
    !HEALTH_TIME_RANGES.some((candidate) => candidate === since) ||
    query.length > 200 ||
    Array.from(query).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  ) {
    return null;
  }
  return {
    service,
    level: level as HealthQuery['level'],
    query,
    since: since as HealthQuery['since'],
  };
}
