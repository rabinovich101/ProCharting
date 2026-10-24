'use client';

import { useSyncExternalStore } from 'react';

/**
 * The phone breakpoint (design/DESIGN.md § Breakpoints, Mobile ≤ 767px). globals.css applies the
 * Financials phone rules under `@media (max-width: 767px)`, which reads the same window width.
 */
export const PHONE_WINDOW_MAX_WIDTH = 767;

const subscribeToWindowResize = (onWindowResize: () => void) => {
  window.addEventListener('resize', onWindowResize);
  return () => window.removeEventListener('resize', onWindowResize);
};

const readIsPhoneWindow = () => window.innerWidth <= PHONE_WINDOW_MAX_WIDTH;
const readServerIsPhoneWindow = () => false;

/** Whether the window is phone width. A resize renders only when the answer flips. */
export const usePhoneWindow = (): boolean =>
  useSyncExternalStore(subscribeToWindowResize, readIsPhoneWindow, readServerIsPhoneWindow);
