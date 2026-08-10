import { proxyBacktesterService } from '@/lib/backtester-service';

export const dynamic = 'force-dynamic';

export const POST = (request: Request) =>
  proxyBacktesterService({ method: 'POST', path: '/backtests', request });
