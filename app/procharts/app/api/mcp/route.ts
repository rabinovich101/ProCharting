import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import { admitAnonymousRequest } from '@/lib/anonymous-rate-limit';
import { createProChartingMcpServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Stateless streamable HTTP: a fresh server + transport per request, no session
// store. Exposes only public market data and the sandboxed ProScript runtime,
// matching the data posture of the existing /api/scanner route. That market data
// includes TradingView scan data: screen_us_stocks, scan_us_stocks_proscript and
// scan_market screen TradingView's universe and index membership and return its
// market cap, and scan_market its sector and fundamentals too
// (docs/architecture/mcp-server.md). get_financials, SEC and lake data only, is
// stdio-only.
//
// `durableBacktester: false` is what keeps that true. This route authenticates
// nobody, and a durable run is addressed by a bare UUID that carries no owner —
// so serving those tools here would let an anonymous caller read, start, or
// cancel runs, bypassing the bearer check and rate limits on
// /api/backtester/runs. `accountTools: false` keeps get_financials off for the
// same reason: it would read as whichever account the server's token belongs
// to. The stdio binary keeps the full set.
// The route authenticates nobody and every tool call reaches market data or the sandboxed
// ProScript runtime, so a per-IP bucket is the only bound available (rate-limiting.md 1).
// The ceiling is generous because one MCP conversation issues many small tool calls; it
// exists to stop a loop, not to pace normal use.
//
// Rate only, no concurrency cap: the streamable-HTTP transport returns a Response whose body
// is still being written, so `release()` in the finally below runs when the response is
// constructed rather than when the exchange ends. A concurrency limit measured that way would
// not mean what it says.
const MCP_RATE_LIMIT = 120;
const MCP_RATE_WINDOW_MS = 60_000;
const MCP_LEASE_TTL_MS = 120_000;

const handleMcpRequest = async (request: Request): Promise<Response> => {
  const admission = await admitAnonymousRequest(request, {
    group: 'mcp-http',
    whenAddressUnknown: 'share-bucket',
    leaseTtlMs: MCP_LEASE_TTL_MS,
    limit: MCP_RATE_LIMIT,
    windowMs: MCP_RATE_WINDOW_MS,
  });
  if (admission.status === 'rejected') return admission.response;

  try {
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    const server = createProChartingMcpServer({ durableBacktester: false, accountTools: false });
    await server.connect(transport);
    return await transport.handleRequest(request);
  } finally {
    await admission.release();
  }
};

export const GET = handleMcpRequest;
export const POST = handleMcpRequest;
export const DELETE = handleMcpRequest;
