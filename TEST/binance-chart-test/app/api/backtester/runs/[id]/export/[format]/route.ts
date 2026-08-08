import { proxyBacktesterService } from '@/lib/backtester-service';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ format: string; id: string }>;
}

const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request, context: RouteContext) {
  const { format, id } = await context.params;
  if (!RUN_ID_PATTERN.test(id)) {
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
