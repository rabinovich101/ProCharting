import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { AppState, Text, View } from 'react-native';

import { createTelemetryBudget } from '../../procharts/lib/telemetry-event';
import { getMobileAuthClient } from '../features/auth/lib/mobile-auth-client';
import { sendMobileTelemetry } from './mobile-telemetry-transport';

const admit = createTelemetryBudget();

/** Telemetry uses the signed-in session and configured app origin; no session data enters the body. */
async function report(
  event: 'heartbeat' | 'runtime_error' | 'render_failed' | 'unhandled_rejection',
  error?: unknown,
): Promise<void> {
  if (!admit()) return;
  try {
    const client = await getMobileAuthClient();
    const { data } = await client.supabase.auth.getSession();
    if (!data.session?.access_token) return;
    await sendMobileTelemetry(client.websiteOrigin, data.session.access_token, event, error);
  } catch {
    /* Diagnostics must not interrupt native navigation or authentication. */
  }
}

type RuntimeErrorHandler = (error: Error, isFatal?: boolean) => void;
type NativeRuntime = typeof globalThis & {
  ErrorUtils?: {
    getGlobalHandler(): RuntimeErrorHandler;
    setGlobalHandler(handler: RuntimeErrorHandler): void;
  };
};

export function MobileRuntimeTelemetry(): null {
  useEffect(() => {
    const heartbeat = (): void => {
      if (AppState.currentState === 'active') void report('heartbeat');
    };
    const subscription = AppState.addEventListener('change', heartbeat);
    const interval = setInterval(heartbeat, 300_000);
    const runtime = globalThis as NativeRuntime;
    const originalHandler = runtime.ErrorUtils?.getGlobalHandler();
    const handleRuntimeError: RuntimeErrorHandler = (error, isFatal) => {
      void report('runtime_error', error);
      originalHandler?.(error, isFatal);
    };
    if (originalHandler) runtime.ErrorUtils?.setGlobalHandler(handleRuntimeError);
    heartbeat();
    return (): void => {
      clearInterval(interval);
      subscription.remove();
      if (originalHandler && runtime.ErrorUtils?.getGlobalHandler() === handleRuntimeError)
        runtime.ErrorUtils.setGlobalHandler(originalHandler);
    };
  }, []);
  return null;
}

export class MobileTelemetryBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, _info: ErrorInfo): void {
    void report('render_failed', error);
  }

  render(): ReactNode {
    if (this.state.failed)
      return (
        <View accessibilityRole="alert">
          <Text>The application could not load. Please reopen it.</Text>
        </View>
      );
    return this.props.children;
  }
}
