import { isBacktesterRunId, proxyBacktesterService } from '@/lib/backtester-service';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ format: string; id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const { format, id } = await context.params;
  if (!isBacktesterRunId(id)) {
    return Response.json({ error: 'Invalid backtest run id.' }, { status: 400 });
  }
  if (format !== 'csv' && format !== 'pdf') {
    return Response.json({ error: 'Report format must be csv or pdf.' }, { status: 400 });
  }
  const preflight = new URL(request.url).searchParams.get('preflight') === '1';
  return proxyBacktesterService({
    path: `/backtests/${id}/export/${format}`,
    request,
    stream: !preflight,
  });
}
