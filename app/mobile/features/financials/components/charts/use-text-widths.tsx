import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';

import type { ChartFont } from './chart-style';
import { toChartTextStyle } from './chart-text';

/**
 * Text widths by font and string, kept for the app's life: a chart that mounts again with labels
 * it has drawn before lays out on its first render.
 */
const widthCache = new Map<string, number>();

const toCacheKey = (font: ChartFont, text: string): string =>
  `${font.fontSize}|${font.fontWeight}|${font.isTabular ? 'tabular' : 'proportional'}|${text}`;

/** The guard around a glyph run, so the run's trailing spaces count (a space's own width). */
const GLYPH_GUARD = '|';
/** A glyph is measured eight times over, so the pixel grid's rounding is an eighth. */
const GLYPH_REPEAT = 8;

const toGlyphSample = (glyph: string): string =>
  `${GLYPH_GUARD}${glyph.repeat(GLYPH_REPEAT)}${GLYPH_GUARD}`;

const GLYPH_BASE = `${GLYPH_GUARD}${GLYPH_GUARD}`;

/**
 * The hidden pass that measures `texts` (D5 of the wave 6 plan): one `Text` per string not yet
 * measured, laid out at its natural width in a 4096-wide box that a 0 × 0 clipped holder keeps
 * off the page. Each width goes into the cache; once all are in, the owner renders again. Nothing
 * renders when every string is cached, so a measured chart holds no hidden copy of its labels.
 */
function useMeasuredWidths(
  texts: readonly string[],
  font: ChartFont,
): { isMeasured: boolean; measurer: ReactNode } {
  // Bumped once the pass has measured every string, so `missing` is read again from the cache.
  const [version, setVersion] = useState(0);
  const textKey = texts.join('\u0000');
  const missing = useMemo(
    () => [...new Set(texts)].filter((text) => !widthCache.has(toCacheKey(font, text))),
    // `textKey` stands for `texts`.
    [textKey, font, version],
  );

  const handleLayout = useCallback(
    (text: string, event: LayoutChangeEvent): void => {
      widthCache.set(toCacheKey(font, text), event.nativeEvent.layout.width);
      if (missing.every((entry) => widthCache.has(toCacheKey(font, entry)))) {
        setVersion((current) => current + 1);
      }
    },
    [font, missing],
  );

  if (missing.length === 0) return { isMeasured: true, measurer: null };
  const fontStyle = toChartTextStyle(font);
  return {
    isMeasured: false,
    measurer: (
      <View
        style={styles.holder}
        pointerEvents="none"
        aria-hidden={true}
        accessibilityElementsHidden={true}
        importantForAccessibility="no-hide-descendants"
      >
        <View style={styles.sheet}>
          {missing.map((text) => (
            // No numberOfLines: react-native-web makes it `white-space: nowrap`, which collapses
            // a glyph sample's run of spaces; the 4096-wide sheet keeps every sample on one line.
            <Text
              allowFontScaling={false}
              key={text}
              style={fontStyle}
              onLayout={(event) => handleLayout(text, event)}
            >
              {text}
            </Text>
          ))}
        </View>
      </View>
    ),
  };
}

/**
 * The rendered width of each string in `font` (axis tick labels, a badge, a chip): `null` until
 * the hidden pass has measured them all. Render `measurer` anywhere inside the chart.
 */
export function useTextWidths(
  texts: readonly string[],
  font: ChartFont,
): { widths: ReadonlyMap<string, number> | null; measurer: ReactNode } {
  const { isMeasured, measurer } = useMeasuredWidths(texts, font);
  const widths = useMemo(() => {
    if (!isMeasured) return null;
    const entries = texts.map((text): [string, number] => [
      text,
      widthCache.get(toCacheKey(font, text)) ?? 0,
    ]);
    return new Map(entries);
    // The joined key stands for `texts`, as in the pass.
  }, [isMeasured, texts.join('\u0000'), font]);
  return { widths, measurer };
}

/**
 * A synchronous width for `wrapAxisLabel`: each distinct glyph of `labels` measured once (eight in
 * a row between two guards, less the guards, over eight), a string's width their sum. Kerning is
 * left out, as a glyph table does. `null` until the hidden pass has run.
 */
export function useGlyphMeasure(
  labels: readonly string[],
  font: ChartFont,
): { measure: ((text: string) => number) | null; measurer: ReactNode } {
  const glyphs = useMemo(
    () => [...new Set(labels.join(''))].sort(),
    [labels.join('\u0000')],
  );
  const samples = useMemo(() => [GLYPH_BASE, ...glyphs.map(toGlyphSample)], [glyphs]);
  const { isMeasured, measurer } = useMeasuredWidths(samples, font);
  const measure = useMemo(() => {
    if (!isMeasured) return null;
    const base = widthCache.get(toCacheKey(font, GLYPH_BASE)) ?? 0;
    const advances = new Map(
      glyphs.map((glyph): [string, number] => [
        glyph,
        ((widthCache.get(toCacheKey(font, toGlyphSample(glyph))) ?? base) - base) / GLYPH_REPEAT,
      ]),
    );
    return (text: string): number =>
      [...text].reduce((width, glyph) => width + (advances.get(glyph) ?? 0), 0);
  }, [isMeasured, glyphs, font]);
  return { measure, measurer };
}

const styles = StyleSheet.create({
  holder: { position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'hidden', opacity: 0 },
  sheet: { position: 'absolute', left: 0, top: 0, width: 4096, alignItems: 'flex-start' },
});
