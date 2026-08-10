// Non-standard chart type math: Heikin Ashi transform and price-only brick/segment/column
// builders for Renko, Range, Line Break, Kagi, and Point & Figure. These types are not
// time-uniform (a single "unit" can span a variable number of real candles), so every unit
// carries `sourceIndex`: the index into the original candle array of the real candle that
// completed it. Callers use `sourceIndex` to map the synthetic series back onto the real,
// time-indexed view range for rendering.

import { averageTrueRangeValues, type Candle } from './indicators';

export interface Brick {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  sourceIndex: number;
}

export interface KagiPoint {
  time: number;
  price: number;
  sourceIndex: number;
  yang: boolean;
}

export interface PFColumn {
  type: 'X' | 'O';
  boxes: number[];
  startSourceIndex: number;
  endSourceIndex: number;
  time: number;
}

const roundToNiceStep = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const fraction = value / magnitude;
  const steps = [1, 2, 2.5, 5, 10];
  let closest = steps[0];
  let closestDiff = Math.abs(fraction - closest);
  for (const step of steps) {
    const diff = Math.abs(fraction - step);
    if (diff < closestDiff) {
      closest = step;
      closestDiff = diff;
    }
  }
  return closest * magnitude;
};

/** ATR(14)-based automatic box size, rounded to a readable step. Falls back to 0.5% of the
 * last close when there isn't enough history for a stable ATR reading. */
export const computeAutoBoxSize = (candles: Candle[], period = 14): number => {
  if (candles.length === 0) return 1;
  const lastClose = candles[candles.length - 1].close;
  const atrSeries = averageTrueRangeValues(candles, period);
  const lastAtr = [...atrSeries].reverse().find((value): value is number => value != null && value > 0);
  const raw = lastAtr && lastAtr > 0 ? lastAtr : lastClose * 0.005;
  return roundToNiceStep(raw);
};

export const toHeikinAshi = (candles: Candle[]): Candle[] => {
  const result: Candle[] = [];
  let prevHaOpen = 0;
  let prevHaClose = 0;

  candles.forEach((candle, index) => {
    const haClose = (candle.open + candle.high + candle.low + candle.close) / 4;
    const haOpen = index === 0 ? (candle.open + candle.close) / 2 : (prevHaOpen + prevHaClose) / 2;
    const haHigh = Math.max(candle.high, haOpen, haClose);
    const haLow = Math.min(candle.low, haOpen, haClose);

    result.push({
      time: candle.time,
      open: haOpen,
      high: haHigh,
      low: haLow,
      close: haClose,
      volume: candle.volume,
    });

    prevHaOpen = haOpen;
    prevHaClose = haClose;
  });

  return result;
};

/** Classic close-price Renko: a new brick forms once price moves a full box from the last
 * brick's close; reversing direction requires a 2-box move (crossing back through the prior
 * brick's open). Multiple bricks can form from a single real candle on a large move. */
export const buildRenkoBricks = (candles: Candle[], boxSize: number): Brick[] => {
  if (candles.length === 0 || boxSize <= 0) return [];

  const bricks: Brick[] = [];
  let anchor = Math.round(candles[0].close / boxSize) * boxSize;
  let direction: 0 | 1 | -1 = 0;
  let pendingVolume = 0;

  candles.forEach((candle, index) => {
    pendingVolume += candle.volume;
    const price = candle.close;

    // A single candle can trigger several bricks on a large move.
    for (;;) {
      const diff = price - anchor;

      if (direction >= 0 && diff >= boxSize) {
        const close = anchor + boxSize;
        bricks.push({ time: candle.time, open: anchor, high: close, low: anchor, close, volume: pendingVolume, sourceIndex: index });
        anchor = close;
        direction = 1;
        pendingVolume = 0;
        continue;
      }

      if (direction <= 0 && diff <= -boxSize) {
        const close = anchor - boxSize;
        bricks.push({ time: candle.time, open: anchor, high: anchor, low: close, close, volume: pendingVolume, sourceIndex: index });
        anchor = close;
        direction = -1;
        pendingVolume = 0;
        continue;
      }

      if (direction === 1 && diff <= -2 * boxSize) {
        const close = anchor - boxSize;
        bricks.push({ time: candle.time, open: anchor, high: anchor, low: close, close, volume: pendingVolume, sourceIndex: index });
        anchor = close;
        direction = -1;
        pendingVolume = 0;
        continue;
      }

      if (direction === -1 && diff >= 2 * boxSize) {
        const close = anchor + boxSize;
        bricks.push({ time: candle.time, open: anchor, high: close, low: anchor, close, volume: pendingVolume, sourceIndex: index });
        anchor = close;
        direction = 1;
        pendingVolume = 0;
        continue;
      }

      break;
    }
  });

  return bricks;
};

