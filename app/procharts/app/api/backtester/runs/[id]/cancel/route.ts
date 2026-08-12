import { isBacktesterRunId, proxyBacktesterService } from '@/lib/backtester-service';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isBacktesterRunId(id))
    return Response.json({ error: 'Invalid backtest run id.' }, { status: 400 });
  return proxyBacktesterService({ method: 'POST', path: `/backtests/${id}/cancel`, request });
}
