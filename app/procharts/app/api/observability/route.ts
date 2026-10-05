import {
  authorizeHealthRead,
  HEALTH_API_HEADERS,
} from '@/features/health/server/health-api-access';
import { parseHealthQuery } from '@/features/health/server/health-query';
import { getHealthSnapshot } from '@/features/health/server/health-snapshot';
import { apiErrorResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const rejected = await authorizeHealthRead(request);
  if (rejected) return rejected;

  const query = parseHealthQuery(new URL(request.url).searchParams);
  if (!query) {
    return apiErrorResponse('Invalid log filters.', 400, { headers: HEALTH_API_HEADERS });
  }
  return Response.json(await getHealthSnapshot(query, process.env, fetch, request.signal), {
    headers: HEALTH_API_HEADERS,
  });
}
