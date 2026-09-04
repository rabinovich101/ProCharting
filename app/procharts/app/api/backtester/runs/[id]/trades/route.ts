import { authenticateBacktesterRequest } from '@/lib/backtester-auth';
import { isBacktesterRunId, proxyBacktesterService } from '@/lib/backtester-service';
import { apiErrorResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isBacktesterRunId(id)) {
    return apiErrorResponse('Invalid backtest run id.', 400);
  }
  const auth = await authenticateBacktesterRequest(request, 'procharting-backtester-trades');
  if (auth.response) return auth.response;
  return proxyBacktesterService({ path: `/backtests/${id}/trades`, request });
}
