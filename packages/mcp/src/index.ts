import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createProChartingMcpServer } from '../../../TEST/binance-chart-test/lib/mcp/server';

const server = createProChartingMcpServer();
await server.connect(new StdioServerTransport());
