import { authenticateBacktesterRequest } from '@/lib/backtester-auth';
import { isBacktesterRunId, proxyBacktesterService } from '@/lib/backtester-service';
import { apiErrorResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isBacktesterRunId(id))
    return apiErrorResponse('Invalid backtest run id.', 400);
  // The only state-changing route in this tree, and the one that most needs the
  // check: a run id used to be enough to stop someone else's backtest.
  const auth = await authenticateBacktesterRequest(request, 'procharting-backtester-cancel');
  if (auth.response) {
    void request.body?.cancel().catch(() => {});
    return auth.response;
  }
  return proxyBacktesterService({ method: 'POST', path: `/backtests/${id}/cancel`, request });
}
