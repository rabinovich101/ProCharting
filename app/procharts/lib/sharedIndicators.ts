import {
  compileProScriptIndicator,
  type CompiledProScriptIndicator,
  type ProScriptIndicatorPane,
} from './strategy.ts';

export const SHARED_PROSCRIPT_INDICATOR_LIMIT = 100;

export interface SharedProScriptIndicator {
  id: string;
  title: string;
  source: string;
  pane: ProScriptIndicatorPane;
  createdAt: number;
}

const readCreatedAt = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
};

export const parseSharedProScriptIndicator = (value: unknown): SharedProScriptIndicator | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const createdAt = readCreatedAt(record.createdAt ?? record.created_at);
  if (
    typeof record.id !== 'string' ||
    !record.id.trim() ||
    typeof record.source !== 'string' ||
    createdAt === null
  ) {
    return null;
  }

  try {
    const program = compileProScriptIndicator(record.source);
    return {
      id: record.id,
      title: program.title,
      source: program.source,
      pane: program.pane,
      createdAt,
    };
  } catch {
    return null;
  }
};

export const parseSharedProScriptIndicators = (value: unknown): SharedProScriptIndicator[] => {
  const candidates = Array.isArray(value)
    ? value
    : value &&
        typeof value === 'object' &&
        Array.isArray((value as Record<string, unknown>).indicators)
      ? ((value as Record<string, unknown>).indicators as unknown[])
      : [];
  const ids = new Set<string>();
  const indicators: SharedProScriptIndicator[] = [];

  for (const candidate of candidates.slice(0, SHARED_PROSCRIPT_INDICATOR_LIMIT)) {
    const indicator = parseSharedProScriptIndicator(candidate);
    if (!indicator || ids.has(indicator.id)) continue;
    ids.add(indicator.id);
    indicators.push(indicator);
  }

  return indicators;
};

const readResponsePayload = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};

const getResponseError = (payload: unknown, fallback: string): string => {
  if (payload && typeof payload === 'object') {
    const error = (payload as Record<string, unknown>).error;
    if (typeof error === 'string' && error.trim()) return error;
  }
  return fallback;
};

export const fetchSharedProScriptIndicators = async (
  request: typeof fetch = fetch,
): Promise<SharedProScriptIndicator[]> => {
  const response = await request('/api/indicators', {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw new Error(
      getResponseError(payload, 'The community indicator library could not be loaded.'),
    );
  }

  return parseSharedProScriptIndicators(payload);
};

export const publishSharedProScriptIndicator = async (
  program: CompiledProScriptIndicator,
  accessToken: string,
  request: typeof fetch = fetch,
): Promise<SharedProScriptIndicator> => {
  const response = await request('/api/indicators', {
    body: JSON.stringify({ source: program.source }),
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  });
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw new Error(getResponseError(payload, 'The indicator could not be published.'));
  }

  const indicator = parseSharedProScriptIndicator(
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>).indicator : null,
  );
  if (!indicator) throw new Error('The indicator service returned an invalid record.');
  return indicator;
};
