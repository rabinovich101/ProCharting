import { config } from './config.ts';
import { createDb } from './db.ts';
import { createServer } from './server.ts';

if (!config.databaseUrl) {
  console.error('[market-data] DATABASE_URL is required.');
  process.exit(1);
}

const db = createDb(config.databaseUrl, config.dbPoolMax);
const server = createServer(db);

server.listen(config.port, () => {
  console.log(`[market-data] listening on :${config.port}`);
});

const shutdown = () => {
  console.log('[market-data] shutting down');
  server.close();
  void db.end().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
