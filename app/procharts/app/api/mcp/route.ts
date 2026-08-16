import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import { createProChartingMcpServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Stateless streamable HTTP: a fresh server + transport per request, no session
// store. Exposes only public market data and the sandboxed ProScript runtime,
// matching the data posture of the existing /api/scanner route.
//
// `durableBacktester: false` is what keeps that true. This route authenticates
// nobody, and a durable run is addressed by a bare UUID that carries no owner —
// so serving those tools here would let an anonymous caller read, start, or
// cancel runs, bypassing the bearer check and rate limits on
// /api/backtester/runs. The stdio binary keeps the full set.
const handleMcpRequest = async (request: Request): Promise<Response> => {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  const server = createProChartingMcpServer({ durableBacktester: false });
  await server.connect(transport);
  return transport.handleRequest(request);
};

export const GET = handleMcpRequest;
export const POST = handleMcpRequest;
export const DELETE = handleMcpRequest;
