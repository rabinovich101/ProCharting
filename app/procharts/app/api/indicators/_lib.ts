import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { isIndicatorLanguage, type IndicatorLanguage } from '@/lib/sharedIndicators';
import { compilePythonIndicator } from '@/lib/indicator-python-service';
import {
  ProScriptError,
  compileProScriptIndicator,
  type CompiledProScriptIndicator,
} from '@/lib/strategy';
import { apiErrorResponse } from '@/lib/api-error';
import { distributedAdmission } from '@/lib/distributed-admission';
import { trustedClientAddress } from '@/lib/trusted-client-address';

/**
 * Everything `POST /api/indicators` and `PATCH /api/indicators/[id]` both need.
 *
 * Publishing a study and rewriting one are the same act on the same row: the same
 * identity check, the same lowering of Python, the same ProScript compile. Only the
 * write at the end differs, so only the write lives in the routes.
 */

interface IndicatorServiceConfig {
  serviceRoleKey: string;
  supabaseUrl: string;
}

const INDICATOR_CLIENT_INFO = 'procharting-shared-indicators';

/** `creator_user_id` never reaches a client: it is read here to derive `mine`. */
export const INDICATOR_SELECT =
  'id, source, created_at, updated_at, language, authored_source, creator_user_id';

export const MAX_PUBLISHED_INDICATORS_PER_USER = 50;

// The Python branch reaches a compute backend before the per-user publish cap can
// apply, so it carries its own bound (rate-limiting.md 1, 3.2). The runner sheds
// at four concurrent compiles and market-data at two; this keeps one account from
// being the reason either of them starts shedding.
const PYTHON_COMPILE_WINDOW_MS = 60_000;
const MAX_PYTHON_COMPILES_PER_USER_WINDOW = 20;
const MAX_PYTHON_COMPILES_PER_IP_WINDOW = 40;
const PYTHON_COMPILE_LEASE_MS = 30_000;

const getFirstEnv = (...names: string[]): string | null => {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return null;
};

export const getIndicatorServiceConfig = (): IndicatorServiceConfig | null => {
  const supabaseUrl = getFirstEnv('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL');
  const serviceRoleKey = getFirstEnv(
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_SECRET_KEY',
    'SERVICE_ROLE_KEY',
  );
  return supabaseUrl && serviceRoleKey ? { serviceRoleKey, supabaseUrl } : null;
};

export const createAdminClient = (config: IndicatorServiceConfig) =>
  createClient(config.supabaseUrl, config.serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { 'X-Client-Info': INDICATOR_CLIENT_INFO } },
  });

export const getBearerToken = (request: Request): string | null => {
  const authorization = request.headers.get('authorization')?.trim();
  if (!authorization?.toLowerCase().startsWith('bearer ')) return null;
  return authorization.slice('bearer '.length).trim() || null;
};

export const noStoreError = (message: string, status: number) =>
  apiErrorResponse(message, status, { headers: { 'Cache-Control': 'no-store' } });

export const noStoreJson = (body: Record<string, unknown>, status: number) =>
  NextResponse.json(body, {
    headers: { 'Cache-Control': 'no-store' },
    status,
  });

export const unavailableResponse = () =>
  noStoreError('The community indicator library is not available yet.', 503);

/**
 * A row as the browser sees it: camelCase, ownership as a boolean, and no
 * `creator_user_id` — which account published a study is nobody else's business.
 */
export const toIndicatorRecord = (
  row: Record<string, unknown>,
  viewerUserId: string | null,
): Record<string, unknown> => {
  const { creator_user_id: creatorUserId, ...rest } = row;
  return {
    ...rest,
    mine: typeof creatorUserId === 'string' && creatorUserId === viewerUserId,
  };
};

export interface PreparedIndicatorProgram {
  program: CompiledProScriptIndicator;
  language: IndicatorLanguage;
  /** The Python the author wrote; null when they wrote the ProScript directly. */
  authoredSource: string | null;
}

export type PrepareIndicatorResult =
  | { status: 'ready'; prepared: PreparedIndicatorProgram }
  | { status: 'error'; response: Response };

/**
 * Turn what the author wrote into the ProScript the library stores.
 *
 * Python is authoring input, not a second stored dialect: it is lowered here and
 * everything downstream — the hash, the row, every reader — sees one language. The
 * lowering runs in the AST-only compiler behind market-data, never in this process.
 */
export const prepareIndicatorProgram = async (
  request: Request,
  payload: { language?: unknown; source?: unknown },
  userId: string,
): Promise<PrepareIndicatorResult> => {
  if (typeof payload.source !== 'string') {
    return { status: 'error', response: noStoreError('Indicator source is required.', 400) };
  }
  const language: IndicatorLanguage = isIndicatorLanguage(payload.language)
    ? payload.language
    : 'proscript';

  let proscriptSource = payload.source;
  if (language === 'python') {
    const ip = trustedClientAddress(request.headers);
    const admission = await distributedAdmission.acquire({
      group: 'indicator-python-compile',
      leaseTtlMs: PYTHON_COMPILE_LEASE_MS,
      rates: [
        {
          identity: userId,
          limit: MAX_PYTHON_COMPILES_PER_USER_WINDOW,
          scope: 'user',
          windowMs: PYTHON_COMPILE_WINDOW_MS,
        },
        {
          identity: ip,
          limit: MAX_PYTHON_COMPILES_PER_IP_WINDOW,
          scope: 'ip',
          windowMs: PYTHON_COMPILE_WINDOW_MS,
        },
      ],
      concurrency: [{ identity: userId, limit: 1, scope: 'user' }],
    });
    if (admission.status !== 'acquired') {
      return {
        status: 'error',
        response:
          admission.status === 'unavailable'
            ? noStoreError('Python indicator compilation is temporarily unavailable.', 503)
            : noStoreError('Too many Python compiles. Wait a minute and try again.', 429),
      };
    }

    try {
      const lowered = await compilePythonIndicator(payload.source, request.signal);
      if (lowered.status === 'invalid') {
        return { status: 'error', response: noStoreError(lowered.message, 400) };
      }
      if (lowered.status === 'unavailable') {
        return { status: 'error', response: noStoreError(lowered.message, 503) };
      }
      proscriptSource = lowered.proscriptSource;
    } finally {
      await admission.release();
    }
  }

  try {
    return {
      status: 'ready',
      prepared: {
        program: compileProScriptIndicator(proscriptSource),
        language,
        authoredSource: language === 'python' ? payload.source : null,
      },
    };
  } catch (error) {
    return {
      status: 'error',
      response: noStoreError(
        error instanceof ProScriptError ? error.message : 'The indicator could not be compiled.',
        400,
      ),
    };
  }
};

/**
 * Verify the bearer before compiling. Compiling runs attacker-supplied source, so it
 * must sit behind a proven identity rather than behind the mere presence of an
 * `Authorization` header (security.md 1, zero trust).
 */
export const authenticateIndicatorWriter = async (
  supabase: SupabaseClient,
  token: string,
): Promise<{ userId: string } | { response: Response }> => {
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    return { response: noStoreError('Your session expired. Log in again to publish.', 401) };
  }
  return { userId: data.user.id };
};

/** The reader's id when the optional bearer proves one, otherwise null. */
export const readViewerUserId = async (
  supabase: SupabaseClient,
  token: string | null,
): Promise<string | null> => {
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  return error || !data.user ? null : data.user.id;
};
