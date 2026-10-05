import type { Instrumentation } from 'next';
import { telemetryRoute } from './lib/telemetry-event';

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { logProjectEvent } = await import('./lib/project-logger');
    const { setApiFailureReporter } = await import('./lib/api-error');
    setApiFailureReporter((status, code) => {
      void import('next/headers')
        .then(async ({ headers }) => {
          const requestHeaders = await headers();
          logProjectEvent(
            'error',
            'api_response_failed',
            'An API operation returned a server error.',
            {
              status,
              code,
              requestId: requestHeaders.get('x-request-id')?.match(/^[a-f0-9-]{36}$/u)?.[0],
              route: telemetryRoute(requestHeaders.get('x-procharts-route') ?? ''),
            },
          );
        })
        .catch(() =>
          logProjectEvent(
            'error',
            'api_response_failed',
            'An API operation returned a server error.',
            { status, code },
          ),
        );
    });
    logProjectEvent('info', 'application_started', 'Web application runtime started.');
  }
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { logProjectEvent } = await import('./lib/project-logger');
    logProjectEvent('error', 'request_failed', 'The server could not complete a request.', {
      error,
      method: request.method,
      requestId: String(request.headers['x-request-id'] ?? '').match(/^[a-f0-9-]{36}$/u)?.[0],
      // Route templates preserve the call site without account IDs, queries or headers.
      route: context.routePath,
      routeType: context.routeType,
      router: context.routerKind,
    });
  }
};