/** Range bars: each bar closes as soon as price has moved a fixed range from the bar's open,
 * in either direction, and the next bar opens where the last one closed. Built by walking the
 * close-price sequence (an approximation — real range bars are built from tick data, which
 * kline feeds don't provide). */
export const buildRangeBars = (candles: Candle[], boxSize: number): Brick[] => {
  if (candles.length === 0 || boxSize <= 0) return [];

  const bricks: Brick[] = [];
  let barOpen = candles[0].open;
  let barHigh = barOpen;
  let barLow = barOpen;
  let volume = 0;

  candles.forEach((candle, index) => {
    const price = candle.close;
    volume += candle.volume;
    barHigh = Math.max(barHigh, price);
    barLow = Math.min(barLow, price);

    if (barHigh - barOpen >= boxSize) {
      const close = barOpen + boxSize;
      bricks.push({ time: candle.time, open: barOpen, high: close, low: barOpen, close, volume, sourceIndex: index });
      barOpen = close;
      barHigh = close;
      barLow = close;
      volume = 0;
    } else if (barOpen - barLow >= boxSize) {
      const close = barOpen - boxSize;
      bricks.push({ time: candle.time, open: barOpen, high: barOpen, low: close, close, volume, sourceIndex: index });
      barOpen = close;
      barHigh = close;
      barLow = close;
      volume = 0;
    }
  });

  return bricks;
};

/** N-line break (default 3): a brick extends the current trend whenever price closes beyond
 * the last brick's close, and only reverses once price breaks past the extreme of the last N
 * bricks in the opposite direction. */
export const buildLineBreakBricks = (candles: Candle[], lines = 3): Brick[] => {
  if (candles.length === 0) return [];

  const bricks: Brick[] = [];

  candles.forEach((candle, index) => {
    const price = candle.close;

    if (bricks.length === 0) {
      bricks.push({
        time: candle.time,
        open: candle.open,
        high: Math.max(candle.open, candle.close),
        low: Math.min(candle.open, candle.close),
        close: candle.close,
        volume: candle.volume,
        sourceIndex: index,
      });
      return;
    }

    const last = bricks[bricks.length - 1];
    const lastIsUp = last.close >= last.open;
    const window = bricks.slice(-lines);

    if (lastIsUp) {
      if (price > last.close) {
        bricks.push({ time: candle.time, open: last.close, high: price, low: last.close, close: price, volume: candle.volume, sourceIndex: index });
      } else {
        const threshold = Math.min(...window.map((brick) => Math.min(brick.open, brick.close)));
        if (price < threshold) {
          bricks.push({ time: candle.time, open: last.close, high: last.close, low: price, close: price, volume: candle.volume, sourceIndex: index });
        }
      }
    } else {
      if (price < last.close) {
        bricks.push({ time: candle.time, open: last.close, high: last.close, low: price, close: price, volume: candle.volume, sourceIndex: index });
      } else {
        const threshold = Math.max(...window.map((brick) => Math.max(brick.open, brick.close)));
        if (price > threshold) {
          bricks.push({ time: candle.time, open: last.close, high: price, low: last.close, close: price, volume: candle.volume, sourceIndex: index });
        }
      }
    }
  });

  return bricks;
};

/** Kagi: a running vertical line that reverses once price moves `reversalPct`% against the
 * current trend. The line turns "yang" (thick/bullish) when price breaks above the prior
 * shoulder high, and "yin" (thin/bearish) when it breaks below the prior waist low. */
