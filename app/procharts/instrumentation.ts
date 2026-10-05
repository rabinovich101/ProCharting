import type { Instrumentation } from 'next';

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { logProjectEvent } = await import('./lib/project-logger');
    logProjectEvent('info', 'application_started', 'Web application runtime started.');
  }
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { logProjectEvent } = await import('./lib/project-logger');
    logProjectEvent('error', 'request_failed', 'The server could not complete a request.', {
      error,
      method: request.method,
      // Route templates preserve the call site without account IDs, queries or headers.
      route: context.routePath,
      routeType: context.routeType,
      router: context.routerKind,
    });
  }
};
