'use client';

import { useEffect } from 'react';

import { reportWebTelemetry } from '@/lib/browser-telemetry';

/** One listener pair per application shell; no error text or browser identity is uploaded. */
export function RuntimeTelemetry() {
  useEffect(() => {
    const handleRuntimeError = (event: ErrorEvent) =>
      reportWebTelemetry('runtime_error', event.error);
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (event.reason?.name !== 'AbortError')
        reportWebTelemetry('unhandled_rejection', event.reason);
    };
    const heartbeat = () => {
      if (document.visibilityState === 'visible') reportWebTelemetry('heartbeat');
    };
    window.addEventListener('error', handleRuntimeError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    document.addEventListener('visibilitychange', heartbeat);
    const interval = window.setInterval(heartbeat, 300_000);
    heartbeat();
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('error', handleRuntimeError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
      document.removeEventListener('visibilitychange', heartbeat);
    };
  }, []);
  return null;
}
