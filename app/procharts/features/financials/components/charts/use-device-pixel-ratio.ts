'use client';

import { useSyncExternalStore } from 'react';

/**
 * Calls `onChange` whenever the device pixel ratio changes (a browser zoom, a move to another
 * screen): a media query on the current resolution fires once, so each change listens anew.
 */
const subscribeToPixelRatio = (onChange: () => void) => {
  let query: MediaQueryList | null = null;
  const handleChange = () => {
    listen();
    onChange();
  };
  const listen = () => {
    query?.removeEventListener('change', handleChange);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener('change', handleChange);
  };
  listen();
  return () => query?.removeEventListener('change', handleChange);
};

const readPixelRatio = () => window.devicePixelRatio || 1;
const readServerPixelRatio = () => 1;

/**
 * The window's device pixel ratio, 1 on the server. The bar charts snap their bars to it
 * (`buildBarPath`'s `pixelRatio`), as Chromium snaps TradingView's CSS bar boxes to device pixels.
 */
export const useDevicePixelRatio = (): number =>
  useSyncExternalStore(subscribeToPixelRatio, readPixelRatio, readServerPixelRatio);
