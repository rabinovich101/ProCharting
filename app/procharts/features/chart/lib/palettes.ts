import type { Palette, ThemeName } from '@/features/chart/types/rendering';

// The canvas bull/bear pair is TradingView's `#089981`/`#f23645` in BOTH themes, on
// purpose: traders read those two colours as up/down without thinking. It deliberately
// diverges from the brand `--positive`/`--negative` tokens (lime/pink), which still own
// every non-canvas red/green — sell chrome, offline dot, danger states, watchlist change %.
export const PALETTES: Record<ThemeName, Palette> = {
  dark: {
    canvasTop: '#1f1633',
    canvasBottom: '#150f23',
    grid: 'rgba(240, 243, 250, 0.07)',
    gridStrong: 'rgba(194, 239, 78, 0.22)',
    text: '#bdb8c0',
    textBright: '#fffaff',
    crosshair: 'rgba(194, 239, 78, 0.74)',
    axisBg: '#1b132d',
    axisBorder: '#362d59',
    green: '#089981',
    red: '#f23645',
    greenSoft: 'rgba(8, 153, 129, 0.18)',
    redSoft: 'rgba(242, 54, 69, 0.17)',
    wick: '#9d94ad',
    line: '#9dc1f5',
    ma: '#fae07a',
    volume: 'rgba(121, 98, 140, 0.34)',
    sessionPreMarket: 'rgba(255, 152, 0, 0.08)',
    sessionPostMarket: 'rgba(41, 98, 255, 0.08)',
  },
  light: {
    canvasTop: '#ffffff',
    canvasBottom: '#ffffff',
    grid: 'rgba(42, 46, 57, 0.07)',
    gridStrong: 'rgba(66, 32, 130, 0.2)',
    text: '#746783',
    textBright: '#1f1633',
    crosshair: 'rgba(66, 32, 130, 0.62)',
    axisBg: '#f0eef6',
    axisBorder: '#cfcfdb',
    green: '#089981',
    red: '#f23645',
    greenSoft: 'rgba(8, 153, 129, 0.15)',
    redSoft: 'rgba(242, 54, 69, 0.14)',
    wick: '#79628c',
    line: '#422082',
    ma: '#9a6b00',
    volume: 'rgba(121, 98, 140, 0.22)',
    sessionPreMarket: 'rgba(255, 152, 0, 0.08)',
    sessionPostMarket: 'rgba(41, 98, 255, 0.08)',
  },
};
