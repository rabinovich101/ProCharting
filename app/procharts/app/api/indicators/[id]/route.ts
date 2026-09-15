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
 * Everything an owner-only write needs before it is allowed to touch the row:
 * a well-formed id, a proven bearer, and a row that belongs to that bearer.
 *
 * It runs before the body is read on purpose. Both writes here compile the
 * caller's source, and compiling a stranger's source on behalf of a row they do
 * not own is the same mistake whichever way it ends.
 */
const authorizeOwnerWrite = async (
  request: NextRequest,
  id: string,
  unauthenticatedMessage: string,
): Promise<
  | { status: 'ok'; supabase: ReturnType<typeof createAdminClient>; userId: string }
  | { status: 'error'; response: Response }
> => {
  if (!INDICATOR_ID_PATTERN.test(id)) {
    return { status: 'error', response: noStoreError('Unknown indicator.', 404) };
  }

  const config = getIndicatorServiceConfig();
  if (!config) return { status: 'error', response: unavailableResponse() };

  const token = getBearerToken(request);
  if (!token) return { status: 'error', response: noStoreError(unauthenticatedMessage, 401) };

  const supabase = createAdminClient(config);
  const writer = await authenticateIndicatorWriter(supabase, token);
  if ('response' in writer) return { status: 'error', response: writer.response };

  const { data: existing, error: existingError } = await supabase
    .from('proscript_indicators')
    .select('id, creator_user_id')
    .eq('id', id)
    .maybeSingle();
  if (existingError) return { status: 'error', response: unavailableResponse() };
  if (!existing) {
    return { status: 'error', response: noStoreError('That indicator no longer exists.', 404) };
  }
  // Same answer for "not yours" as for "gone": which studies a given account
  // published is not something an id-guesser gets to enumerate.
  if (existing.creator_user_id !== writer.userId) {
    return {
      status: 'error',
      response: noStoreError('You can only change indicators you published.', 403),
    };
  }

  return { status: 'ok', supabase, userId: writer.userId };
};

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
  const { id } = await context.params;
  const authorized = await authorizeOwnerWrite(
    request,
    id,
    'Log in to edit a community indicator.',
  );
  if (authorized.status === 'error') return authorized.response;
  const { supabase, userId } = authorized;

  let payload: EditIndicatorPayload;
  try {
    payload = (await request.json()) as EditIndicatorPayload;
  } catch {
    return noStoreError('Invalid indicator payload.', 400);
  }

  const prepared = await prepareIndicatorProgram(request, payload, userId);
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
    .eq('creator_user_id', userId)
    .select(INDICATOR_SELECT)
    .single();

  // `source_hash` is unique across the library, so an edit can land on a study
  // somebody else already published. Saying so is more useful than a 503.
  if (updateError?.code === '23505') {
    return noStoreError('Another published indicator already has this exact source.', 409);
  }
  if (updateError || !updated) return unavailableResponse();

  const indicator = parseSharedProScriptIndicator(toIndicatorRecord(updated, userId));
  return indicator ? noStoreJson({ indicator, status: 'updated' }, 200) : unavailableResponse();
}

/**
 * Take a published study back out of the library.
 *
 * The row goes outright rather than being flagged: a soft delete would have to be
 * filtered out of every read, and the one thing it buys — undo — is not offered
 * here, so it would only leave a hidden row still holding the source hash and
 * still blocking anyone from publishing that study again.
 *
 * What this cannot reach is a chart that already added the study: those carry
 * their own copy of the source. The confirm dialog says so rather than implying a
 * reach the server does not have.
 */
export async function DELETE(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const authorized = await authorizeOwnerWrite(
    request,
    id,
    'Log in to delete a community indicator.',
  );
  if (authorized.status === 'error') return authorized.response;
  const { supabase, userId } = authorized;

  const { data: deleted, error: deleteError } = await supabase
    .from('proscript_indicators')
    .delete()
    .eq('id', id)
    .eq('creator_user_id', userId)
    .select('id')
    .maybeSingle();
  if (deleteError) return unavailableResponse();
  // The ownership check passed and the row is gone anyway: someone deleted it
  // between the two statements. The caller wanted it gone and it is gone.
  if (!deleted) return noStoreJson({ id, status: 'deleted' }, 200);

  return noStoreJson({ id: deleted.id, status: 'deleted' }, 200);
}
