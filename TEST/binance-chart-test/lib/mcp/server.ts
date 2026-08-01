import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { callMcpTool, MCP_TOOL_DEFINITIONS } from './tools';

export const MCP_SERVER_NAME = 'procharting-mcp';
export const MCP_SERVER_VERSION = '0.1.0';

// Fresh instance per caller: stdio creates one for the process lifetime, the
// HTTP route creates one per request (stateless streamable HTTP mode).
export const createProChartingMcpServer = (): Server => {
  const server = new Server(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOL_DEFINITIONS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const result = await callMcpTool(
        request.params.name,
        (request.params.arguments ?? {}) as Record<string, unknown>,
      );
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      };
    } catch (error) {
      return {
        content: [{
          type: 'text' as const,
          text: error instanceof Error ? error.message : 'Tool call failed.',
        }],
        isError: true as const,
      };
    }
  });

  return server;
};
