export interface FootprintCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  // Real taker (aggressor) buy volume for the candle when the feed provides it
  // (Binance klines field 9 / WS field V). When present the footprint's buy/sell
  // totals are exact, matching how TradingView builds footprints from real data.
  takerBuyVolume?: number;
}

export interface VolumeFootprintRow {
  priceLow: number;
  priceHigh: number;
  buyVolume: number;
  sellVolume: number;
  totalVolume: number;
  delta: number;
  buyImbalance: boolean;
  sellImbalance: boolean;
}

export interface VolumeFootprintData {
  rows: VolumeFootprintRow[];
  rowSize: number;
  totalVolume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  pocIndex: number;
  valueAreaLowIndex: number;
  valueAreaHighIndex: number;
  maxBuyVolume: number;
  maxSellVolume: number;
  maxTotalVolume: number;
}

interface VolumeFootprintOptions {
  valueAreaPercent?: number;
  imbalancePercent?: number;
  maxRows?: number;
}

const DEFAULT_VALUE_AREA_PERCENT = 70;
const DEFAULT_IMBALANCE_PERCENT = 300;
const DEFAULT_MAX_ROWS = 64;
const EPSILON = 1e-9;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const getCandleDirection = (candle: FootprintCandle, previousCandle?: FootprintCandle): -1 | 0 | 1 => {
  if (candle.close > candle.open) return 1;
  if (candle.close < candle.open) return -1;
  if (!previousCandle) return 0;
  if (candle.close > previousCandle.close) return 1;
  if (candle.close < previousCandle.close) return -1;
  return 0;
};

const estimateBuyShare = (candle: FootprintCandle, previousCandle: FootprintCandle | undefined, rowMid: number) => {
  const direction = getCandleDirection(candle, previousCandle);
  if (direction === 0) return 0.5;

  const span = Math.max(candle.high - candle.low, Math.abs(candle.close) * 0.0001, EPSILON);
  const bodySize = Math.abs(candle.close - candle.open);
  const bodyRatio = clamp(bodySize / span, 0, 1);
  const bodyLow = Math.min(candle.open, candle.close);
  const bodyHigh = Math.max(candle.open, candle.close);
  const inBody = bodySize > EPSILON && rowMid >= bodyLow && rowMid <= bodyHigh;
  const bodyProgress = inBody
    ? direction > 0
      ? (rowMid - bodyLow) / bodySize
      : (bodyHigh - rowMid) / bodySize
    : 0.45;

  const directionalBase = direction > 0 ? 0.58 + bodyRatio * 0.16 : 0.42 - bodyRatio * 0.16;
  const rowSkew = (bodyProgress - 0.5) * 0.18 * (0.35 + bodyRatio);

  return clamp(directionalBase + direction * rowSkew, 0.12, 0.88);
};

const createRows = (candle: FootprintCandle, requestedRowSize: number, maxRows: number) => {
  const priceSpan = Math.max(candle.high - candle.low, Math.abs(candle.close) * 0.0001, EPSILON);
  let rowSize = Number.isFinite(requestedRowSize) && requestedRowSize > 0 ? requestedRowSize : priceSpan / 8;
  let priceLow = Math.floor(candle.low / rowSize) * rowSize;
  let priceHigh = Math.ceil(candle.high / rowSize) * rowSize;

  if (priceHigh <= priceLow) priceHigh = priceLow + rowSize;

  let rowCount = Math.max(1, Math.ceil((priceHigh - priceLow) / rowSize));
  if (rowCount > maxRows) {
    const factor = Math.ceil(rowCount / maxRows);
    rowSize *= factor;
    priceLow = Math.floor(candle.low / rowSize) * rowSize;
    priceHigh = Math.ceil(candle.high / rowSize) * rowSize;
    if (priceHigh <= priceLow) priceHigh = priceLow + rowSize;
    rowCount = Math.max(1, Math.ceil((priceHigh - priceLow) / rowSize));
  }

  const rows: VolumeFootprintRow[] = Array.from({ length: rowCount }, (_, index) => ({
    priceLow: priceLow + rowSize * index,
    priceHigh: priceLow + rowSize * (index + 1),
    buyVolume: 0,
    sellVolume: 0,
    totalVolume: 0,
    delta: 0,
    buyImbalance: false,
    sellImbalance: false,
  }));

  return { rows, rowSize };
};

const isImbalanced = (dominant: number, reference: number, thresholdRatio: number) =>
  dominant >= Math.max(1, reference * thresholdRatio);

// Rescale the heuristic per-row buy/sell split so the candle's aggregate buy and
// sell volumes match the feed's real taker volumes exactly, while keeping each
// row's total volume unchanged. Iterative proportional fitting converges in a
// handful of rounds.
const calibrateRowsToRealDelta = (rows: VolumeFootprintRow[], realBuyVolume: number, totalVolume: number) => {
  const realSellVolume = totalVolume - realBuyVolume;

  for (let iteration = 0; iteration < 12; iteration += 1) {
    let heuristicBuy = 0;
    let heuristicSell = 0;
    rows.forEach((row) => {
      heuristicBuy += row.buyVolume;
      heuristicSell += row.sellVolume;
    });
    if (heuristicBuy <= EPSILON || heuristicSell <= EPSILON) break;

    const buyScale = realBuyVolume / heuristicBuy;
    const sellScale = realSellVolume / heuristicSell;
    if (Math.abs(buyScale - 1) < 1e-6 && Math.abs(sellScale - 1) < 1e-6) break;

    rows.forEach((row) => {
      const rowVolume = row.buyVolume + row.sellVolume;
      if (rowVolume <= EPSILON) return;
      const scaledBuy = row.buyVolume * buyScale;
      const scaledSell = row.sellVolume * sellScale;
      const scaledTotal = scaledBuy + scaledSell;
      if (scaledTotal <= EPSILON) return;
      row.buyVolume = (rowVolume * scaledBuy) / scaledTotal;
      row.sellVolume = rowVolume - row.buyVolume;
    });
  }
};

