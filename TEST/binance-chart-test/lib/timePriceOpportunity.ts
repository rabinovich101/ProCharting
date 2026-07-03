export type TpoProfilePeriod = 'day' | 'month' | 'year';

export interface TimePriceOpportunityCandle {
  sourceIndex: number;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TimePriceOpportunityRow {
  priceLow: number;
  priceHigh: number;
  letters: string[];
  blockIndices: number[];
  tpoCount: number;
  isSinglePrint: boolean;
}

export interface TimePriceOpportunityProfile {
  key: string;
  period: TpoProfilePeriod;
  sourceStartIndex: number;
  sourceEndIndex: number;
  startTime: number;
  endTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  rowSize: number;
  rows: TimePriceOpportunityRow[];
  pocIndex: number;
  valueAreaLowIndex: number;
  valueAreaHighIndex: number;
  midpointPrice: number;
  initialBalanceHigh: number;
  initialBalanceLow: number;
  hasPoorHigh: boolean;
  hasPoorLow: boolean;
  totalTpo: number;
  maxTpoCount: number;
  tpoAbovePoc: number;
  tpoBelowPoc: number;
}

interface TimePriceOpportunityOptions {
  period?: TpoProfilePeriod;
  valueAreaPercent?: number;
  initialBalanceBlockCount?: number;
  maxRows?: number;
}

const DEFAULT_VALUE_AREA_PERCENT = 70;
const DEFAULT_INITIAL_BALANCE_BLOCKS = 2;
const DEFAULT_MAX_ROWS = 88;
const EPSILON = 1e-9;
const LETTER_SEQUENCE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const getBlockLetter = (blockIndex: number) => LETTER_SEQUENCE[blockIndex % LETTER_SEQUENCE.length] ?? 'A';

export const getTimePriceOpportunityPeriod = (timeframe: string): TpoProfilePeriod => {
  if (timeframe === '1d') return 'month';
  if (timeframe === '1w' || timeframe === '1M') return 'year';
  return 'day';
};

const getProfileKey = (time: number, period: TpoProfilePeriod) => {
  const date = new Date(time);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');

  if (period === 'year') return `${year}`;
  if (period === 'month') return `${year}-${month}`;
  return `${year}-${month}-${day}`;
};

const createRows = (
  low: number,
  high: number,
  requestedRowSize: number,
  maxRows: number
): { rows: TimePriceOpportunityRow[]; rowSize: number } => {
  let rowSize = Math.max(Math.abs(requestedRowSize), EPSILON);
  let priceLow = Math.floor(low / rowSize) * rowSize;
  let priceHigh = Math.ceil(high / rowSize) * rowSize;

  if (priceHigh <= priceLow) priceHigh = priceLow + rowSize;

  let rowCount = Math.max(1, Math.ceil((priceHigh - priceLow) / rowSize));

  if (rowCount > maxRows) {
    const factor = Math.ceil(rowCount / maxRows);
    rowSize *= factor;
    priceLow = Math.floor(low / rowSize) * rowSize;
    priceHigh = Math.ceil(high / rowSize) * rowSize;
    if (priceHigh <= priceLow) priceHigh = priceLow + rowSize;
    rowCount = Math.max(1, Math.ceil((priceHigh - priceLow) / rowSize));
  }

  const rows = Array.from({ length: rowCount }, (_, index) => ({
    priceLow: priceLow + rowSize * index,
    priceHigh: priceLow + rowSize * (index + 1),
    letters: [],
    blockIndices: [],
    tpoCount: 0,
    isSinglePrint: false,
  }));

  return { rows, rowSize };
};

const choosePocIndex = (rows: TimePriceOpportunityRow[]) => {
  const midIndex = (rows.length - 1) / 2;
  return rows.reduce((bestIndex, row, index) => {
    const best = rows[bestIndex]!;
    if (row.tpoCount > best.tpoCount) return index;
    if (row.tpoCount < best.tpoCount) return bestIndex;

    const distance = Math.abs(index - midIndex);
    const bestDistance = Math.abs(bestIndex - midIndex);
    if (distance < bestDistance) return index;
    if (distance > bestDistance) return bestIndex;
    return index > bestIndex ? index : bestIndex;
  }, 0);
};

const computeValueArea = (rows: TimePriceOpportunityRow[], pocIndex: number, valueAreaPercent: number) => {
  const totalTpo = rows.reduce((sum, row) => sum + row.tpoCount, 0);
  const target = totalTpo * clamp(valueAreaPercent / 100, 0.1, 1);
  let valueAreaLowIndex = pocIndex;
  let valueAreaHighIndex = pocIndex;
  let coveredTpo = rows[pocIndex]?.tpoCount ?? 0;

  while (coveredTpo < target && (valueAreaLowIndex > 0 || valueAreaHighIndex < rows.length - 1)) {
    const lowerIndex = valueAreaLowIndex > 0 ? valueAreaLowIndex - 1 : null;
    const upperIndex = valueAreaHighIndex < rows.length - 1 ? valueAreaHighIndex + 1 : null;
    const lowerCount = lowerIndex === null ? -1 : rows[lowerIndex]!.tpoCount;
    const upperCount = upperIndex === null ? -1 : rows[upperIndex]!.tpoCount;

    if (upperIndex !== null && lowerIndex !== null && upperCount === lowerCount) {
      const upperDistance = Math.abs(upperIndex - pocIndex);
      const lowerDistance = Math.abs(lowerIndex - pocIndex);

      if (upperDistance <= lowerDistance) {
        valueAreaHighIndex = upperIndex;
        coveredTpo += upperCount;
      } else {
        valueAreaLowIndex = lowerIndex;
        coveredTpo += lowerCount;
      }
    } else if (upperIndex !== null && upperCount > lowerCount) {
      valueAreaHighIndex = upperIndex;
      coveredTpo += upperCount;
    } else if (lowerIndex !== null) {
      valueAreaLowIndex = lowerIndex;
      coveredTpo += lowerCount;
    } else {
      break;
    }
  }

  return { valueAreaLowIndex, valueAreaHighIndex, totalTpo };
};

const createProfile = (
  key: string,
  period: TpoProfilePeriod,
  candles: TimePriceOpportunityCandle[],
  requestedRowSize: number,
  options: Required<Pick<TimePriceOpportunityOptions, 'valueAreaPercent' | 'initialBalanceBlockCount' | 'maxRows'>>
): TimePriceOpportunityProfile | null => {
  if (candles.length === 0) return null;

  const low = Math.min(...candles.map((candle) => candle.low));
  const high = Math.max(...candles.map((candle) => candle.high));

  if (![low, high].every(Number.isFinite)) return null;

  const { rows, rowSize } = createRows(low, high, requestedRowSize, options.maxRows);

  candles.forEach((candle, blockIndex) => {
    if (![candle.high, candle.low].every(Number.isFinite)) return;

    const startIndex = clamp(Math.floor((candle.low - rows[0]!.priceLow) / rowSize), 0, rows.length - 1);
    const endIndex = clamp(Math.floor((candle.high - rows[0]!.priceLow) / rowSize), 0, rows.length - 1);
    const letter = getBlockLetter(blockIndex);

    for (let rowIndex = startIndex; rowIndex <= endIndex; rowIndex += 1) {
      const row = rows[rowIndex]!;
      row.letters.push(letter);
      row.blockIndices.push(blockIndex);
      row.tpoCount += 1;
    }
  });

  rows.forEach((row) => {
    row.isSinglePrint = row.tpoCount === 1;
  });

  const pocIndex = choosePocIndex(rows);
  const { valueAreaLowIndex, valueAreaHighIndex, totalTpo } = computeValueArea(
    rows,
    pocIndex,
    options.valueAreaPercent
  );
  const initialBalanceCandles = candles.slice(0, Math.max(1, options.initialBalanceBlockCount));
  const initialBalanceHigh = Math.max(...initialBalanceCandles.map((candle) => candle.high));
  const initialBalanceLow = Math.min(...initialBalanceCandles.map((candle) => candle.low));
  const tpoAbovePoc = rows.slice(pocIndex + 1).reduce((sum, row) => sum + row.tpoCount, 0);
  const tpoBelowPoc = rows.slice(0, pocIndex).reduce((sum, row) => sum + row.tpoCount, 0);

  return {
    key,
    period,
    sourceStartIndex: candles[0]!.sourceIndex,
    sourceEndIndex: candles[candles.length - 1]!.sourceIndex,
    startTime: candles[0]!.time,
    endTime: candles[candles.length - 1]!.time,
    open: candles[0]!.open,
    high,
    low,
    close: candles[candles.length - 1]!.close,
    rowSize,
    rows,
    pocIndex,
    valueAreaLowIndex,
    valueAreaHighIndex,
    midpointPrice: (high + low) / 2,
    initialBalanceHigh,
    initialBalanceLow,
    hasPoorHigh: (rows[rows.length - 1]?.tpoCount ?? 0) >= 2,
    hasPoorLow: (rows[0]?.tpoCount ?? 0) >= 2,
    totalTpo,
    maxTpoCount: Math.max(...rows.map((row) => row.tpoCount)),
    tpoAbovePoc,
    tpoBelowPoc,
  };
};

export const computeTimePriceOpportunityProfiles = (
  candles: TimePriceOpportunityCandle[],
  requestedRowSize: number,
  options: TimePriceOpportunityOptions = {}
): TimePriceOpportunityProfile[] => {
  if (candles.length === 0) return [];

  const period = options.period ?? 'day';
  const normalizedOptions = {
    valueAreaPercent: options.valueAreaPercent ?? DEFAULT_VALUE_AREA_PERCENT,
    initialBalanceBlockCount: options.initialBalanceBlockCount ?? DEFAULT_INITIAL_BALANCE_BLOCKS,
    maxRows: Math.max(1, Math.round(options.maxRows ?? DEFAULT_MAX_ROWS)),
  };
  const groupedCandles: TimePriceOpportunityCandle[][] = [];
  let activeKey = '';

  candles.forEach((candle) => {
    const key = getProfileKey(candle.time, period);
    const activeGroup = groupedCandles[groupedCandles.length - 1];

    if (!activeGroup || key !== activeKey) {
      groupedCandles.push([candle]);
      activeKey = key;
      return;
    }

    activeGroup.push(candle);
  });

  return groupedCandles
    .map((group) => createProfile(getProfileKey(group[0]!.time, period), period, group, requestedRowSize, normalizedOptions))
    .filter((profile): profile is TimePriceOpportunityProfile => profile !== null);
};
