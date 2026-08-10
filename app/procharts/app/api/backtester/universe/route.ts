import { proxyBacktesterService } from '@/lib/backtester-service';

export const dynamic = 'force-dynamic';

export const GET = (request: Request) =>
  proxyBacktesterService({ path: '/backtests/universe', request });
