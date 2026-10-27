'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';

import { wrapAxisLabel, wrapMeasuredPeriodLabel } from '@/features/financials/lib/chart-frame';

/**
 * Runs `run` with a measure of a text's width as `sample` renders it: the text is set on a hidden
 * shallow copy of the `<text>` beside it, so it takes the sample's rules (its font, the view's
 * tabular figures, the axis tracking). A canvas cannot: it has no tabular figures, and the system
 * font's default figures are proportional. Each text is measured once per run: a measure lays the
 * probe out, and a wrap asks for the same candidate line more than once.
 */
const withLabelMeasure = <T>(
  sample: SVGTextElement,
  run: (measure: (text: string) => number) => T,
): T => {
  const probe = sample.cloneNode(false) as SVGTextElement;
  probe.setAttribute('visibility', 'hidden');
  sample.after(probe);
  const widths = new Map<string, number>();
  try {
    return run((text) => {
      const known = widths.get(text);
      if (known !== undefined) return known;
      probe.textContent = text;
      const width = probe.getComputedTextLength();
      widths.set(text, width);
      return width;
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

/** Wraps one label at `width`, measuring each candidate line as the sample renders it. */
type LabelWrap = (label: string, width: number, measure: (text: string) => number) => string[];

/**
 * Each label's lines from `wrapLabel` at `width`, measured on `sampleRef`; one line until the
 * labels are first measured. A new width keeps the last lines until the layout effect measures
 * again before paint, and lines that come out the same cost no render.
 */
const useMeasuredLabelLines = (
  labels: readonly string[],
  width: number,
  sampleRef: RefObject<SVGTextElement | null>,
  isSampleMounted: boolean,
  wrapLabel: LabelWrap,
): string[][] => {
  const labelsKey = labels.join('|');
  const [wrapped, setWrapped] = useState<{ key: string; lines: string[][] } | null>(null);

  useLayoutEffect(() => {
    let isCancelled = false;
    const handleLabelWrap = () => {
      const sample = sampleRef.current;
      if (isCancelled || !sample || width <= 0) return;
      const lines = withLabelMeasure(sample, (measure) =>
        labelsKey.split('|').map((label) => wrapLabel(label, width, measure)),
      );
      setWrapped((previous) =>
        previous?.key === labelsKey && JSON.stringify(previous.lines) === JSON.stringify(lines)
          ? previous
          : { key: labelsKey, lines },
      );
    };
    handleLabelWrap();
    void document.fonts?.ready.then(handleLabelWrap);
    return () => {
      isCancelled = true;
    };
  }, [labelsKey, width, isSampleMounted, sampleRef, wrapLabel]);

  return wrapped?.key === labelsKey ? wrapped.lines : labels.map((label) => [label]);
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
): string[][] => useMeasuredLabelLines(labels, maxWidth, sampleRef, isSampleMounted, wrapAxisLabel);

/**
 * A large chart's period labels on a `pitch` column: "Q4 '24" becomes "Q4" / "'24" once it no
 * longer fits with TradingView's 5px a side (`wrapMeasuredPeriodLabel`), measured as `sampleRef`'s
 * label renders it. One line per label until measured.
 */
export const useWrappedPeriodLabels = (
  labels: readonly string[],
  pitch: number,
  sampleRef: RefObject<SVGTextElement | null>,
  isSampleMounted: boolean,
): string[][] =>
  useMeasuredLabelLines(labels, pitch, sampleRef, isSampleMounted, wrapMeasuredPeriodLabel);
