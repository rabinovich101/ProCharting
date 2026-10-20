/**
 * HTTP client for the durable backtester, used by the MCP tools.
 *
 * Deliberately not `@/lib/backtester-service`: that module is a `Response`-in /
 * `Response`-out Next.js proxy that reads `MARKET_DATA_URL` at module load. This
 * one is plain `fetch` with no `server-only` and no `next/*` import, so
 * `packages/mcp/build.mjs` bundles it into the stdio binary unchanged, and it
 * reads its environment per call — the stdio process outlives any one config.
 */

import { readApiErrorMessage } from '../api-error.ts';
import {
  BACKTESTER_MAX_ACTIVE_SELECTED_RUNS,
  BACKTESTER_RETENTION_DAYS,
} from './backtesterVocabulary';

const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * Which host answers, and therefore which URL shape to build. The service
 * exposes `/backtests/:id/results`; the app proxies it at
 * `/api/backtester/runs/:id/results` — note the extra `runs` segment. This is a
 * path map rather than a prefix because of that difference.
 */
type BacktesterStyle = 'service' | 'app';

interface BacktesterBase {
  origin: string;
  style: BacktesterStyle;
}

const PATHS = {
  service: {
    proscriptScreen: '/screens/proscript',
    universe: '/backtests/universe',
    create: '/backtests',
    run: (id: string) => `/backtests/${id}`,
    results: (id: string) => `/backtests/${id}/results`,
    trades: (id: string) => `/backtests/${id}/trades`,
    cancel: (id: string) => `/backtests/${id}/cancel`,
  },
  app: {
    proscriptScreen: '/api/backtester/proscript-screen',
    universe: '/api/backtester/universe',
    create: '/api/backtester/runs',
    run: (id: string) => `/api/backtester/runs/${id}`,
    results: (id: string) => `/api/backtester/runs/${id}/results`,
    trades: (id: string) => `/api/backtester/runs/${id}/trades`,
    cancel: (id: string) => `/api/backtester/runs/${id}/cancel`,
  },
} as const satisfies Record<BacktesterStyle, Record<string, unknown>>;

export const BACKTESTER_NOT_CONFIGURED =
  'The durable US-stock backtester is not configured. Set PROCHARTING_API_URL to a ' +
  'ProCharting deployment (for example https://procharts.thefiscalwire.com), or ' +
  'MARKET_DATA_URL to a self-hosted market-data service. Unlike backtest_proscript, a ' +
  'durable run sends the strategy source to that host.';

/**
 * Read per call, never at module load: one long-lived stdio process may be
 * reconfigured between calls, and the Next route wants the request-time value.
 */
export const resolveBacktesterBase = (): BacktesterBase => {
  const service = process.env.MARKET_DATA_URL?.replace(/\/+$/, '');
  if (service) return { origin: service, style: 'service' };
  const app = process.env.PROCHARTING_API_URL?.replace(/\/+$/, '');
  if (app) return { origin: app, style: 'app' };
  throw new Error(BACKTESTER_NOT_CONFIGURED);
};

export const isBacktesterConfigured = (): boolean =>
  Boolean(process.env.MARKET_DATA_URL || process.env.PROCHARTING_API_URL);

export const timeoutMs = (): number =>
  Number(process.env.PROCHARTING_MCP_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;

export const appAccessToken = (): string | null =>
  process.env.PROCHARTING_ACCESS_TOKEN?.trim() || null;

const isLoopbackHostname = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase();
  if (normalized === 'localhost' || normalized === 'localhost.' || normalized === '[::1]') {
    return true;
  }

  const octets = normalized.split('.');
  return (
    octets.length === 4 &&
    octets[0] === '127' &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
  );
};

/** The access token travels over HTTPS, or plain HTTP to a loopback host during development. */
export const canSendAppAccessToken = (url: URL): boolean =>
  url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHostname(url.hostname));

const readError = async (response: Response): Promise<string> => {
  try {
    return readApiErrorMessage(await response.json(), '');
  } catch {
    return '';
  }
};

/**
 * The thrown message is what the model reads and acts on, so each status carries
 * its own recovery instruction. 409 and 429 are two different queues and must
 * not be collapsed: the selected-run limit is an advisory lock that answers 429,
 * while the single active full-universe run is a unique index that answers 409.
 */
