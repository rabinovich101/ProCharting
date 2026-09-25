'use client';

import { useSyncExternalStore } from 'react';

import type { ThemeName } from '../types/rendering';
import { CHART_PRESENTATION_STORAGE_KEY } from './chart-presentation-storage-key';

/** The chart's factory theme, shown until the stored layout says otherwise. */
export const DEFAULT_CHART_THEME: ThemeName = 'light';

/** Reads only `theme`; unavailable or malformed storage leaves the default. */
const readChartTheme = (): ThemeName => {
  try {
    const raw = window.localStorage.getItem(CHART_PRESENTATION_STORAGE_KEY);
    const theme: unknown = raw ? JSON.parse(raw)?.theme : null;
    return theme === 'dark' || theme === 'light' ? theme : DEFAULT_CHART_THEME;
  } catch {
    return DEFAULT_CHART_THEME;
  }
};

const readDefaultChartTheme = (): ThemeName => DEFAULT_CHART_THEME;

/** A `storage` event fires in every other tab, so a theme saved on the chart repaints this one. */
const subscribeToChartTheme = (onChange: () => void) => {
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
};

/**
 * The theme the chart at `/` opens in, for pages that must match it.
 *
 * Reads the theme from the presentation cache the chart itself restores its first paint
 * from, so both pages agree on every reload. The server has no storage, so it renders the
 * default.
 */
export const useChartTheme = (): ThemeName =>
  useSyncExternalStore(subscribeToChartTheme, readChartTheme, readDefaultChartTheme);
