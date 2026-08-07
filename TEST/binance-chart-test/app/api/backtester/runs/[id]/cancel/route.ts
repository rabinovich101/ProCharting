import { proxyBacktesterService } from '@/lib/backtester-service';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!RUN_ID_PATTERN.test(id))
    return Response.json({ error: 'Invalid backtest run id.' }, { status: 400 });
  return proxyBacktesterService({ method: 'POST', path: `/backtests/${id}/cancel`, request });
}
