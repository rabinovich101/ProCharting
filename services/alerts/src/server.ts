import { createServer, type Server, type ServerResponse } from 'node:http';

import type { WorkerState } from './worker.ts';

const json = (response: ServerResponse, status: number, value: unknown): void => {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
};

/** Internal health API; deployments keep this port off the public ingress. */
export const createAlertsServer = (
  state: WorkerState,
  options: { readonly enabled: boolean; readonly pollMs: number; readonly stopping: () => boolean },
): Server =>
  createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed' });
    if (url.pathname === '/live') {
      return json(response, options.stopping() ? 503 : 200, { ok: !options.stopping() });
    }
    if (url.pathname === '/health') {
      // A follower waiting for the lock is healthy; a leader must have finished a recent pass.
      const recent =
        state.lastCycleAt !== null && Date.now() - state.lastCycleAt < options.pollMs * 4 + 60_000;
      const warmingUp = Date.now() - state.startedAt < options.pollMs * 4 + 60_000;
      const ok = !options.stopping() && (!options.enabled || !state.leader || recent || warmingUp);
      return json(response, ok ? 200 : 503, { ok, enabled: options.enabled, worker: state });
    }
    if (url.pathname === '/status') return json(response, 200, { enabled: options.enabled, worker: state });
    return json(response, 404, { error: 'Not found' });
  });
