export type LayoutIconElement =
  | { tag: 'path'; d: string; fillRule?: 'evenodd'; opacity?: string }
  | { tag: 'rect'; x: string; y: string; width: string; height: string; rx: string };

export interface LayoutIconSpec {
  viewBox: string;
  elements: LayoutIconElement[];
  flip?: 'x' | 'y';
}

export const layoutIconPath = (d: string, fillRule?: 'evenodd', opacity?: string): LayoutIconElement => ({
  tag: 'path',
  d,
  fillRule,
  opacity,
});

// TradingView abstracts any "many equal columns/rows" icon into one shared glyph
// (a rounded frame with fading divider strokes) instead of drawing every division.
export const LAYOUT_MANY_COLUMNS_ICON: LayoutIconElement[] = [
  { tag: 'rect', x: '1.5', y: '1.5', width: '18', height: '16', rx: '2' },
  layoutIconPath('M4 17V2h1v15H4Z'),
  layoutIconPath('M7 17V2h1v15H7Z', undefined, '.85'),
  layoutIconPath('M10 17V2h1v15h-1Z', undefined, '.65'),
  layoutIconPath('M13 17V2h1v15h-1Z', undefined, '.25'),
  layoutIconPath('M16 17V2h1v15h-1Z', undefined, '.05'),
];

export const LAYOUT_MANY_ROWS_ICON: LayoutIconElement[] = [
  { tag: 'rect', x: '1.5', y: '1.5', width: '18', height: '16', rx: '2' },
  layoutIconPath('M1.5 4h18v1h-18V4Z'),
  layoutIconPath('M2 7h18v1H2V7Z', undefined, '.65'),
  layoutIconPath('M1.5 10h18v1h-18v-1Z', undefined, '.25'),
  layoutIconPath('M1.5 13h18v1h-18v-1Z', undefined, '.05'),
];

