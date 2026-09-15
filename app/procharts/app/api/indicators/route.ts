import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';
import {
  SHARED_PROSCRIPT_INDICATOR_LIMIT,
  isIndicatorLanguage,
  parseSharedProScriptIndicator,
  type IndicatorLanguage,
} from '@/lib/sharedIndicators';
import { compilePythonIndicator } from '@/lib/indicator-python-service';
import {
  ProScriptError,
  compileProScriptIndicator,
  type CompiledProScriptIndicator,
} from '@/lib/strategy';
import { apiErrorResponse } from '@/lib/api-error';
import { distributedAdmission } from '@/lib/distributed-admission';
import { trustedClientAddress } from '@/lib/trusted-client-address';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface IndicatorServiceConfig {
  serviceRoleKey: string;
  supabaseUrl: string;
}

interface PublishIndicatorPayload {
  language?: unknown;
  source?: unknown;
}

const INDICATOR_CLIENT_INFO = 'procharting-shared-indicators';
const INDICATOR_SELECT = 'id, source, created_at';
const MAX_PUBLISHED_INDICATORS_PER_USER = 50;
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

const getIndicatorServiceConfig = (): IndicatorServiceConfig | null => {
  const supabaseUrl = getFirstEnv('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL');
  const serviceRoleKey = getFirstEnv(
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_SECRET_KEY',
    'SERVICE_ROLE_KEY',
  );
  return supabaseUrl && serviceRoleKey ? { serviceRoleKey, supabaseUrl } : null;
};

const createAdminClient = (config: IndicatorServiceConfig) =>
  createClient(config.supabaseUrl, config.serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { 'X-Client-Info': INDICATOR_CLIENT_INFO } },
  });

const getBearerToken = (request: NextRequest): string | null => {
  const authorization = request.headers.get('authorization')?.trim();
  if (!authorization?.toLowerCase().startsWith('bearer ')) return null;
  return authorization.slice('bearer '.length).trim() || null;
};

const noStoreError = (message: string, status: number) =>
  apiErrorResponse(message, status, { headers: { 'Cache-Control': 'no-store' } });

const noStoreJson = (body: Record<string, unknown>, status: number) =>
  NextResponse.json(body, {
    headers: { 'Cache-Control': 'no-store' },
    status,
  });

const unavailableResponse = () =>
  noStoreError('The community indicator library is not available yet.', 503);

export async function GET() {
  const config = getIndicatorServiceConfig();
  if (!config) return unavailableResponse();

  const supabase = createAdminClient(config);
  const { data, error } = await supabase
    .from('proscript_indicators')
    .select(INDICATOR_SELECT)
    .order('created_at', { ascending: false })
    .limit(SHARED_PROSCRIPT_INDICATOR_LIMIT);

  if (error || !Array.isArray(data)) return unavailableResponse();

  return noStoreJson(
    {
      indicators: data
        .map((row) => parseSharedProScriptIndicator(row))
        .filter((indicator) => indicator !== null),
    },
    200,
  );
}

export async function POST(request: NextRequest) {
  const config = getIndicatorServiceConfig();
  if (!config) return unavailableResponse();

  const token = getBearerToken(request);
  if (!token) return noStoreError('Log in to publish a community indicator.', 401);

  // Verify the bearer before compiling. `compileProScriptIndicator` runs attacker-supplied
  // source, so it must sit behind a proven identity rather than behind the mere presence of
  // an `Authorization` header (security.md 1, zero trust).
  const supabase = createAdminClient(config);
  const { data: userResult, error: userError } = await supabase.auth.getUser(token);
  if (userError || !userResult.user) {
    return noStoreError('Your session expired. Log in again to publish.', 401);
  }

  let payload: PublishIndicatorPayload;
  try {
    payload = (await request.json()) as PublishIndicatorPayload;
  } catch {
    return noStoreError('Invalid indicator payload.', 400);
  }

  if (typeof payload.source !== 'string') {
    return noStoreError('Indicator source is required.', 400);
  }
  const language: IndicatorLanguage = isIndicatorLanguage(payload.language)
    ? payload.language
    : 'proscript';

  // Python is authoring input, not a second stored dialect: it is lowered to
  // ProScript here and everything downstream -- the hash, the row, every reader
  // -- sees one language. The lowering runs in the AST-only compiler behind
  // market-data, never in this process.
  let proscriptSource = payload.source;
  if (language === 'python') {
    const ip = trustedClientAddress(request.headers);
    const admission = await distributedAdmission.acquire({
      group: 'indicator-python-compile',
      leaseTtlMs: PYTHON_COMPILE_LEASE_MS,
      rates: [
        {
          identity: userResult.user.id,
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
      concurrency: [{ identity: userResult.user.id, limit: 1, scope: 'user' }],
    });
    if (admission.status !== 'acquired') {
      return admission.status === 'unavailable'
        ? noStoreError('Python indicator compilation is temporarily unavailable.', 503)
        : noStoreError('Too many Python compiles. Wait a minute and try again.', 429);
    }

    try {
      const lowered = await compilePythonIndicator(payload.source, request.signal);
      if (lowered.status === 'invalid') return noStoreError(lowered.message, 400);
      if (lowered.status === 'unavailable') return noStoreError(lowered.message, 503);
      proscriptSource = lowered.proscriptSource;
    } finally {
      await admission.release();
    }
  }

  let program: CompiledProScriptIndicator;
  try {
    program = compileProScriptIndicator(proscriptSource);
  } catch (error) {
    return noStoreError(error instanceof ProScriptError ? error.message : 'The indicator could not be compiled.', 400);
  }

  const sourceHash = createHash('sha256').update(program.source).digest('hex');
  const findExisting = () =>
    supabase
      .from('proscript_indicators')
      .select(INDICATOR_SELECT)
      .eq('source_hash', sourceHash)
      .maybeSingle();
  const { data: existing, error: existingError } = await findExisting();
  if (existingError) return unavailableResponse();

  if (existing) {
    const indicator = parseSharedProScriptIndicator(existing);
    return indicator ? noStoreJson({ indicator, status: 'existing' }, 200) : unavailableResponse();
  }

  const { count: publisherCount, error: publisherCountError } = await supabase
    .from('proscript_indicators')
    .select('id', { count: 'exact', head: true })
    .eq('creator_user_id', userResult.user.id);
  if (publisherCountError) return unavailableResponse();
  if ((publisherCount ?? 0) >= MAX_PUBLISHED_INDICATORS_PER_USER) {
    return noStoreError(`Each account can publish up to ${MAX_PUBLISHED_INDICATORS_PER_USER} indicators.`, 429);
  }

  const { data: inserted, error: insertError } = await supabase
    .from('proscript_indicators')
    .insert({
      creator_user_id: userResult.user.id,
      pane: program.pane,
      schema_version: program.version,
      source: program.source,
      title: program.title,
    })
    .select(INDICATOR_SELECT)
    .single();

  if (insertError?.code === '23505') {
    const { data: racedExisting, error: racedError } = await findExisting();
    if (racedError || !racedExisting) return unavailableResponse();
    const indicator = parseSharedProScriptIndicator(racedExisting);
    return indicator ? noStoreJson({ indicator, status: 'existing' }, 200) : unavailableResponse();
  }
  if (insertError || !inserted) return unavailableResponse();

  const indicator = parseSharedProScriptIndicator(inserted);
  return indicator ? noStoreJson({ indicator, status: 'published' }, 201) : unavailableResponse();
}
