import { createHash } from 'node:crypto';
import { type NextRequest } from 'next/server';
import {
  SHARED_PROSCRIPT_INDICATOR_LIMIT,
  parseSharedProScriptIndicator,
} from '@/lib/sharedIndicators';
import {
  INDICATOR_SELECT,
  MAX_PUBLISHED_INDICATORS_PER_USER,
  authenticateIndicatorWriter,
  createAdminClient,
  getBearerToken,
  getIndicatorServiceConfig,
  noStoreError,
  noStoreJson,
  prepareIndicatorProgram,
  readViewerUserId,
  toIndicatorRecord,
  unavailableResponse,
} from './_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface PublishIndicatorPayload {
  language?: unknown;
  source?: unknown;
}

export async function GET(request: NextRequest) {
  const config = getIndicatorServiceConfig();
  if (!config) return unavailableResponse();

  const supabase = createAdminClient(config);
  // The library is public: the bearer is optional and only decides which rows come
  // back marked `mine`, so a signed-out reader still gets the whole catalog.
  const viewerUserId = await readViewerUserId(supabase, getBearerToken(request));
  const { data, error } = await supabase
    .from('proscript_indicators')
    .select(INDICATOR_SELECT)
    .order('created_at', { ascending: false })
    .limit(SHARED_PROSCRIPT_INDICATOR_LIMIT);

  if (error || !Array.isArray(data)) return unavailableResponse();

  return noStoreJson(
    {
      indicators: data
        .map((row) => parseSharedProScriptIndicator(toIndicatorRecord(row, viewerUserId)))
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

  const supabase = createAdminClient(config);
  const writer = await authenticateIndicatorWriter(supabase, token);
  if ('response' in writer) return writer.response;

  let payload: PublishIndicatorPayload;
  try {
    payload = (await request.json()) as PublishIndicatorPayload;
  } catch {
    return noStoreError('Invalid indicator payload.', 400);
  }

  const prepared = await prepareIndicatorProgram(request, payload, writer.userId);
  if (prepared.status === 'error') return prepared.response;
  const { program, language, authoredSource } = prepared.prepared;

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
    const indicator = parseSharedProScriptIndicator(toIndicatorRecord(existing, writer.userId));
    return indicator ? noStoreJson({ indicator, status: 'existing' }, 200) : unavailableResponse();
  }

  const { count: publisherCount, error: publisherCountError } = await supabase
    .from('proscript_indicators')
    .select('id', { count: 'exact', head: true })
    .eq('creator_user_id', writer.userId);
  if (publisherCountError) return unavailableResponse();
  if ((publisherCount ?? 0) >= MAX_PUBLISHED_INDICATORS_PER_USER) {
    return noStoreError(`Each account can publish up to ${MAX_PUBLISHED_INDICATORS_PER_USER} indicators.`, 429);
  }

  const { data: inserted, error: insertError } = await supabase
    .from('proscript_indicators')
    .insert({
      authored_source: authoredSource,
      creator_user_id: writer.userId,
      language,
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
    const indicator = parseSharedProScriptIndicator(
      toIndicatorRecord(racedExisting, writer.userId),
    );
    return indicator ? noStoreJson({ indicator, status: 'existing' }, 200) : unavailableResponse();
  }
  if (insertError || !inserted) return unavailableResponse();

  const indicator = parseSharedProScriptIndicator(toIndicatorRecord(inserted, writer.userId));
  return indicator ? noStoreJson({ indicator, status: 'published' }, 201) : unavailableResponse();
}