// Literal TradingView "Layout setup" glyph paths, captured from tradingview.com/chart so the
// picker icons render pixel-identical to TV. TV itself reuses a base path with a CSS mirror
// transform for a few symmetric pairs (e.g. "large top" / "large bottom"); we do the same via `flip`.
export const LAYOUT_ICONS: Record<string, LayoutIconSpec> = {
  '1-single': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M2.5 1C1.67 1 1 1.67 1 2.5v12c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5h-14ZM0 2.5A2.5 2.5 0 0 1 2.5 0h14A2.5 2.5 0 0 1 19 2.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 0 14.5v-12Z'
      ),
    ],
  },
  '2-vertical': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H10v15ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '2-horizontal': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V9H1Zm1.5-9A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-columns': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H6v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM7 16h5V1H7v15Zm6-15v15h3.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H13ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-rows': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V5H1V2.5ZM1 6v5h17V6H1Zm17 6H1v2.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V12ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-left': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5V9h-8v7Zm8-8V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-right': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H9V9H1Zm9 7h6.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H10v15ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-bottom': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V9H1Zm17-1V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '3-top': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H9V9H1Zm9 7h6.5c.83 0 1.5-.67 1.5-1.5V9h-8v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-grid': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H9V9H1Zm9 7h6.5c.83 0 1.5-.67 1.5-1.5V9h-8v7Zm8-8V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-rows': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V4H1V2.5ZM1 5v3h17V5H1Zm17 4H1v3h17V9Zm0 4H1v1.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V13ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-columns': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H4v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM5 16h4V1H5v15Zm5-15v15h4V1h-4Zm5 0v15h1.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H15ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-left': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5V12h-8v4Zm8-5V6h-8v5h8Zm0-6V2.5c0-.83-.67-1.5-1.5-1.5H10v4h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-right': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H11v4H2V3.5ZM2 7v5h9V7H2Zm0 6v2.5c0 .83.67 1.5 1.5 1.5H11v-4H2Zm10 4h5.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H12v15ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-top': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H6V9H1Zm6 7h5V9H7v7Zm6 0h3.5c.83 0 1.5-.67 1.5-1.5V9h-5v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-bottom': {
    viewBox: '-1 -1 21 19',
    flip: 'y',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H6V9H1Zm6 7h5V9H7v7Zm6 0h3.5c.83 0 1.5-.67 1.5-1.5V9h-5v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '4-cols-split-right': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M2.5 1C1.67 1 1 1.67 1 2.5v12c0 .83.67 1.5 1.5 1.5H5V1zM10 16H6V1h4v15m1 0h5.5c.83 0 1.5-.67 1.5-1.5V9h-7zm7-8V2.5c0-.83-.67-1.5-1.5-1.5H11v7zM0 2.5A2.5 2.5 0 0 1 2.5 0h14A2.5 2.5 0 0 1 19 2.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 0 14.5z',
        'evenodd'
      ),
    ],
  },
  '4-cols-split-left': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M16.5 1H14v15h2.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5M9 1h4v15H9V1M8 1H2.5C1.67 1 1 1.67 1 2.5V8h7zM1 9v5.5c0 .83.67 1.5 1.5 1.5H8V9zm1.5-9A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '4-bottom-wide': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v3h17V9H1Zm17-1V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8Zm0 5H1v1.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V13ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-top': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H4V9H1Zm4 7h4V9H5v7Zm5 0h4V9h-4v7Zm5 0h1.5c.83 0 1.5-.67 1.5-1.5V9h-3v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-columns': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M19 3.5c0-.83-.67-1.5-1.5-1.5H17v15h.5c.83 0 1.5-.67 1.5-1.5v-12Zm-17 12c0 .83.67 1.5 1.5 1.5H4V2h-.5C2.67 2 2 2.67 2 3.5v12ZM1.01 3.24A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 1 15.5v-12l.01-.26ZM5 17h3V2H5v15Zm11 0h-3V2h3v15ZM12 2v15H9V2h3Z',
        'evenodd'
      ),
    ],
  },
  '5-rows': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M1 3.5A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 1 15.5v-12ZM3.5 2h14c.83 0 1.5.67 1.5 1.5V4H2v-.5C2 2.67 2.67 2 3.5 2ZM2 5v2h17V5H2Zm17 3H2v3h17V8Zm0 4H2v2h17v-2Zm0 3H2v.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V15Z',
        'evenodd'
      ),
    ],
  },
  '5-left': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5V13h-8v3Zm8-4V9h-8v3h8Zm0-4V5h-8v3h8Zm0-4V2.5c0-.83-.67-1.5-1.5-1.5H10v3h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-right': {
    viewBox: '-1 -1 21 19',
    flip: 'x',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v15H2.5A1.5 1.5 0 0 1 1 14.5v-12ZM10 16h6.5c.83 0 1.5-.67 1.5-1.5V13h-8v3Zm8-4V9h-8v3h8Zm0-4V5h-8v3h8Zm0-4V2.5c0-.83-.67-1.5-1.5-1.5H10v3h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-two-three': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H6V9H1Zm6 7h5V9H7v7Zm6 0h3.5c.83 0 1.5-.67 1.5-1.5V9h-5v7Zm5-8V2.5c0-.83-.67-1.5-1.5-1.5H10v7h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-three-two': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H7v7H2V3.5ZM2 10v5.5c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5V10h-8v7h-1v-7H2Zm17-1V3.5c0-.83-.67-1.5-1.5-1.5H14v7h5Zm-6-7H8v7h5V2ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-bottom': {
    viewBox: '-1 -1 21 19',
    flip: 'y',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1h14c.83 0 1.5.67 1.5 1.5V8H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H4V9H1Zm4 7h4V9H5v7Zm5 0h4V9h-4v7Zm5 0h1.5c.83 0 1.5-.67 1.5-1.5V9h-3v7ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '5-cols-split-right': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M10 1H6v15h4V1m1 0v4h7V2.5c0-.83-.67-1.5-1.5-1.5zm7 5h-7v5h7zm0 6h-7v4h5.5c.83 0 1.5-.67 1.5-1.5zM2.5 1H5v15H2.5A1.5 1.5 0 0 1 1 14.5v-12C1 1.67 1.67 1 2.5 1m0-1A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '5-cols-split-left': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M16.5 1H14v15h2.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5M9 1h4v15H9V1M8 1H2.5C1.67 1 1 1.67 1 2.5V5h7zM1 6v5h7V6zm0 6v2.5c0 .83.67 1.5 1.5 1.5H8v-4zM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '6-3x2': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H6v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H6V9H1Zm6 7h5V9H7v7Zm6 0h3.5c.83 0 1.5-.67 1.5-1.5V9h-5v7Zm5-8V2.5c0-.83-.67-1.5-1.5-1.5H13v7h5Zm-6-7H7v7h5V1ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '6-columns': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H4v15h-.5A1.5 1.5 0 0 1 2 15.5v-12ZM5 17h2V2H5v15ZM8 2v15h2V2H8Zm3 0v15h2V2h-2Zm3 0v15h2V2h-2Zm3 0v15h.5c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5H17ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '6-rows': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_ROWS_ICON },
  '6-2x3': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v4H1V2.5ZM1 6v5h8V6H1Zm0 6v2.5c0 .83.67 1.5 1.5 1.5H9v-4H1Zm9 4h6.5c.83 0 1.5-.67 1.5-1.5V12h-8v4Zm8-5V6h-8v5h8Zm0-6V2.5c0-.83-.67-1.5-1.5-1.5H10v4h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '6-two-four': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M1 3.5A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 1 15.5v-12ZM11 2h6.5c.83 0 1.5.67 1.5 1.5V9h-8V2Zm-1 0H3.5C2.67 2 2 2.67 2 3.5V9h8V2Zm-8 8v5.5c0 .83.67 1.5 1.5 1.5H5v-7H2Zm4 7h4v-7H6v7Zm5 0h4v-7h-4v7Zm5 0h1.5c.83 0 1.5-.67 1.5-1.5V10h-3v7Z',
        'evenodd'
      ),
    ],
  },
  '6-four-two': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M15 1h1.5c.83 0 1.5.67 1.5 1.5v5h-3zm-1 0h-4v6.5h4zM9 1H5v6.5h4zM4 1H2.5C1.67 1 1 1.67 1 2.5v5h3zM1 8.5v6c0 .83.67 1.5 1.5 1.5H9V8.5H1m9 7.5h6.5c.83 0 1.5-.67 1.5-1.5v-6h-8zM0 2.5A2.5 2.5 0 0 1 2.5 0h14A2.5 2.5 0 0 1 19 2.5v12a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 0 14.5z',
        'evenodd'
      ),
    ],
  },
  '7-four-three': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M14 1h-4v7h4zm1 8h-2v7h3.5c.83 0 1.5-.67 1.5-1.5V9zm-3 7V9H7v7zM5 9h1v7H2.5A1.5 1.5 0 0 1 1 14.5V9h4m13-1V2.5c0-.83-.67-1.5-1.5-1.5H15v7zM1 8h3V1H2.5C1.67 1 1 1.67 1 2.5zm4 0h4V1H5zM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '7-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '7-left': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M16.5 1h-14C1.67 1 1 1.67 1 2.5v12c0 .83.67 1.5 1.5 1.5h14c.83 0 1.5-.67 1.5-1.5v-12c0-.83-.67-1.5-1.5-1.5m-14-1A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
      layoutIconPath('M9 3h9v1H9z'),
      layoutIconPath('M9 17V1h1v16z'),
      layoutIconPath('M9 6h9v1H9z', undefined, '.65'),
      layoutIconPath('M9 9h9v1H9z', undefined, '.25'),
      layoutIconPath('M9 12h9v1H9z', undefined, '.05'),
    ],
  },
  '8-4x2': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H4v7H1V2.5ZM1 9v5.5c0 .83.67 1.5 1.5 1.5H4V9H1Zm4 7h4V9H5v7Zm5 0h4V9h-4v7Zm5 0h1.5c.83 0 1.5-.67 1.5-1.5V9h-3v7Zm3-8V2.5c0-.83-.67-1.5-1.5-1.5H15v7h3Zm-4-7h-4v7h4V1ZM9 1H5v7h4V1ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '8-2x4': {
    viewBox: '-1 -1 21 19',
    elements: [
      layoutIconPath(
        'M1 2.5C1 1.67 1.67 1 2.5 1H9v3H1V2.5ZM1 5v3h8V5H1Zm0 4v3h8V9H1Zm0 4v1.5c0 .83.67 1.5 1.5 1.5H9v-3H1Zm9 3h6.5c.83 0 1.5-.67 1.5-1.5V13h-8v3Zm8-4V9h-8v3h8Zm0-4V5h-8v3h8Zm0-4V2.5c0-.83-.67-1.5-1.5-1.5H10v3h8ZM2.5 0A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0h-14Z',
        'evenodd'
      ),
    ],
  },
  '8-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '8-rows': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_ROWS_ICON },
  '9-3x3': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14ZM7 2H3.5C2.67 2 2 2.67 2 3.5V6h5V2Zm1 0v4h5V2H8Zm0 5h5v5H8V7Zm-1 5V7H2v5h5Zm-5 1h5v4H3.5A1.5 1.5 0 0 1 2 15.5V13Zm6 0h5v4H8v-4Zm6 0v4h3.5c.83 0 1.5-.67 1.5-1.5V13h-5Zm5-1V7h-5v5h5ZM14 2v4h5V3.5c0-.83-.67-1.5-1.5-1.5H14Z',
        'evenodd'
      ),
    ],
  },
  '9-five-four': {
    viewBox: '0 0 19 17',
    elements: [
      layoutIconPath(
        'M7 1H4v7h3zm1 0v7h3V1zm4 0v7h3V1zm0 8h-2v7h4V9zm3 0h3v5.5c0 .83-.67 1.5-1.5 1.5H15zm1-8v7h2V2.5c0-.83-.67-1.5-1.5-1.5zM8 9H5v7h4V9zM2.5 1H3v7H1V2.5C1 1.67 1.67 1 2.5 1M1 9h3v7H2.5A1.5 1.5 0 0 1 1 14.5zm1.5-9A2.5 2.5 0 0 0 0 2.5v12A2.5 2.5 0 0 0 2.5 17h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 16.5 0z',
        'evenodd'
      ),
    ],
  },
  '9-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '9-rows': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_ROWS_ICON },
  '10-5x2': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H4v7H2V3.5ZM2 10v5.5c0 .83.67 1.5 1.5 1.5H4v-7H2Zm3 7h3v-7H5v7Zm4 0h3v-7H9v7Zm4 0h3v-7h-3v7Zm4 0h.5c.83 0 1.5-.67 1.5-1.5V10h-2v7Zm2-8V3.5c0-.83-.67-1.5-1.5-1.5H17v7h2Zm-3-7h-3v7h3V2Zm-4 0H9v7h3V2ZM8 2H5v7h3V2ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '10-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '10-rows': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_ROWS_ICON },
  '12-6x2': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H4v7H2V3.5ZM2 10v5.5c0 .83.67 1.5 1.5 1.5H4v-7H2Zm3 7h2v-7H5v7Zm3 0h2v-7H8v7Zm3 0h2v-7h-2v7Zm3 0h2v-7h-2v7Zm3 0h.5c.83 0 1.5-.67 1.5-1.5V10h-2v7Zm2-8V3.5c0-.83-.67-1.5-1.5-1.5H17v7h2Zm-3-7h-2v7h2V2Zm-3 0h-2v7h2V2Zm-3 0H8v7h2V2ZM7 2H5v7h2V2ZM3.5 1A2.5 2.5 0 0 0 1 3.5v12A2.5 2.5 0 0 0 3.5 18h14a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 17.5 1h-14Z',
        'evenodd'
      ),
    ],
  },
  '12-3x4': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M2 3.5C2 2.67 2.67 2 3.5 2H7v3H2v1h5v3H2v1h5v3H2v1h5v3H3.5A1.5 1.5 0 0 1 2 15.5v-12ZM8 14v3h5v-3H8Zm6 0v3h3.5c.83 0 1.5-.67 1.5-1.5V14h-5Zm5-1h-5v-3h5v3Zm-6 0H8v-3h5v3ZM8 9h5V6H8v3Zm6 0h5V6h-5v3Zm-1-4H8V2h5v3Zm1 13H3.5A2.5 2.5 0 0 1 1 15.5v-12A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5H14Zm0-13V2h3.5c.83 0 1.5.67 1.5 1.5V5h-5Z',
        'evenodd'
      ),
    ],
  },
  '12-columns': { viewBox: '0 0 21 19', elements: LAYOUT_MANY_COLUMNS_ICON },
  '14-7x2': {
    viewBox: '0 0 21 19',
    elements: [
      { tag: 'rect', x: '1.5', y: '1.5', width: '18', height: '16', rx: '2' },
      layoutIconPath('M19 10H2V9h17v1Z'),
      layoutIconPath('M4 17V2h1v15H4Z'),
      layoutIconPath('M7 17V2h1v15H7Z', undefined, '.85'),
      layoutIconPath('M10 17V2h1v15h-1Z', undefined, '.65'),
      layoutIconPath('M13 17V2h1v15h-1Z', undefined, '.25'),
      layoutIconPath('M16 18V2h1v16h-1Z', undefined, '.05'),
    ],
  },
  '16-8x2': {
    viewBox: '0 0 21 19',
    elements: [
      { tag: 'rect', x: '1.5', y: '1.5', width: '18', height: '16', rx: '2' },
      layoutIconPath('M19 10H2V9h17v1Z'),
      layoutIconPath('M4 17V2h1v15H4Z'),
      layoutIconPath('M7 17V2h1v15H7Z', undefined, '.85'),
      layoutIconPath('M10 17V2h1v15h-1Z', undefined, '.65'),
      layoutIconPath('M13 17V2h1v15h-1Z', undefined, '.25'),
      layoutIconPath('M16 18V2h1v16h-1Z', undefined, '.05'),
    ],
  },
  '16-4x4': {
    viewBox: '0 0 21 19',
    elements: [
      layoutIconPath(
        'M3.5 2C2.67 2 2 2.67 2 3.5v12c0 .83.67 1.5 1.5 1.5H5v-3H2v-1h3v-3H2V9h3V6H2V5h3V2H3.5ZM6 14v3h4v-3H6Zm4-1H6v-3h4v3Zm1 1v3h4v-3h-4Zm4-1h-4v-3h4v3Zm1 1v3h1.5c.83 0 1.5-.67 1.5-1.5V14h-3Zm3-1h-3v-3h3v3Zm-8-4h4V6h-4v3Zm5-3v3h3V6h-3ZM6 9h4V6H6v3Zm0-4h4V2H6v3Zm10 13H3.5A2.5 2.5 0 0 1 1 15.5v-12A2.5 2.5 0 0 1 3.5 1h14A2.5 2.5 0 0 1 20 3.5v12a2.5 2.5 0 0 1-2.5 2.5H16Zm0-13V2h1.5c.83 0 1.5.67 1.5 1.5V5h-3Zm-1-3h-4v3h4V2Z',
        'evenodd'
      ),
    ],
  },
};

export function LayoutOptionIcon({ option }: { option: { id: string } }) {
  const icon = LAYOUT_ICONS[option.id];
  if (!icon) return null;

  return (
    <svg
      className="layout-option-icon"
      viewBox={icon.viewBox}
      width={21}
      height={19}
      aria-hidden="true"
      style={icon.flip === 'x' ? { transform: 'scaleX(-1)' } : icon.flip === 'y' ? { transform: 'scaleY(-1)' } : undefined}
    >
      {icon.elements.map((el, index) =>
        el.tag === 'rect' ? (
          <rect key={index} x={el.x} y={el.y} width={el.width} height={el.height} rx={el.rx} stroke="currentColor" fill="none" />
        ) : (
          <path key={index} d={el.d} fill="currentColor" fillRule={el.fillRule} opacity={el.opacity} />
        )
      )}
    </svg>
  );
}
