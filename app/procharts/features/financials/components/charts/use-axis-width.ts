'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';

import { wrapAxisLabel } from '@/features/financials/lib/chart-frame';

let measureContext: CanvasRenderingContext2D | null | undefined;

/**
 * Widths of `labels` in the font `sample` computes to, by canvas. Canvas text ignores CSS
 * letter-spacing, so the tracking is added per character. It also sets proportional figures and
 * the sample's weight for every label: right for a category label ("Non-Op income/expenses"),
 * short for a tabular figure with a narrow digit ("−160.00 M").
 */
export const measureLabelWidths = (labels: readonly string[], sample: Element): number[] => {
  if (measureContext === undefined) {
    measureContext = document.createElement('canvas').getContext('2d');
  }
  const context = measureContext;
  if (!context) return labels.map(() => 0);
  const style = getComputedStyle(sample);
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const tracking = Number.parseFloat(style.letterSpacing) || 0;
  return labels.map((label) => context.measureText(label).width + tracking * [...label].length);
};

/**
 * Statements' y label column (Phase 2): the widest label by canvas measure in the first label's
 * font, rounded up to a tenth of a px, measured again once the web font has loaded.
 * `isSampleMounted` re-runs the measure when the sample label appears.
 */
export const useCanvasAxisWidth = (
  labels: readonly string[],
  sampleRef: RefObject<SVGTextElement | null>,
  isSampleMounted: boolean,
): number => {
  const [width, setWidth] = useState(0);
  const labelsKey = labels.join('|');

  useLayoutEffect(() => {
    let isCancelled = false;
    const handleAxisMeasure = () => {
      const sample = sampleRef.current;
      if (isCancelled || !sample) return;
      const widest = Math.max(0, ...measureLabelWidths(labelsKey.split('|'), sample));
      setWidth(Math.ceil(widest * 10) / 10);
    };
    handleAxisMeasure();
    void document.fonts?.ready.then(handleAxisMeasure);
    return () => {
      isCancelled = true;
    };
  }, [labelsKey, isSampleMounted, sampleRef]);

  return width;
};

/**
 * A y label column as rendered: the widest `<text>` under `axisRef`, tabular figures, the bold zero
 * and the card's 0.25px tracking included ("−200.00 M" 56.3 on a card, 59 at 12px), rounded up to
 * a tenth of a px. The labels sit at the SVG edge whatever the plot width, so measuring them never
 * moves them. Measured again once the web font has loaded; `labelsKey` and `isMounted` re-run it.
 */
export const useAxisWidth = (
  axisRef: RefObject<SVGGElement | null>,
  labelsKey: string,
  isMounted: boolean,
): number => {
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    let isCancelled = false;
    const handleAxisMeasure = () => {
      const axis = axisRef.current;
      if (isCancelled || !axis) return;
      let widest = 0;
      for (const label of axis.querySelectorAll('text')) {
        widest = Math.max(widest, label.getComputedTextLength());
      }
      setWidth(Math.ceil(widest * 10) / 10);
    };
    handleAxisMeasure();
    void document.fonts?.ready.then(handleAxisMeasure);
    return () => {
      isCancelled = true;
    };
  }, [labelsKey, isMounted, axisRef]);

  return width;
};

/**
 * Category labels wrapped at `maxWidth` in 16px lines (Revenue to profit conversion's
 * "Non-Op / income/ / expenses"), measured in the font `sampleRef`'s label computes to. One line
 * per label until measured.
 */
export const useWrappedAxisLabels = (
  labels: readonly string[],
  maxWidth: number,
  sampleRef: RefObject<SVGTextElement | null>,
  isSampleMounted: boolean,
): string[][] => {
  const labelsKey = labels.join('|');
  const [wrapped, setWrapped] = useState<{ key: string; lines: string[][] } | null>(null);

  useLayoutEffect(() => {
    let isCancelled = false;
    const handleLabelWrap = () => {
      const sample = sampleRef.current;
      if (isCancelled || !sample || maxWidth <= 0) return;
      const measure = (text: string) => measureLabelWidths([text], sample)[0];
      const lines = labelsKey.split('|').map((label) => wrapAxisLabel(label, maxWidth, measure));
      setWrapped({ key: `${labelsKey}@${maxWidth}`, lines });
    };
    handleLabelWrap();
    void document.fonts?.ready.then(handleLabelWrap);
    return () => {
      isCancelled = true;
    };
  }, [labelsKey, maxWidth, isSampleMounted, sampleRef]);

  return wrapped?.key === `${labelsKey}@${maxWidth}`
    ? wrapped.lines
    : labels.map((label) => [label]);
};
