import { createServer, type Server } from 'node:http';

export const HEALTH_TOKEN_FIXTURE_URL = 'http://127.0.0.1:3101';
export const HEALTH_TOKEN_FIXTURE_KEY = 'health-token-e2e-local-service-role';

type TokenRow = Record<string, unknown>;

/** Models the table boundary only; production token generation and authorization run unchanged. */
export class HealthTokenStoreFixture {
  private server: Server | undefined;
  isAvailable = true;
  readonly rows: TokenRow[] = [];
  readonly requests: Array<{ method: string; pathname: string; status: number }> = [];

  reset() {
    this.isAvailable = true;
    this.rows.length = 0;
    this.requests.length = 0;
  }

  async start() {
    this.server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', HEALTH_TOKEN_FIXTURE_URL);
      const method = request.method ?? 'GET';
      const reply = (status: number, body: unknown) => {
        this.requests.push({ method, pathname: url.pathname, status });
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      if (
        request.headers.authorization !== `Bearer ${HEALTH_TOKEN_FIXTURE_KEY}` ||
        request.headers.apikey !== HEALTH_TOKEN_FIXTURE_KEY
      ) {
        reply(401, { message: 'Fixture service role required.' });
        return;
      }
      if (url.pathname !== '/rest/v1/health_api_tokens') {
        reply(404, { message: 'This fixture only implements the health API token table.' });
        return;
      }
      if (!this.isAvailable) {
        reply(503, { message: 'Token storage is unavailable.' });
        return;
      }
      const matches = (row: TokenRow) => {
        for (const [column, filter] of url.searchParams.entries()) {
          if (['select', 'order', 'limit', 'offset'].includes(column)) continue;
          const [operator, ...parts] = filter.split('.');
          const value = parts.join('.');
          if (operator === 'eq' && String(row[column]) !== value) return false;
          if (operator === 'is' && value === 'null' && row[column] != null) return false;
          if (operator === 'gt' && String(row[column]) <= value) return false;
        }
        return true;
      };
      if (method === 'GET') {
        const rows = this.rows.filter(matches).map((row) => ({ ...row }));
        rows.sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)));
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? rows.length);
        reply(200, rows.slice(offset, offset + limit));
        return;
      }
      let body = '';
      for await (const chunk of request) body += chunk;
      const payload: unknown = body ? JSON.parse(body) : {};
      if (method === 'POST' && payload && typeof payload === 'object') {
        const rows = (Array.isArray(payload) ? payload : [payload]) as TokenRow[];
        const inserted = rows.map((row) => ({ last_used_at: null, revoked_at: null, ...row }));
        this.rows.push(...inserted);
        reply(201, inserted);
        return;
      }
      if (method === 'PATCH' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
        const rows = this.rows.filter(matches);
        for (const row of rows) Object.assign(row, payload);
        reply(200, rows);
        return;
      }
      reply(405, { message: 'Unsupported fixture method.' });
    });
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject);
      this.server?.listen(3101, '127.0.0.1', resolve);
    });
  }

  async stop() {
    if (!this.server) return;
    await new Promise<void>((resolve, reject) =>
      this.server?.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
