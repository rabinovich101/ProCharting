import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { callMcpTool, isCompactResultTool, listMcpTools, type McpToolScope } from './tools';

export const MCP_SERVER_NAME = 'procharting-mcp';
export const MCP_SERVER_VERSION = '0.1.0';

// Fresh instance per caller: stdio creates one for the process lifetime, the
// HTTP route creates one per request (stateless streamable HTTP mode). The
// scope travels with the instance because the two transports do not have the
// same trust: stdio is the caller's own machine, HTTP is anonymous.
export const createProChartingMcpServer = (
  scope: McpToolScope = {},
  onToolFailure?: (error: unknown) => void,
): Server => {
  const server = new Server(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  // Resolved per request, not per process: the durable-backtester tools depend
  // on environment that a long-lived stdio process may gain between calls.
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listMcpTools(scope),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const result = await callMcpTool(
        request.params.name,
        (request.params.arguments ?? {}) as Record<string, unknown>,
        scope,
      );
      const text = isCompactResultTool(request.params.name)
        ? JSON.stringify(result)
        : JSON.stringify(result, null, 2);
      return {
        content: [{ type: 'text' as const, text }],
      };
    } catch (error) {
      try {
        onToolFailure?.(error);
      } catch {
        /* Telemetry must preserve the tool response. */
      }
      return {
        content: [
          {
            type: 'text' as const,
            text: error instanceof Error ? error.message : 'Tool call failed.',
          },
        ],
        isError: true as const,
      };
    }
  });

  return server;
};
