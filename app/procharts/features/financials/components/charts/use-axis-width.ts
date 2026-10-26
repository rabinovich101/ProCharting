'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';

import { wrapAxisLabel } from '@/features/financials/lib/chart-frame';

/**
 * Runs `run` with a measure of a text's width as `sample` renders it: the text is set on a hidden
 * shallow copy of the `<text>` beside it, so it takes the sample's rules (its font, the view's
 * tabular figures, the axis tracking). A canvas cannot: it has no tabular figures, and the system
 * font's default figures are proportional.
 */
const withLabelMeasure = <T>(
  sample: SVGTextElement,
  run: (measure: (text: string) => number) => T,
): T => {
  const probe = sample.cloneNode(false) as SVGTextElement;
  probe.setAttribute('visibility', 'hidden');
  sample.after(probe);
  try {
    return run((text) => {
      probe.textContent = text;
      return probe.getComputedTextLength();
    });
  } finally {
    probe.remove();
  }
};

/**
 * A y label column as rendered: the widest `<text>` under `axisRef`, tabular figures, the bold zero
 * and the axis tracking included, rounded up to a tenth of a px. The labels sit at the SVG edge
 * whatever the plot width, so measuring them never moves them. Measured again once the fonts have
 * loaded; `labelsKey` and `isMounted` re-run it.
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
 * "Non-Op / income/ / expenses"), each measured as `sampleRef`'s label renders it. One line per
 * label until measured.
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
      const lines = withLabelMeasure(sample, (measure) =>
        labelsKey.split('|').map((label) => wrapAxisLabel(label, maxWidth, measure)),
      );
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
