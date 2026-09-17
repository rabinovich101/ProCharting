import { readApiErrorMessage } from './api-error.ts';
import {
  compileProScriptIndicator,
  type ProScriptIndicatorPane,
} from './strategy.ts';

export const SHARED_PROSCRIPT_INDICATOR_LIMIT = 100;

/** How much of a study's source hash identifies it outside the database. */
export const PROSCRIPT_INDICATOR_SOURCE_HASH_LENGTH = 12;

/**
 * The prefix of `proscript_indicators.source_hash` for a study's source.
 *
 * That column is `encode(digest(source, 'sha256'), 'hex')` over the stored text, and a compiled
 * study carries its source through verbatim, so hashing what the library hands back reproduces the
 * database's own value -- checked against the published study, which hashes to `f18a3415af9b` on
 * both sides. The scanner needs it because a filter has to name the *source* it was built against,
 * not only the study: editing a study leaves its id alone, and a filter that could not tell the two
 * apart would go on reading values computed from source the study no longer has.
 *
 * Returns null where Web Crypto is unavailable (a non-secure origin), which the caller reads as
 * "this study cannot be filtered on right now" rather than guessing a hash.
 */
export const proScriptIndicatorSourceHash = async (source: string): Promise<string | null> => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(source));
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, PROSCRIPT_INDICATOR_SOURCE_HASH_LENGTH);
  } catch {
    return null;
  }
};

/**
 * The language the author wrote in, not the language that is stored.
 *
 * A published indicator is always stored as ProScript: `python` means "lower this
 * first". The distinction is kept on the row so the picker can say what a study
 * was written in and the editor can reopen it in that dialect.
 */
export type IndicatorLanguage = 'proscript' | 'python';

const INDICATOR_LANGUAGES: readonly IndicatorLanguage[] = ['proscript', 'python'];

export const isIndicatorLanguage = (value: unknown): value is IndicatorLanguage =>
  typeof value === 'string' && INDICATOR_LANGUAGES.includes(value as IndicatorLanguage);

export interface PublishIndicatorRequest {
  language: IndicatorLanguage;
  source: string;
}

export interface SharedProScriptIndicator {
  id: string;
  title: string;
  /** Always ProScript: what every reader compiles and the chart draws. */
  source: string;
  /** The dialect the author wrote in -- authorship, not storage format. */
  language: IndicatorLanguage;
  /** What the author typed. Equal to `source` for a ProScript study. */
  authoredSource: string;
  pane: ProScriptIndicatorPane;
  createdAt: number;
  updatedAt: number;
  /** True when the signed-in reader published it, so only they may edit it. */
  mine: boolean;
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

  const language = isIndicatorLanguage(record.language) ? record.language : 'proscript';
  const authored = record.authoredSource ?? record.authored_source;
  // A Python row without the Python is a row that cannot say what it claims: the
  // picker would label it Python and the editor would open ProScript underneath
  // that label. Drop it the way any other malformed record is dropped.
  if (language === 'python' && (typeof authored !== 'string' || !authored.trim())) return null;

  try {
    const program = compileProScriptIndicator(record.source);
    return {
      id: record.id,
      title: program.title,
      source: program.source,
      language,
      authoredSource: language === 'python' ? (authored as string) : program.source,
      pane: program.pane,
      createdAt,
      updatedAt: readCreatedAt(record.updatedAt ?? record.updated_at) ?? createdAt,
      mine: record.mine === true,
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

const getResponseError = (payload: unknown, fallback: string): string =>
  readApiErrorMessage(payload, fallback).trim() || fallback;

export const fetchSharedProScriptIndicators = async (
  request: typeof fetch = fetch,
  accessToken?: string | null,
): Promise<SharedProScriptIndicator[]> => {
  // The catalog itself is public; the bearer only decides which rows come back
  // marked `mine`, so an expired token costs the edit pencils and nothing else.
  const response = await request('/api/indicators', {
    cache: 'no-store',
    headers: accessToken
      ? { Accept: 'application/json', Authorization: `Bearer ${accessToken}` }
      : { Accept: 'application/json' },
  });
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw new Error(
      getResponseError(payload, 'The community indicator library could not be loaded.'),
    );
  }

  return parseSharedProScriptIndicators(payload);
};

const sendIndicatorProgram = async (
  url: string,
  method: 'POST' | 'PATCH',
  program: PublishIndicatorRequest,
  accessToken: string,
  request: typeof fetch,
  failure: string,
): Promise<SharedProScriptIndicator> => {
  const response = await request(url, {
    body: JSON.stringify({ language: program.language, source: program.source }),
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    method,
  });
  const payload = await readResponsePayload(response);
  if (!response.ok) throw new Error(getResponseError(payload, failure));

  const indicator = parseSharedProScriptIndicator(
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>).indicator : null,
  );
  if (!indicator) throw new Error('The indicator service returned an invalid record.');
  return indicator;
};

export const publishSharedProScriptIndicator = async (
  program: PublishIndicatorRequest,
  accessToken: string,
  request: typeof fetch = fetch,
): Promise<SharedProScriptIndicator> =>
  sendIndicatorProgram(
    '/api/indicators',
    'POST',
    program,
    accessToken,
    request,
    'The indicator could not be published.',
  );

/**
 * Rewrite a published indicator in place.
 *
 * The row is the library entry everyone reads, so an edit updates it rather than
 * forking a second copy -- which is why the route takes the owner's bearer and
 * nobody else's.
 */
export const updateSharedProScriptIndicator = async (
  id: string,
  program: PublishIndicatorRequest,
  accessToken: string,
  request: typeof fetch = fetch,
): Promise<SharedProScriptIndicator> =>
  sendIndicatorProgram(
    `/api/indicators/${encodeURIComponent(id)}`,
    'PATCH',
    program,
    accessToken,
    request,
    'The indicator could not be saved.',
  );

/**
 * Take a published indicator out of the shared library.
 *
 * Owner-only, and irreversible. Charts that already added it keep their own copy
 * of the source, so this removes it from the library and from the author's own
 * charts — not from everyone else's.
 */
export const deleteSharedProScriptIndicator = async (
  id: string,
  accessToken: string,
  request: typeof fetch = fetch,
): Promise<void> => {
  const response = await request(`/api/indicators/${encodeURIComponent(id)}`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
    method: 'DELETE',
  });
  if (!response.ok) {
    const payload = await readResponsePayload(response);
    throw new Error(getResponseError(payload, 'The indicator could not be deleted.'));
  }
};
