import { type NextRequest } from 'next/server';
import { parseSharedProScriptIndicator } from '@/lib/sharedIndicators';
import {
  INDICATOR_SELECT,
  authenticateIndicatorWriter,
  createAdminClient,
  getBearerToken,
  getIndicatorServiceConfig,
  noStoreError,
  noStoreJson,
  prepareIndicatorProgram,
  toIndicatorRecord,
  unavailableResponse,
} from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface EditIndicatorPayload {
  language?: unknown;
  source?: unknown;
}

const INDICATOR_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Rewrite a published indicator in place.
 *
 * The row is the library entry every reader sees, so an edit updates it rather than
 * forking a second copy — which is exactly why it is owner-only. The identity is
 * proven and the ownership checked *before* the source is compiled: compiling runs
 * the caller's source, and running a stranger's source on behalf of a row they do
 * not own is the same mistake whichever way it ends.
 */
export async function PATCH(request: NextRequest, context: RouteContext) {
  const config = getIndicatorServiceConfig();
  if (!config) return unavailableResponse();

  const { id } = await context.params;
  if (!INDICATOR_ID_PATTERN.test(id)) return noStoreError('Unknown indicator.', 404);

  const token = getBearerToken(request);
  if (!token) return noStoreError('Log in to edit a community indicator.', 401);

  const supabase = createAdminClient(config);
  const writer = await authenticateIndicatorWriter(supabase, token);
  if ('response' in writer) return writer.response;

  const { data: existing, error: existingError } = await supabase
    .from('proscript_indicators')
    .select('id, creator_user_id')
    .eq('id', id)
    .maybeSingle();
  if (existingError) return unavailableResponse();
  if (!existing) return noStoreError('That indicator no longer exists.', 404);
  // Same answer for "not yours" as for "gone": which studies a given account
  // published is not something an id-guesser gets to enumerate.
  if (existing.creator_user_id !== writer.userId) {
    return noStoreError('You can only edit indicators you published.', 403);
  }

  let payload: EditIndicatorPayload;
  try {
    payload = (await request.json()) as EditIndicatorPayload;
  } catch {
    return noStoreError('Invalid indicator payload.', 400);
  }

  const prepared = await prepareIndicatorProgram(request, payload, writer.userId);
  if (prepared.status === 'error') return prepared.response;
  const { program, language, authoredSource } = prepared.prepared;

  const { data: updated, error: updateError } = await supabase
    .from('proscript_indicators')
    .update({
      authored_source: authoredSource,
      language,
      pane: program.pane,
      schema_version: program.version,
      source: program.source,
      title: program.title,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('creator_user_id', writer.userId)
    .select(INDICATOR_SELECT)
    .single();

  // `source_hash` is unique across the library, so an edit can land on a study
  // somebody else already published. Saying so is more useful than a 503.
  if (updateError?.code === '23505') {
    return noStoreError('Another published indicator already has this exact source.', 409);
  }
  if (updateError || !updated) return unavailableResponse();

  const indicator = parseSharedProScriptIndicator(toIndicatorRecord(updated, writer.userId));
  return indicator ? noStoreJson({ indicator, status: 'updated' }, 200) : unavailableResponse();
}
