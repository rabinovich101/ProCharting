import { createObservabilityServer } from './server.mjs';

const server = createObservabilityServer({ token: process.env.OBSERVABILITY_TOKEN });
server.listen(8096, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close();
    server.closeAllConnections();
  });
}
