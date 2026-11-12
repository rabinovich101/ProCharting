'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';

import { useDevicePixelRatio } from '@/features/financials/components/charts/use-device-pixel-ratio';

/**
 * Until measured, a label's baseline sits this far above the bottom of its line box: 12 under the
 * top of a 16px line, 13 under a 17px one, as the macOS system font lays out at 11 and 12px.
 */
const UNMEASURED_BASELINE_RISE = 4;

/**
 * How far under the top of a `lineHeight` line box `text`'s alphabetic baseline sits when an HTML
 * line box lays the same text out, as Chromium lays out TradingView's HTML labels: a hidden line
 * box beside the SVG with the label's font, a zero-size inline-block marking its baseline. The
 * offset is in CSS pixels at the window's pixel ratio, Chromium rounding the font's ascent and the
 * half-leading to device pixels: 12 for 11px on a 16px line and 13 for 12px on a 17px line, at a
 * ratio of 1 and of 2, in the system font on macOS (live on TradingView, 2026-11-07).
 */
export const measureLabelBaseline = (text: SVGTextElement, lineHeight: number): number => {
  const host = text.ownerSVGElement?.parentElement ?? text.ownerDocument.body;
  const style = getComputedStyle(text);
  const probe = text.ownerDocument.createElement('div');
  probe.style.cssText =
    'position:absolute;top:0;left:0;margin:0;padding:0;border:0;visibility:hidden;white-space:nowrap';
  probe.style.fontFamily = style.fontFamily;
  probe.style.fontSize = style.fontSize;
  probe.style.fontWeight = style.fontWeight;
  probe.style.lineHeight = `${lineHeight}px`;
  probe.textContent = text.textContent || '0';
  const marker = text.ownerDocument.createElement('span');
  marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
  probe.append(marker);
  host.append(probe);
  try {
    return marker.getBoundingClientRect().top - probe.getBoundingClientRect().top;
  } finally {
    probe.remove();
  }
};

/**
 * The baseline offset of the labels under `groupRef` on `lineHeight` lines
 * (`measureLabelBaseline`, read on its first `<text>`): a label's baseline is its line box's top
 * plus this. Measured before paint, again once the fonts have loaded and when the pixel ratio
 * changes; `labelsKey` re-runs it when the labels change.
 */
export const useLabelBaseline = (
  groupRef: RefObject<SVGGElement | null>,
  lineHeight: number,
  labelsKey: string,
): number => {
  const [baseline, setBaseline] = useState(lineHeight - UNMEASURED_BASELINE_RISE);
  const pixelRatio = useDevicePixelRatio();

  useLayoutEffect(() => {
    let isCancelled = false;
    const handleBaselineMeasure = () => {
      const sample = groupRef.current?.querySelector('text');
      if (isCancelled || !sample) return;
      setBaseline(measureLabelBaseline(sample, lineHeight));
    };
    handleBaselineMeasure();
    void document.fonts?.ready.then(handleBaselineMeasure);
    return () => {
      isCancelled = true;
    };
  }, [groupRef, lineHeight, labelsKey, pixelRatio]);

  return baseline;
};