const raiseForStatus = async (
  response: Response,
  id?: string,
  operation: 'backtest' | 'screen' = 'backtest',
): Promise<never> => {
  const serviceError = await readError(response);
  if (response.status === 400) {
    throw new Error(serviceError || 'The backtester rejected the request.');
  }
  if (response.status === 401) {
    throw new Error(
      serviceError ||
        'The ProCharting app requires a signed-in access token. Set PROCHARTING_ACCESS_TOKEN or use a trusted MARKET_DATA_URL.',
    );
  }
  if (response.status === 404) {
    throw new Error(
      `${id ? `Backtest run ${id}` : 'That backtest run'} was not found. ` +
        `Runs are kept for ${BACKTESTER_RETENTION_DAYS} days.`,
    );
  }
  if (response.status === 409) {
    throw new Error(
      `${serviceError || 'The backtester refused the request.'} A full-universe run may already ` +
        'be active, the universe version may have changed, or this runId was reused with ' +
        'different parameters.',
    );
  }
  if (response.status === 429) {
    const retryAfter = response.headers.get('retry-after') ?? '30';
    if (operation === 'screen') {
      throw new Error(
        `${serviceError || 'The ProScript scanner is busy.'} Retry in ${retryAfter} seconds.`,
      );
    }
    throw new Error(
      `${serviceError || 'The backtester queue is full.'} At most ` +
        `${BACKTESTER_MAX_ACTIVE_SELECTED_RUNS} selected-symbol runs may be active at once. ` +
        `Retry in ${retryAfter} seconds.`,
    );
  }
  if (response.status === 503) {
    throw new Error(serviceError || 'The backtester service is unavailable.');
  }
  throw new Error(`The backtester returned HTTP ${response.status}.`);
};

interface BacktesterRequest {
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  /** Only for the message of a 404. */
  runId?: string;
  operation?: 'backtest' | 'screen';
}

const backtesterFetch = async <T>({
  path,
  query,
  body,
  runId,
  operation = 'backtest',
}: BacktesterRequest): Promise<T> => {
  const base = resolveBacktesterBase();
  const url = new URL(`${base.origin}${path}`);
  const accessToken = base.style === 'app' ? appAccessToken() : null;
  if (accessToken && !canSendAppAccessToken(url)) {
    throw new Error(
      'Refusing to send PROCHARTING_ACCESS_TOKEN over non-loopback HTTP. Use an HTTPS ' +
        'PROCHARTING_API_URL, a loopback app URL for local development, or a trusted MARKET_DATA_URL.',
    );
  }
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }

  let response: Response;
  try {
    response = await fetch(url, {
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      method: body === undefined ? 'GET' : 'POST',
      signal: AbortSignal.timeout(timeoutMs()),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      if (operation === 'screen') {
        throw new Error(
          `The ProScript stock scanner did not answer within ${Math.round(timeoutMs() / 1000)}s at ${base.origin}.`,
        );
      }
      // A timed-out request says nothing about the run, which is durable and
      // keeps going server-side.
      throw new Error(
        `The backtester did not answer within ${Math.round(timeoutMs() / 1000)}s at ${base.origin}. ` +
          'Any run that was already created is unaffected — poll it with get_us_backtest.',
      );
    }
    throw new Error(
      `${operation === 'screen' ? 'The ProScript stock scanner' : 'The backtester'} at ${base.origin} is unreachable.`,
    );
  }

  if (!response.ok) await raiseForStatus(response, runId, operation);
  return (await response.json()) as T;
};

export type BacktesterRunStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'partial'
  | 'cancelled'
  | 'failed';

export const isTerminalBacktesterStatus = (status: BacktesterRunStatus): boolean =>
  status === 'completed' || status === 'partial' || status === 'cancelled' || status === 'failed';

