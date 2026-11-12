/**
 * The financials data palette on native: the light `--fin-*` and `--viz-*` values that
 * TradingView's phone financials draw (design/tokens.css; DESIGN.md "Native app financials and
 * fund Profile", Palette). Native chrome keeps `theme/tokens.ts`. The shared view models name a
 * colour by its CSS custom property (`--viz-series-3`); `resolveFinancialsColor` turns that name
 * into its value. `tests/financials-colors.test.mts` pins every value to design/tokens.css.
 */
export const FIN_COLORS = {
  bg: '#ffffff',
  ink: '#000000',
  inkSoft: '#464646',
  inkMuted: '#707070',
  inkFaint: '#b8b8b8',
  rule: '#f2f2f2',
  ruleStrong: '#ebebeb',
  fill: '#f2f2f2',
  fillHover: '#ebebeb',
  pillActiveBg: '#1a1a1a',
  pillActiveInk: '#ffffff',
  segmentThumb: '#ffffff',
  rowHover: '#f2f2f2',
  seam: '#ebebeb',
  rowHighlight: '#e3effd',
  cardQuiet: '#f9f9f9',
  hoverBand: '#f8f8f8',
  tooltipBg: '#2b2b2b',
  tooltipInk: '#ffffff',
  tooltipListInk: '#dbdbdb',
  seriesTipDate: '#b8b8b8',
  crosshair: '#dbdbdb',
  seriesAxisInk: '#000000',
  up: '#089981',
  down: '#f23645',
  link: '#2962ff',
  scrollThumb: '#dbdbdb',
} as const;

/** `--fin-segment-shadow` (`0 0 6px #ebebeb`) as React Native shadow props. */
export const FIN_SEGMENT_SHADOW = { color: '#ebebeb', radius: 6 } as const;

/** The data marks, by custom-property name, as the view models emit them. */
export const VIZ_COLORS: Readonly<Record<string, string>> = {
  '--viz-series-1': '#448aff',
  '--viz-series-2': '#4dd0e1',
  '--viz-series-3': '#f57f17',
  '--viz-series-4': '#b388ff',
  '--viz-series-5': '#fbc02d',
  '--viz-series-6': '#5b9cf6',
  '--viz-series-7': '#ea80fc',
  '--viz-series-8': '#3179f5',
  '--viz-series-9': '#42bda8',
  '--viz-series-10': '#f06292',
  '--viz-series-11': '#82b1ff',
  '--viz-series-12': '#ffab40',
  '--viz-series-13': '#66bb6a',
  '--viz-series-14': '#f7525f',
  '--viz-series-15': '#4dd0e1',
  '--viz-series-16': '#fdd835',
  '--viz-series-17': '#ff4081',
  '--viz-series-18': '#90bff9',
  '--viz-series-19': '#f57f17',
  '--viz-start': '#24b29b',
  '--viz-add': '#ffa726',
  '--viz-subtract': '#ff4081',
  '--viz-total': '#3179f5',
  '--viz-beat': '#24b29b',
  '--viz-miss': '#f7525f',
  '--viz-reported-eps': '#3179f5',
  '--viz-reported-revenue': '#ff9800',
  '--viz-free-cash-flow': '#00bcd4',
  '--viz-liabilities': '#26c6da',
  '--viz-minority-interest': '#26c6da',
  '--viz-preferred-stock': '#b388ff',
  '--viz-summary-income': '#4dd0e1',
  '--viz-summary-income-negative': '#f23645',
  '--viz-summary-revenue-negative': '#ffb74d',
  '--viz-summary-market-cap': '#9c9c9c',
  '--viz-estimate': '#ebebeb',
  '--viz-estimate-mark': '#a8a8a8',
  '--viz-dividend-retained': '#ebebeb',
  '--viz-dividend-retained-mark': '#a8a8a8',
};

const toFinName = (key: string): string =>
  `--fin-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

const FIN_BY_NAME: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(FIN_COLORS).map(([key, value]) => [toFinName(key), value]),
);

/**
 * The value of a `--viz-*` or `--fin-*` name (with or without its `var()`), or `fallback` for a
 * name the palette does not hold.
 */
export const resolveFinancialsColor = (name: string, fallback: string = FIN_COLORS.inkMuted): string => {
  const bare = name.replace(/^var\((.*)\)$/, '$1').trim();
  return VIZ_COLORS[bare] ?? FIN_BY_NAME[bare] ?? fallback;
};

const readChannels = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};

/**
 * `color-mix(in srgb, color share%, base)`: the web's tints (the forecast hatch at 30% on the
 * page, the sunburst's inner ring at 32%).
 */
export const mixColors = (color: string, base: string, share: number): string => {
  const top = readChannels(color);
  const bottom = readChannels(base);
  const channels = top.map((channel, index) =>
    Math.round(channel * share + (bottom[index] ?? 0) * (1 - share)),
  );
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
};

export { toFinName };
