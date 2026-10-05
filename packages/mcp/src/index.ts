import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createProChartingMcpServer } from '../../../app/procharts/lib/mcp/server';

import { reportMcpTelemetry, startMcpTelemetry } from './telemetry';

const stopTelemetry = startMcpTelemetry();
const server = createProChartingMcpServer({}, (error) => {
  void reportMcpTelemetry('tool_failed', error);
});
process.once('exit', stopTelemetry);
await server.connect(new StdioServerTransport());
