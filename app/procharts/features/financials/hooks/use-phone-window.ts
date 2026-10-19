'use client';

import { useSyncExternalStore } from 'react';

import { resolveStackedColumnGap } from '@/features/financials/lib/stacked-bars';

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
/** TradingView's column gap at phone width (24, 16 at ≤479); `null` above it. */
const readPhoneColumnGap = () =>
  readIsPhoneWindow() ? resolveStackedColumnGap(window.innerWidth) : null;
const readServerIsPhoneWindow = () => false;
const readServerPhoneColumnGap = () => null;

/** Whether the window is phone width. A resize renders only when the answer flips. */
export const usePhoneWindow = (): boolean =>
  useSyncExternalStore(subscribeToWindowResize, readIsPhoneWindow, readServerIsPhoneWindow);

/**
 * The large charts' grouped-bar column gap at phone width, `null` above it (the desktop rule
 * stands). A resize renders only when a step is crossed.
 */
export const usePhoneColumnGap = (): number | null =>
  useSyncExternalStore(subscribeToWindowResize, readPhoneColumnGap, readServerPhoneColumnGap);
