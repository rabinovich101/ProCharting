import { getUsEquityMarketSession } from '@/features/chart/lib/extended-hours';
import type { ChartCanvasArea, Palette } from '@/features/chart/types/rendering';

import type { IndexedCandle } from './series';

export interface SessionBandPaintEnv {
  ctx: CanvasRenderingContext2D;
  palette: Palette;
  chartArea: ChartCanvasArea;
  dpr: number;
  candleSpacing: number;
  visibleIndexedCandles: IndexedCandle[];
  xForIndex: (index: number) => number;
}

export interface SessionBandCounts {
  pre: number;
  post: number;
}

type BandSession = keyof SessionBandCounts;

/**
 * TradingView's extended-hours shading: one band behind each run of pre-market or post-market
 * bars, the full height of the plot. A bar takes the session of its open. Band edges sit halfway
 * between bars and snap to device pixels, so a post-market run and the next morning's pre-market
 * run meet without a seam or an overlap. Returns how many bands of each kind were painted.
 */
export const drawSessionBands = ({
  ctx,
  palette,
  chartArea,
  dpr,
  candleSpacing,
  visibleIndexedCandles,
  xForIndex,
}: SessionBandPaintEnv): SessionBandCounts => {
  const counts: SessionBandCounts = { pre: 0, post: 0 };
  const snap = (x: number) => Math.round(x * dpr) / dpr;
  let runSession: BandSession | null = null;
  let runStartIndex = 0;
  let runEndIndex = 0;

  const fillRun = () => {
    if (runSession === null) return;
    const left = snap(xForIndex(runStartIndex) - candleSpacing / 2);
    const right = snap(xForIndex(runEndIndex) + candleSpacing / 2);
    if (right <= left) return;
    ctx.fillStyle = runSession === 'pre' ? palette.sessionPreMarket : palette.sessionPostMarket;
    ctx.fillRect(left, chartArea.top, right - left, chartArea.height);
    counts[runSession] += 1;
  };

  for (const { candle, index } of visibleIndexedCandles) {
    const session = getUsEquityMarketSession(candle.time);
    const bandSession: BandSession | null = session === 'pre' || session === 'post' ? session : null;
    if (bandSession !== null && bandSession === runSession && index === runEndIndex + 1) {
      runEndIndex = index;
      continue;
    }
    fillRun();
    runSession = bandSession;
    runStartIndex = index;
    runEndIndex = index;
  }
  fillRun();
  return counts;
};
