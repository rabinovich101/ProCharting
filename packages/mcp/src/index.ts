import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createProChartingMcpServer } from '../../../app/procharts/lib/mcp/server';

const server = createProChartingMcpServer();
await server.connect(new StdioServerTransport());
