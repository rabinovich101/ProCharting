'use client';

import { useSyncExternalStore } from 'react';

import { PHONE_WINDOW_MAX_WIDTH } from '@/features/financials/lib/stacked-bars';

export { PHONE_WINDOW_MAX_WIDTH };

const subscribeToWindowResize = (onWindowResize: () => void) => {
  window.addEventListener('resize', onWindowResize);
  return () => window.removeEventListener('resize', onWindowResize);
};

const readIsPhoneWindow = () => window.innerWidth <= PHONE_WINDOW_MAX_WIDTH;
const readServerIsPhoneWindow = () => false;

/** Whether the window is phone width. A resize renders only when the answer flips. */
export const usePhoneWindow = (): boolean =>
  useSyncExternalStore(subscribeToWindowResize, readIsPhoneWindow, readServerIsPhoneWindow);
