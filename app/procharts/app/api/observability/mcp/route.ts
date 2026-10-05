import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import {
  authorizeHealthRead,
  HEALTH_API_HEADERS,
  protectHealthResponse,
} from '@/features/health/server/health-api-access';
import { readHealthMcpBody } from '@/features/health/server/health-mcp-request';
import { createHealthMcpServer } from '@/features/health/server/health-mcp-server';
import { getRequestOrigin } from '@/lib/admin-session';
import { apiErrorResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handleHealthMcpRequest(request: Request): Promise<Response> {
  const rejected = await authorizeHealthRead(request);
  if (rejected) return rejected;

  const origin = request.headers.get('origin');
  const expectedOrigin =
    process.env.PROCHARTS_PUBLIC_ORIGIN?.replace(/\/+$/, '') ??
    getRequestOrigin(request.headers, request.url);
  if (origin && origin !== expectedOrigin) {
    return apiErrorResponse('Cross-origin MCP requests are not allowed.', 403, {
      headers: HEALTH_API_HEADERS,
    });
  }
  if (request.method !== 'POST') {
    return apiErrorResponse('This stateless MCP endpoint accepts POST requests.', 405, {
      headers: { ...HEALTH_API_HEADERS, Allow: 'POST' },
    });
  }

  const parsed = await readHealthMcpBody(request);
  if ('error' in parsed) {
    return apiErrorResponse(parsed.error, parsed.status, { headers: HEALTH_API_HEADERS });
  }

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = createHealthMcpServer();
  try {
    await server.connect(transport);
    return protectHealthResponse(
      await transport.handleRequest(request, { parsedBody: parsed.body }),
    );
  } finally {
    await server.close();
  }
}

export const POST = handleHealthMcpRequest;
export const GET = handleHealthMcpRequest;
export const DELETE = handleHealthMcpRequest;
