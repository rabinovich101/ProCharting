import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import { createProChartingMcpServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Stateless streamable HTTP: a fresh server + transport per request, no session
// store. Exposes only public market data and the sandboxed ProScript runtime,
// matching the data posture of the existing /api/scanner route.
const handleMcpRequest = async (request: Request): Promise<Response> => {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  const server = createProChartingMcpServer();
  await server.connect(transport);
  return transport.handleRequest(request);
};

export const GET = handleMcpRequest;
export const POST = handleMcpRequest;
export const DELETE = handleMcpRequest;
