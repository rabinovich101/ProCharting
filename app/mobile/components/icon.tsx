import Svg, { Path } from 'react-native-svg';
import { colors, layout } from '../theme/tokens';
import type { IconName, IconProps } from './ui-types';

type Glyph = {
  d: string;
  fill?: boolean;
  strokeWidth?: number;
  /** A second, translucent shape under the stroke; the area chart's fill. */
  shade?: string;
};

const glyphs: Record<IconName, Glyph> = {
  // The TradingVoo tile with its V knocked out: the tile runs counter-clockwise, the V clockwise.
  brand: {
    d: 'M6.94 3A3.94 3.94 0 0 0 3 6.94V17.06A3.94 3.94 0 0 0 6.94 21H17.06A3.94 3.94 0 0 0 21 17.06V6.94A3.94 3.94 0 0 0 17.06 3ZM6.38 9.47H9.75L11.86 14.25L14.53 6.38H17.91L13.55 17.63H10.31Z',
    fill: true,
    strokeWidth: 0,
  },
  watchlist: { d: 'M5 3H19V22L12 18L5 22ZM8 7H16M8 11H16M8 15H16', fill: true },
  chart: { d: 'M4 4V20H20M7 14L11 8L15 12L20 3' },
  explore: { d: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12ZM15.5 8.5L13.5 13.5L8.5 15.5L10.5 10.5Z' },
  community: {
    d: 'M15 7A3 3 0 1 1 9 7A3 3 0 1 1 15 7ZM3 21V19A5 5 0 0 1 8 14H13A5 5 0 0 1 18 19V21ZM18 4A3 3 0 0 1 18 10M19 14A4 4 0 0 1 23 18V21H21',
  },
  menu: { d: 'M4 6H20M4 12H20M4 18H20' },
  back: { d: 'M15 5L8 12L15 19' },
  search: { d: 'M18 10.5A7.5 7.5 0 1 1 3 10.5A7.5 7.5 0 1 1 18 10.5ZM16 16L22 22' },
  more: { d: 'M4 12H4.01M12 12H12.01M20 12H20.01', strokeWidth: 3 },
  close: { d: 'M6 6L18 18M18 6L6 18' },
  check: { d: 'M5 12L10 17L20 6' },
  expand: { d: 'M4 9V4H9M20 9V4H15M4 15V20H9M20 15V20H15' },
  collapse: { d: 'M9 4V9H4M15 4V9H20M9 20V15H4M15 20V15H20' },
  candles: { d: 'M7 3V6M7 18V21M17 3V9M17 15V21M5 6H9V18H5ZM15 9H19V15H15Z' },
  line: { d: 'M3 17L8 11L12 15L17 7L21 12' },
  area: { d: 'M3 17L8 11L12 15L17 7L21 12', shade: 'M3 17L8 11L12 15L17 7L21 12V22H3Z' },
  info: { d: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12ZM12 11V17M12 7.5V8', strokeWidth: 1.7 },
  swap: { d: 'M7 16V4M7 4L3 8M7 4L11 8M17 8V20M17 20L21 16M17 20L13 16' },
  clock: { d: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12ZM12 7V12L15 14' },
};

export function Icon({
  name,
  size = layout.icon,
  color = colors.icon,
}: IconProps): React.JSX.Element {
  const glyph = glyphs[name];
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" aria-hidden={true}>
      {glyph.shade ? <Path d={glyph.shade} fill={color} fillOpacity={0.22} /> : null}
      <Path
        d={glyph.d}
        fill={glyph.fill ? color : 'none'}
        stroke={color}
        strokeWidth={glyph.strokeWidth ?? 1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {name === 'watchlist' ? (
        <Path d="M8 7H16M8 11H16M8 15H16" stroke={colors.background} strokeWidth={1.4} />
      ) : null}
    </Svg>
  );
}
