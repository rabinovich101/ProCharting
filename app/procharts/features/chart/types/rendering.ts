import { type ActiveIndicator } from '@/lib/indicators';

export type ThemeName = 'dark' | 'light';

/** Screen-space rectangle of the left-rail zoom marquee, in canvas pixels. */
export interface RailZoomMarquee {
  paneIndex: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MousePosition {
  x: number;
  y: number;
  dataY: number;
  logicalIndex: number;
}

export interface ViewRange {
  startIndex: number;
  endIndex: number;
  candlesPerView: number;
}

export interface PriceRange {
  minPrice: number;
  maxPrice: number;
}

export type PriceScaleMode = 'regular' | 'percent' | 'indexed-to-100' | 'logarithmic';

export type PriceScalePosition = 'left' | 'right';

export interface PriceScaleAppearance {
  position: PriceScalePosition;
  showSymbolNameLabel: boolean;
  showLastPriceLabel: boolean;
  showPreviousCloseLabel: boolean;
  showHighLowLabels: boolean;
  showCountdown: boolean;
  avoidLabelOverlap: boolean;
  showLastPriceLine: boolean;
  showPreviousCloseLine: boolean;
  showHighLowLines: boolean;
}

export interface Palette {
  canvasTop: string;
  canvasBottom: string;
  grid: string;
  gridStrong: string;
  text: string;
  textBright: string;
  crosshair: string;
  axisBg: string;
  axisBorder: string;
  green: string;
  red: string;
  greenSoft: string;
  redSoft: string;
  wick: string;
  line: string;
  ma: string;
  volume: string;
}

export interface ChartCanvasArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CanvasDrawSize {
  width: number;
  height: number;
  dpr: number;
}

export interface ChartInteractionBounds {
  minPrice: number;
  maxPrice: number;
  priceScaleBase: number;
  chartArea: ChartCanvasArea;
  crosshairAreas: ChartCanvasArea[];
  timeScaleArea: ChartCanvasArea;
}

export interface OscillatorPaneArea extends ChartCanvasArea {
  indicator: ActiveIndicator;
}

export interface ChartVisualLayout {
  chartArea: ChartCanvasArea;
  volumeArea: ChartCanvasArea;
  oscillatorPaneAreas: OscillatorPaneArea[];
  crosshairAreas: ChartCanvasArea[];
  timeScaleArea: ChartCanvasArea;
  rightAxisWidth: number;
  bottomAxisHeight: number;
  compactChart: boolean;
  narrowChart: boolean;
}
