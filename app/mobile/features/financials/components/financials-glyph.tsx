import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { FIN_COLORS } from '../lib/financials-colors';

export type FinancialsGlyphName =
  | 'chev'
  | 'chev-down'
  | 'help'
  | 'external'
  | 'doc'
  | 'sort-down'
  | 'sort-up'
  | 'copy'
  | 'check'
  | 'see-all-chev'
  | 'before-open'
  | 'after-close'
  | 'no-data';

/**
 * The Financials glyphs of design/gallery/components/native-financials.html: the chevron of a
 * link and of a collapsed row, its down form for an expanded row, the card help mark, the
 * external-link mark, the filing document and the sorted column's arrow (Holdings). The fund
 * Profile adds the copy mark, its check once copied (the website's), and the 18-unit chevron after
 * "See all holdings". Earnings adds the report sessions after a Next report date (a sun before the
 * open, a crescent moon after the close), and the settled empty facts (No holdings, No dividends)
 * the web's 120-unit no-data drawing, a struck-out statement and coin (financials-icons.tsx).
 */
export function FinancialsGlyph({
  name,
  size,
  color = FIN_COLORS.ink,
}: {
  name: FinancialsGlyphName;
  size: number;
  color?: string;
}): React.JSX.Element {
  if (name === 'help') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" aria-hidden={true}>
        <Circle cx={12} cy={12} r={9} fill={color} />
        <Path
          d="M9.6 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.4"
          fill="none"
          stroke={FIN_COLORS.bg}
          strokeWidth={1.7}
          strokeLinecap="round"
        />
        <Circle cx={12} cy={16.8} r={1} fill={FIN_COLORS.bg} />
      </Svg>
    );
  }
  if (name === 'external') {
    return (
      <Svg width={size} height={size} viewBox="0 0 18 18" aria-hidden={true}>
        <Path d="M10.5 3.5h4v4M14.5 3.5 8.5 9.5M12.5 10.5v4h-9v-9h4" fill="none" stroke={color} />
      </Svg>
    );
  }
  if (name === 'doc') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" aria-hidden={true}>
        <Path d="M7 3h7l4 4v14H7Z" fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" />
        <Path d="M14 3v4h4M10 12h5M10 15.5h5" fill="none" stroke={color} strokeWidth={1.5} />
      </Svg>
    );
  }
  if (name === 'sort-down' || name === 'sort-up') {
    return (
      <Svg width={size} height={size} viewBox="0 0 18 18" aria-hidden={true}>
        <Path
          d={name === 'sort-down' ? 'M9 4v10M5 10l4 4 4-4' : 'M9 14V4M5 8l4-4 4 4'}
          fill="none"
          stroke={color}
          strokeWidth={1.3}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
    );
  }
  if (name === 'copy') {
    return (
      <Svg width={size} height={size} viewBox="0 0 18 18" aria-hidden={true}>
        <Rect x={2.5} y={5.5} width={10} height={10} rx={1.5} fill="none" stroke={color} />
        <Path
          d="M5.5 5.5V4A1.5 1.5 0 0 1 7 2.5h7A1.5 1.5 0 0 1 15.5 4v7a1.5 1.5 0 0 1-1.5 1.5h-1.5"
          fill="none"
          stroke={color}
        />
      </Svg>
    );
  }
  if (name === 'before-open') {
    return (
      <Svg width={size} height={size} viewBox="0 0 18 18" aria-hidden={true}>
        <Circle cx={9} cy={9} r={3} fill="none" stroke={color} strokeWidth={1.4} />
        <Path
          d="M9 2.5V4M9 14v1.5M2.5 9H4M14 9h1.5M4.4 4.4l1.06 1.06M12.54 12.54l1.06 1.06M4.4 13.6l1.06-1.06M12.54 5.46l1.06-1.06"
          fill="none"
          stroke={color}
          strokeWidth={1.4}
          strokeLinecap="round"
        />
      </Svg>
    );
  }
  if (name === 'after-close') {
    return (
      <Svg width={size} height={size} viewBox="0 0 18 18" aria-hidden={true}>
        <Path
          d="M14.5 11.4A6 6 0 0 1 6.6 3.5a6 6 0 1 0 7.9 7.9Z"
          fill="none"
          stroke={color}
          strokeWidth={1.4}
          strokeLinejoin="round"
        />
      </Svg>
    );
  }
  if (name === 'no-data') {
    return (
      <Svg width={size} height={size} viewBox="0 0 120 120" aria-hidden={true}>
        <Circle cx={70} cy={66} r={22} fill="none" stroke={color} strokeWidth={2} />
        <Path
          d="M70 54v24M76 59c-1-2-3.2-3-6-3-3.6 0-6 1.8-6 4.5 0 6 12 3 12 9 0 2.8-2.6 4.5-6 4.5-3 0-5.4-1.2-6.4-3.4"
          fill="none"
          stroke={color}
          strokeLinecap="round"
          strokeWidth={2}
        />
        <Path
          d="M30 38h40v8M30 38v44h18M38 48h18M38 58h12M38 68h10"
          fill="none"
          stroke={color}
          strokeWidth={2}
        />
        <Path d="M24 96 96 24" stroke={color} strokeLinecap="round" strokeWidth={2} />
      </Svg>
    );
  }
  if (name === 'check' || name === 'see-all-chev') {
    return (
      <Svg width={size} height={size} viewBox="0 0 18 18" aria-hidden={true}>
        <Path
          d={name === 'check' ? 'm4.5 9.5 3 3 6-7' : 'M7.5 4.5 12 9l-4.5 4.5'}
          fill="none"
          stroke={color}
          strokeWidth={1.4}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" aria-hidden={true}>
      <Path
        d={name === 'chev' ? 'm10 7 5 5-5 5' : 'm7 10 5 5 5-5'}
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
