'use client';

import { useMemo, useSyncExternalStore } from 'react';

import type { BarSlotOptions } from '@/features/financials/lib/scale';
import {
  NARROW_PHONE_WINDOW_MAX_WIDTH,
  resolvePhoneBarSlotOptions,
} from '@/features/financials/lib/stacked-bars';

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
/** The phone step the window is on, as the widest window of that step; `null` above 767. */
const readPhoneWindowStep = () => {
  if (!readIsPhoneWindow()) return null;
  return window.innerWidth <= NARROW_PHONE_WINDOW_MAX_WIDTH
    ? NARROW_PHONE_WINDOW_MAX_WIDTH
    : PHONE_WINDOW_MAX_WIDTH;
};
const readServerIsPhoneWindow = () => false;
const readServerPhoneWindowStep = () => null;

/** Whether the window is phone width. A resize renders only when the answer flips. */
export const usePhoneWindow = (): boolean =>
  useSyncExternalStore(subscribeToWindowResize, readIsPhoneWindow, readServerIsPhoneWindow);

/** Whether the window is at most `maxWidth` wide. A resize renders only when the answer flips. */
export const useWindowAtMost = (maxWidth: number): boolean =>
  useSyncExternalStore(
    subscribeToWindowResize,
    () => window.innerWidth <= maxWidth,
    readServerIsPhoneWindow,
  );

/**
 * Grouped bars' slot options at phone width (TradingView's phone column gap and spacer floor),
 * `undefined` above it (the desktop rule stands). A resize renders only when a step is crossed.
 */
export const usePhoneBarSlotOptions = (): BarSlotOptions | undefined => {
  const step = useSyncExternalStore(
    subscribeToWindowResize,
    readPhoneWindowStep,
    readServerPhoneWindowStep,
  );
  return useMemo(() => (step === null ? undefined : resolvePhoneBarSlotOptions(step)), [step]);
};