export const computeVolumeFootprint = (
  candle: FootprintCandle,
  previousCandle: FootprintCandle | undefined,
  requestedRowSize: number,
  options: VolumeFootprintOptions = {}
): VolumeFootprintData | null => {
  if (!Number.isFinite(candle.volume) || candle.volume <= 0) return null;
  if (![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) return null;

  const maxRows = Math.max(1, Math.round(options.maxRows ?? DEFAULT_MAX_ROWS));
  const { rows, rowSize } = createRows(candle, requestedRowSize, maxRows);
  const priceSpan = candle.high - candle.low;

  if (priceSpan <= EPSILON) {
    const rowIndex = clamp(Math.floor((candle.close - rows[0]!.priceLow) / rowSize), 0, rows.length - 1);
    const row = rows[rowIndex]!;
    const buyShare = estimateBuyShare(candle, previousCandle, candle.close);
    row.buyVolume = candle.volume * buyShare;
    row.sellVolume = candle.volume - row.buyVolume;
  } else {
    rows.forEach((row) => {
      const overlap = Math.max(0, Math.min(row.priceHigh, candle.high) - Math.max(row.priceLow, candle.low));
      if (overlap <= 0) return;
      const rowMid = (row.priceLow + row.priceHigh) / 2;
      const rowVolume = candle.volume * (overlap / priceSpan);
      const buyShare = estimateBuyShare(candle, previousCandle, rowMid);
      row.buyVolume = rowVolume * buyShare;
      row.sellVolume = rowVolume - row.buyVolume;
    });
  }

  // When the feed reports the candle's real aggressor buy volume, calibrate the
  // heuristic row split so buy/sell totals (and the delta) are exact.
  const realTakerBuy = candle.takerBuyVolume;
  if (
    realTakerBuy !== undefined &&
    Number.isFinite(realTakerBuy) &&
    realTakerBuy >= 0 &&
    realTakerBuy <= candle.volume
  ) {
    calibrateRowsToRealDelta(rows, realTakerBuy, candle.volume);
  }

  let totalVolume = 0;
  let buyVolume = 0;
  let sellVolume = 0;
  let maxBuyVolume = 0;
  let maxSellVolume = 0;
  let maxTotalVolume = 0;
  let pocIndex = 0;

  rows.forEach((row, index) => {
    row.totalVolume = row.buyVolume + row.sellVolume;
    row.delta = row.buyVolume - row.sellVolume;
    totalVolume += row.totalVolume;
    buyVolume += row.buyVolume;
    sellVolume += row.sellVolume;
    maxBuyVolume = Math.max(maxBuyVolume, row.buyVolume);
    maxSellVolume = Math.max(maxSellVolume, row.sellVolume);
    if (row.totalVolume > maxTotalVolume) {
      maxTotalVolume = row.totalVolume;
      pocIndex = index;
    }
  });

  if (maxTotalVolume <= 0) return null;

  const thresholdRatio = Math.max(1, (options.imbalancePercent ?? DEFAULT_IMBALANCE_PERCENT) / 100);
  rows.forEach((row, index) => {
    const rowBelow = rows[index - 1];
    const rowAbove = rows[index + 1];
    row.buyImbalance = rowBelow ? isImbalanced(row.buyVolume, rowBelow.sellVolume, thresholdRatio) : false;
    row.sellImbalance = rowAbove ? isImbalanced(row.sellVolume, rowAbove.buyVolume, thresholdRatio) : false;
  });

  let valueAreaLowIndex = pocIndex;
  let valueAreaHighIndex = pocIndex;
  let coveredVolume = rows[pocIndex]!.totalVolume;
  const valueAreaTarget = totalVolume * clamp((options.valueAreaPercent ?? DEFAULT_VALUE_AREA_PERCENT) / 100, 0.1, 1);

  while (coveredVolume < valueAreaTarget && (valueAreaLowIndex > 0 || valueAreaHighIndex < rows.length - 1)) {
    const lowerRow = valueAreaLowIndex > 0 ? rows[valueAreaLowIndex - 1] : null;
    const upperRow = valueAreaHighIndex < rows.length - 1 ? rows[valueAreaHighIndex + 1] : null;
    const lowerTotal = lowerRow?.totalVolume ?? -1;
    const upperTotal = upperRow?.totalVolume ?? -1;

    if (upperRow && upperTotal >= lowerTotal) {
      valueAreaHighIndex += 1;
      coveredVolume += upperTotal;
    } else if (lowerRow) {
      valueAreaLowIndex -= 1;
      coveredVolume += lowerTotal;
    } else {
      break;
    }
  }

  return {
    rows,
    rowSize,
    totalVolume,
    buyVolume,
    sellVolume,
    delta: buyVolume - sellVolume,
    pocIndex,
    valueAreaLowIndex,
    valueAreaHighIndex,
    maxBuyVolume,
    maxSellVolume,
    maxTotalVolume,
  };
};
