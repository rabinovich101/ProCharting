import { authenticateBacktesterRequest } from '@/lib/backtester-auth';
import { isBacktesterRunId, proxyBacktesterService } from '@/lib/backtester-service';
import { apiErrorResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ format: string; id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const { format, id } = await context.params;
  if (!isBacktesterRunId(id)) {
    return apiErrorResponse('Invalid backtest run id.', 400);
  }
  if (format !== 'csv' && format !== 'pdf') {
    return apiErrorResponse('Report format must be csv or pdf.', 400);
  }
  const preflight = new URL(request.url).searchParams.get('preflight') === '1';
  // The preflight is a `fetch` and can carry a bearer header; the download that
  // follows is a browser navigation from an anchor and structurally cannot, so
  // it stays guarded by the run id alone. Closing that needs a short-lived
  // signed URL keyed to a run → user record — see the follow-up in todo.md.
  if (preflight) {
    const auth = await authenticateBacktesterRequest(request, 'procharting-backtester-export');
    if (auth.response) return auth.response;
  }
  return proxyBacktesterService({
    path: `/backtests/${id}/export/${format}`,
    request,
    stream: !preflight,
  });
}
