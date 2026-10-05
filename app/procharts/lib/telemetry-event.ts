export const TELEMETRY_EVENTS = [
  'heartbeat',
  'runtime_error',
  'unhandled_rejection',
  'render_failed',
  'tool_failed',
  'workflow_completed',
  'deployment_completed',
] as const;
export type TelemetryEventName = (typeof TELEMETRY_EVENTS)[number];
export type TelemetrySource = 'web-client' | 'mobile' | 'mcp-client' | 'ci';

const ERROR_CATEGORIES = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'NetworkError',
  'TimeoutError',
]);

/** Error text, stacks, URLs, account IDs and request bodies never cross this boundary. */
export function errorCategory(error: unknown): string {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined;
  return typeof name === 'string' && ERROR_CATEGORIES.has(name) ? name : 'Error';
}

export function telemetryRoute(pathname: string): string {
  if (pathname === '/') return '/';
  const apiGroups = [
    'asset-details',
    'auth',
    'backtester',
    'binance',
    'breadth',
    'bybit',
    'crypto',
    'finnhub',
    'health',
    'indicators',
    'mcp',
    'observability',
    'ready',
    'scanner',
    'stocks',
    'symbols',
    'telemetry',
    'user-tracking',
  ];
  for (const group of apiGroups) {
    if (pathname === `/api/${group}`) return `/api/${group}`;
    if (pathname.startsWith(`/api/${group}/`)) return `/api/${group}/[resource]`;
  }
  if (pathname.startsWith('/admin/health')) return '/admin/health/[service]';
  for (const route of ['admin', 'auth', 'chart', 'scanner', 'backtest', 'watchlist', 'procharts']) {
    if (pathname === `/${route}` || pathname.startsWith(`/${route}/`)) return `/${route}/[page]`;
  }
  return '/[page]';
}

export interface ClientTelemetryEvent {
  source: TelemetrySource;
  event: TelemetryEventName;
  category?: string;
  route?: string;
  outcome?: 'success' | 'failure' | 'cancelled' | 'skipped';
  workflow?: string;
  runId?: string;
  revision?: string;
}

/** Reconstruct an allowlisted payload instead of copying attacker-controlled fields. */
export function parseTelemetryEvent(value: unknown): ClientTelemetryEvent | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (!['web-client', 'mobile', 'mcp-client', 'ci'].includes(String(candidate.source))) return null;
  if (!TELEMETRY_EVENTS.includes(candidate.event as TelemetryEventName)) return null;
  const event = candidate.event as TelemetryEventName;
  const source = candidate.source as TelemetrySource;
  if ((source === 'ci') !== ['workflow_completed', 'deployment_completed'].includes(event))
    return null;
  if (event === 'tool_failed' && source !== 'mcp-client') return null;
  const outcome = ['success', 'failure', 'cancelled', 'skipped'].includes(String(candidate.outcome))
    ? (candidate.outcome as ClientTelemetryEvent['outcome'])
    : undefined;
  if (source === 'ci' && !outcome) return null;
  return {
    source,
    event,
    category: errorCategory({ name: candidate.category }),
    route: telemetryRoute(
      typeof candidate.route === 'string' ? (candidate.route.split(/[?#]/u)[0] ?? '') : '',
    ),
    ...(outcome ? { outcome } : {}),
    ...(source === 'ci' &&
    [
      'ci',
      'deploy-vm',
      'deploy-kubernetes',
      'publish-images',
      'market-data',
      'scanner-availability',
      'ci-runner',
    ].includes(String(candidate.workflow))
      ? { workflow: String(candidate.workflow) }
      : {}),
    ...(source === 'ci' && /^\d{1,20}$/u.test(String(candidate.runId))
      ? { runId: String(candidate.runId) }
      : {}),
    ...(source === 'ci' && /^[a-f0-9]{40}$/u.test(String(candidate.revision))
      ? { revision: String(candidate.revision) }
      : {}),
  };
}

/** Per-runtime limit bounds noisy errors and repeated failures; heartbeats use the same budget. */
export function createTelemetryBudget(maximum = 12, windowMs = 60_000) {
  let windowStarted = 0;
  let count = 0;
  return (now = Date.now()): boolean => {
    if (now - windowStarted >= windowMs) {
      windowStarted = now;
      count = 0;
    }
    if (count >= maximum) return false;
    count += 1;
    return true;
  };
}