export const buildKagiSegments = (candles: Candle[], reversalPct = 4): KagiPoint[] => {
  if (candles.length === 0) return [];

  const points: KagiPoint[] = [{ time: candles[0].time, price: candles[0].close, sourceIndex: 0, yang: true }];
  let direction: 'up' | 'down' = 'up';
  let extreme = candles[0].close;
  let priorShoulder = candles[0].close;
  let priorWaist = candles[0].close;
  let yang = true;

  for (let index = 1; index < candles.length; index += 1) {
    const price = candles[index].close;
    const reversalAmount = extreme * (reversalPct / 100);

    if (direction === 'up') {
      if (price > extreme) {
        extreme = price;
      } else if (extreme - price >= reversalAmount) {
        priorShoulder = extreme;
        points.push({ time: candles[index].time, price: extreme, sourceIndex: index, yang });
        direction = 'down';
        extreme = price;
        if (price < priorWaist) yang = false;
      }
    } else {
      if (price < extreme) {
        extreme = price;
      } else if (price - extreme >= reversalAmount) {
        priorWaist = extreme;
        points.push({ time: candles[index].time, price: extreme, sourceIndex: index, yang });
        direction = 'up';
        extreme = price;
        if (price > priorShoulder) yang = true;
      }
    }
  }

  const lastCandle = candles[candles.length - 1];
  points.push({ time: lastCandle.time, price: extreme, sourceIndex: candles.length - 1, yang });

  return points;
};

/** Classic close-price Point & Figure: X columns rise, O columns fall, both in fixed `boxSize`
 * increments. A reversal to the opposite column type requires price to move `reversalBoxes`
 * boxes (default 3) against the current column, and the new column re-seeds starting
 * `reversalBoxes` boxes back from the prior column's extreme. */
export const buildPointFigureColumns = (candles: Candle[], boxSize: number, reversalBoxes = 3): PFColumn[] => {
  if (candles.length === 0 || boxSize <= 0) return [];

  const toBox = (price: number) => Math.round(price / boxSize);
  const columns: PFColumn[] = [];

  let type: 'X' | 'O' = 'X';
  let topBox = toBox(candles[0].close);
  let bottomBox = topBox;
  const boxesInColumn = new Set<number>([topBox]);
  let startIndex = 0;

  const flushColumn = (endIndex: number, endTime: number) => {
    columns.push({
      type,
      boxes: [...boxesInColumn].sort((a, b) => a - b).map((box) => box * boxSize),
      startSourceIndex: startIndex,
      endSourceIndex: endIndex,
      time: endTime,
    });
  };

  candles.forEach((candle, index) => {
    const box = toBox(candle.close);

    if (type === 'X') {
      if (box > topBox) {
        for (let level = topBox + 1; level <= box; level += 1) boxesInColumn.add(level);
        topBox = box;
        bottomBox = Math.min(bottomBox, box);
      } else if (topBox - box >= reversalBoxes) {
        flushColumn(index - 1 >= startIndex ? index - 1 : index, candles[Math.max(index - 1, 0)].time);
        type = 'O';
        startIndex = index;
        const newTop = topBox - reversalBoxes;
        boxesInColumn.clear();
        for (let level = box; level <= newTop; level += 1) boxesInColumn.add(level);
        topBox = newTop;
        bottomBox = box;
      }
    } else {
      if (box < bottomBox) {
        for (let level = box; level <= bottomBox - 1; level += 1) boxesInColumn.add(level);
        bottomBox = box;
        topBox = Math.max(topBox, box);
      } else if (box - bottomBox >= reversalBoxes) {
        flushColumn(index - 1 >= startIndex ? index - 1 : index, candles[Math.max(index - 1, 0)].time);
        type = 'X';
        startIndex = index;
        const newBottom = bottomBox + reversalBoxes;
        boxesInColumn.clear();
        for (let level = newBottom; level <= box; level += 1) boxesInColumn.add(level);
        bottomBox = newBottom;
        topBox = box;
      }
    }
  });

  flushColumn(candles.length - 1, candles[candles.length - 1].time);

  return columns;
};