export interface BacktesterRunResource {
  id: string;
  scope: 'selected' | 'full';
  status: BacktesterRunStatus;
  strategyLanguage?: 'proscript' | 'python';
  strategyHash: string;
  engineVersion: string;
  timeframe: string;
  requestedBars: number;
  startTime: number | null;
  endTime: number | null;
  asOf: number;
  universeVersion: string;
  progress: { total: number; completed: number; succeeded: number; failed: number };
  summary: Record<string, unknown> | null;
  cancellationRequested: boolean;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface BacktesterResultResource {
  ordinal: number;
  symbol: string;
  status: 'success' | 'error' | 'queued';
  barsUsed: number;
  historyStart: number | null;
  historyEnd: number | null;
  metrics: Record<string, unknown> | null;
  error: string | null;
}

export interface BacktesterResultsPage {
  runId: string;
  total: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  /**
   * What the service actually ordered by. Absent on a deployment older than the
   * result-sort change, which silently returns target order — so this is echoed
   * from the response rather than from the request.
   */
  sort?: string | null;
  direction?: string;
  results: BacktesterResultResource[];
}

export interface BacktesterTradeResource extends Record<string, unknown> {
  symbol: string;
  tradeOrdinal: number;
}

export interface BacktesterTradesPage {
  runId: string;
  total: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  sort?: string | null;
  direction?: string;
  trades: BacktesterTradeResource[];
}

export interface CreateBacktesterRunBody {
  requestId: string;
  scope: 'selected' | 'full';
  symbols?: string[];
  universeVersion?: string;
  strategyLanguage?: 'proscript' | 'python';
  strategySource: string;
  timeframe: string;
  requestedBars: number;
  startTime?: number;
  endTime?: number;
}

export interface ProScriptScreenRequest {
  source: string;
  signal: 'enterLong' | 'exitLong' | 'enterShort' | 'exitShort';
  timeframe: '1d' | '1w' | '1M';
  requestedBars: number;
  symbols: string[];
  sortBy?: string;
  direction?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
}

export interface ProScriptScreenResource {
  title: string;
  signal: ProScriptScreenRequest['signal'];
  timeframe: ProScriptScreenRequest['timeframe'];
  requestedBars: number;
  asOf: number | null;
  universeSize: number;
  coverage: {
    withHistory: number;
    atAsOf: number;
    evaluated: number;
    insufficientBars: number;
    failed: number;
  };
  matched: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  sortBy: string;
  direction: 'asc' | 'desc';
  series: string[];
  rows: Array<{
    symbol: string;
    time: number;
    matchingRuleLines: number[];
    values: Record<string, number | null>;
  }>;
}

export const fetchProScriptScreen = async (
  body: ProScriptScreenRequest,
): Promise<ProScriptScreenResource> => {
  const base = resolveBacktesterBase();
  return backtesterFetch<ProScriptScreenResource>({
    path: PATHS[base.style].proscriptScreen,
    body,
    operation: 'screen',
  });
};

/**
 * The current universe version, which `scope: "full"` must echo exactly. Fetched
 * for the caller rather than asked of it: a model cannot know this value, and a
 * stale one is a 409.
 */
export const fetchUniverseVersion = async (): Promise<string> => {
  const base = resolveBacktesterBase();
  const page = await backtesterFetch<{ version?: string }>({
    path: PATHS[base.style].universe,
    query: { offset: 0, limit: 1 },
  });
  if (typeof page.version !== 'string' || !page.version) {
    throw new Error('The backtester did not report a universe version.');
  }
  return page.version;
};

export const createBacktesterRun = async (
  body: CreateBacktesterRunBody,
): Promise<BacktesterRunResource> => {
  const base = resolveBacktesterBase();
  return backtesterFetch<BacktesterRunResource>({ path: PATHS[base.style].create, body });
};

export const fetchBacktesterRun = async (id: string): Promise<BacktesterRunResource> => {
  const base = resolveBacktesterBase();
  return backtesterFetch<BacktesterRunResource>({ path: PATHS[base.style].run(id), runId: id });
};

export const fetchBacktesterResults = async (
  id: string,
  query: Record<string, string | number | undefined>,
): Promise<BacktesterResultsPage> => {
  const base = resolveBacktesterBase();
  return backtesterFetch<BacktesterResultsPage>({
    path: PATHS[base.style].results(id),
    query,
    runId: id,
  });
};

export const fetchBacktesterTrades = async (
  id: string,
  query: Record<string, string | number | undefined>,
): Promise<BacktesterTradesPage> => {
  const base = resolveBacktesterBase();
  return backtesterFetch<BacktesterTradesPage>({
    path: PATHS[base.style].trades(id),
    query,
    runId: id,
  });
};

export const cancelBacktesterRun = async (id: string): Promise<BacktesterRunResource> => {
  const base = resolveBacktesterBase();
  return backtesterFetch<BacktesterRunResource>({
    path: PATHS[base.style].cancel(id),
    body: {},
    runId: id,
  });
};
