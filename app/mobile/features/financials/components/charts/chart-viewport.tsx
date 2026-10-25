import { createContext, useContext } from 'react';

/**
 * Reads the page scroller's top edge in window coordinates, for a tooltip that must stay inside
 * the scroller (the web's `.fin-scroll` clamp). `null` outside a page: the tooltip is not clamped.
 */
export type MeasureViewportTop = (onTop: (top: number) => void) => void;

const ChartViewportContext = createContext<MeasureViewportTop | null>(null);

/** Provided by the screen that scrolls the charts (the symbol page's Financials tabs). */
export const ChartViewportProvider = ChartViewportContext.Provider;

export const useMeasureViewportTop = (): MeasureViewportTop | null =>
  useContext(ChartViewportContext);
