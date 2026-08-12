import 'client-only';

import type { Session } from '@supabase/supabase-js';

const USER_TRACKING_DEVICE_STORAGE_KEY = 'procharting.userTrackingDevice';

export type UserTrackingEventType =
  | 'session_seen'
  | 'sign_in'
  | 'sign_up'
  | 'token_refreshed'
  | 'sign_out';

const getOrCreateUserTrackingDeviceId = (): string => {
  const existingDeviceId = window.localStorage.getItem(USER_TRACKING_DEVICE_STORAGE_KEY);
  if (existingDeviceId) {
    return existingDeviceId;
  }

  const nextDeviceId =
    typeof window.crypto?.randomUUID === 'function'
      ? window.crypto.randomUUID()
      : `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  window.localStorage.setItem(USER_TRACKING_DEVICE_STORAGE_KEY, nextDeviceId);
  return nextDeviceId;
};

const getUserTrackingBrowserContext = () => ({
  devicePixelRatio: window.devicePixelRatio,
  language: navigator.language,
  languages: Array.from(navigator.languages ?? []).slice(0, 5),
  platform: navigator.platform,
  screen: {
    colorDepth: window.screen.colorDepth,
    height: window.screen.height,
    width: window.screen.width,
  },
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

export const sendUserTrackingEvent = async (
  session: Session | null,
  eventType: UserTrackingEventType,
): Promise<void> => {
  if (!session?.access_token || typeof window === 'undefined') {
    return;
  }

  try {
    await fetch('/api/user-tracking', {
      body: JSON.stringify({
        browserContext: getUserTrackingBrowserContext(),
        deviceId: getOrCreateUserTrackingDeviceId(),
        eventType,
      }),
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });
  } catch {
    // Tracking should never block account actions or chart rendering.
  }
};
