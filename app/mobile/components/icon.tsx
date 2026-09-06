import Svg, { Path } from 'react-native-svg';
import { colors, layout } from '../theme/tokens';
import type { IconName, IconProps } from './ui-types';

const paths: Record<IconName, string> = {
  brand: 'M3 20V12H7V20ZM10 20V7H14V20ZM17 20V3H21V20Z',
  watchlist: 'M5 3H19V22L12 18L5 22ZM8 7H16M8 11H16M8 15H16',
  chart: 'M4 8L8 3H18L22 8L18 20H8L2 15ZM8 9V15M6 11H10M15 6V13M13 8H17M16 15L20 11',
  explore: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12ZM15.5 8.5L13.5 13.5L8.5 15.5L10.5 10.5Z',
  community:
    'M15 7A3 3 0 1 1 9 7A3 3 0 1 1 15 7ZM3 21V19A5 5 0 0 1 8 14H13A5 5 0 0 1 18 19V21ZM18 4A3 3 0 0 1 18 10M19 14A4 4 0 0 1 23 18V21H21',
  menu: 'M4 6H20M4 12H20M4 18H20',
  search: 'M18 10.5A7.5 7.5 0 1 1 3 10.5A7.5 7.5 0 1 1 18 10.5ZM16 16L22 22',
  more: 'M4 12H4.01M12 12H12.01M20 12H20.01',
  close: 'M6 6L18 18M18 6L6 18',
  check: 'M5 12L10 17L20 6',
};

export function Icon({
  name,
  size = layout.icon,
  color = colors.icon,
}: IconProps): React.JSX.Element {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" aria-hidden={true}>
      <Path
        d={paths[name]}
        fill={name === 'brand' || name === 'watchlist' ? color : 'none'}
        stroke={color}
        strokeWidth={name === 'more' ? 3 : 1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {name === 'watchlist' ? (
        <Path d="M8 7H16M8 11H16M8 15H16" stroke={colors.background} strokeWidth={1.4} />
      ) : null}
    </Svg>
  );
}
