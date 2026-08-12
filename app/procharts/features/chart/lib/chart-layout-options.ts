export type LayoutSyncKey = 'symbol' | 'interval' | 'crosshair' | 'time' | 'dateRange';

export interface LayoutCellSpec {
  column: string;
  row: string;
}

export interface ChartLayoutOption {
  id: string;
  count: number;
  label: string;
  columns: number;
  rows: number;
  cells: LayoutCellSpec[];
  templateColumns: string;
  templateRows: string;
}

export interface ChartLayoutGroup {
  count: number;
  options: ChartLayoutOption[];
}

const layoutCell = (column: number, row: number, columnSpan = 1, rowSpan = 1): LayoutCellSpec => ({
  column: `${column} / span ${columnSpan}`,
  row: `${row} / span ${rowSpan}`,
});

const gridLayoutCells = (columns: number, rows: number, count = columns * rows): LayoutCellSpec[] =>
  Array.from({ length: Math.min(count, columns * rows) }, (_, index) =>
    layoutCell((index % columns) + 1, Math.floor(index / columns) + 1),
  );

const createLayoutOption = (
  id: string,
  count: number,
  label: string,
  columns: number,
  rows: number,
  cells: LayoutCellSpec[] = gridLayoutCells(columns, rows, count),
  templateColumns = `repeat(${columns}, minmax(0, 1fr))`,
  templateRows = `repeat(${rows}, minmax(0, 1fr))`,
): ChartLayoutOption => ({
  id,
  count,
  label,
  columns,
  rows,
  cells,
  templateColumns,
  templateRows,
});

const gcdOf = (a: number, b: number): number => (b === 0 ? a : gcdOf(b, a % b));
const lcmOf = (a: number, b: number): number => (a * b) / gcdOf(a, b);

const stackedRowsOption = (
  id: string,
  count: number,
  label: string,
  rowCounts: number[],
): ChartLayoutOption => {
  const columns = rowCounts.reduce((acc, value) => lcmOf(acc, value), 1);
  const cells: LayoutCellSpec[] = [];
  rowCounts.forEach((rowCount, rowIndex) => {
    const span = columns / rowCount;
    for (let index = 0; index < rowCount; index += 1) {
      cells.push(layoutCell(index * span + 1, rowIndex + 1, span, 1));
    }
  });
  return createLayoutOption(id, count, label, columns, rowCounts.length, cells);
};

const bigPlusStackOption = (
  id: string,
  count: number,
  label: string,
  stackCount: number,
  bigFirst: boolean,
): ChartLayoutOption => {
  const cells: LayoutCellSpec[] = bigFirst
    ? [
        layoutCell(1, 1, 1, stackCount),
        ...Array.from({ length: stackCount }, (_, index) => layoutCell(2, index + 1)),
      ]
    : [
        ...Array.from({ length: stackCount }, (_, index) => layoutCell(1, index + 1)),
        layoutCell(2, 1, 1, stackCount),
      ];
  return createLayoutOption(id, count, label, 2, stackCount, cells);
};

const fullColsPlusSplitOption = (
  id: string,
  count: number,
  label: string,
  fullCols: number,
  splitRows: number,
  splitFirst: boolean,
): ChartLayoutOption => {
  const columns = fullCols + 1;
  const cells: LayoutCellSpec[] = splitFirst
    ? [
        ...Array.from({ length: splitRows }, (_, row) => layoutCell(1, row + 1)),
        ...Array.from({ length: fullCols }, (_, column) => layoutCell(column + 2, 1, 1, splitRows)),
      ]
    : [
        ...Array.from({ length: fullCols }, (_, column) => layoutCell(column + 1, 1, 1, splitRows)),
        ...Array.from({ length: splitRows }, (_, row) => layoutCell(fullCols + 1, row + 1)),
      ];
  return createLayoutOption(id, count, label, columns, splitRows, cells);
};

export const LAYOUT_GROUPS: ChartLayoutGroup[] = [
  { count: 1, options: [createLayoutOption('1-single', 1, '1 chart', 1, 1)] },
  {
    count: 2,
    options: [
      createLayoutOption('2-vertical', 2, '2 charts vertical split', 2, 1),
      createLayoutOption('2-horizontal', 2, '2 charts horizontal split', 1, 2),
    ],
  },
  {
    count: 3,
    options: [
      createLayoutOption('3-columns', 3, '3 charts in columns', 3, 1),
      createLayoutOption('3-rows', 3, '3 charts in rows', 1, 3),
      bigPlusStackOption('3-left', 3, 'Large chart left, two right', 2, true),
      bigPlusStackOption('3-right', 3, 'Two left, large chart right', 2, false),
      stackedRowsOption('3-bottom', 3, 'Two top, large chart bottom', [2, 1]),
      stackedRowsOption('3-top', 3, 'Large chart top, two bottom', [1, 2]),
    ],
  },
  {
    count: 4,
    options: [
      createLayoutOption('4-grid', 4, '4 charts grid', 2, 2),
      createLayoutOption('4-rows', 4, '4 charts in rows', 1, 4),
      createLayoutOption('4-columns', 4, '4 charts in columns', 4, 1),
      bigPlusStackOption('4-left', 4, 'Large chart left, three right', 3, true),
      bigPlusStackOption('4-right', 4, 'Three left, large chart right', 3, false),
      stackedRowsOption('4-top', 4, 'Large chart top, three bottom', [1, 3]),
      stackedRowsOption('4-bottom', 4, 'Three top, large chart bottom', [3, 1]),
      fullColsPlusSplitOption(
        '4-cols-split-right',
        4,
        'Two columns, third split top and bottom',
        2,
        2,
        false,
      ),
      fullColsPlusSplitOption(
        '4-cols-split-left',
        4,
        'Split column, two columns right',
        2,
        2,
        true,
      ),
      stackedRowsOption('4-bottom-wide', 4, 'Two top, two wide bottom', [2, 1, 1]),
    ],
  },
  {
    count: 5,
    options: [
      stackedRowsOption('5-top', 5, 'Large chart top, four bottom', [1, 4]),
      createLayoutOption('5-columns', 5, '5 charts in columns', 5, 1),
      createLayoutOption('5-rows', 5, '5 charts in rows', 1, 5),
      bigPlusStackOption('5-left', 5, 'Large chart left, four right', 4, true),
      bigPlusStackOption('5-right', 5, 'Four left, large chart right', 4, false),
      stackedRowsOption('5-two-three', 5, 'Two top, three bottom', [2, 3]),
      stackedRowsOption('5-three-two', 5, 'Three top, two bottom', [3, 2]),
      stackedRowsOption('5-bottom', 5, 'Four top, large chart bottom', [4, 1]),
      fullColsPlusSplitOption(
        '5-cols-split-right',
        5,
        'Two columns, third split in three',
        2,
        3,
        false,
      ),
      fullColsPlusSplitOption(
        '5-cols-split-left',
        5,
        'Split column in three, two columns right',
        2,
        3,
        true,
      ),
    ],
  },
  {
    count: 6,
    options: [
      createLayoutOption('6-3x2', 6, '6 charts grid', 3, 2),
      createLayoutOption('6-columns', 6, '6 charts in columns', 6, 1),
      createLayoutOption('6-rows', 6, '6 charts in rows', 1, 6),
      createLayoutOption('6-2x3', 6, '6 charts tall grid', 2, 3),
      stackedRowsOption('6-two-four', 6, 'Two top, four bottom', [2, 4]),
      stackedRowsOption('6-four-two', 6, 'Four top, two bottom', [4, 2]),
    ],
  },
  {
    count: 7,
    options: [
      stackedRowsOption('7-four-three', 7, 'Four top, three bottom', [4, 3]),
      createLayoutOption('7-columns', 7, '7 charts in columns', 7, 1),
      bigPlusStackOption('7-left', 7, 'Large chart left, six right', 6, true),
    ],
  },
  {
    count: 8,
    options: [
      createLayoutOption('8-4x2', 8, '8 charts grid', 4, 2),
      createLayoutOption('8-2x4', 8, '8 charts tall grid', 2, 4),
      createLayoutOption('8-columns', 8, '8 charts in columns', 8, 1),
      createLayoutOption('8-rows', 8, '8 charts in rows', 1, 8),
    ],
  },
  {
    count: 9,
    options: [
      createLayoutOption('9-3x3', 9, '9 charts grid', 3, 3),
      stackedRowsOption('9-five-four', 9, 'Five top, four bottom', [5, 4]),
      createLayoutOption('9-columns', 9, '9 charts in columns', 9, 1),
      createLayoutOption('9-rows', 9, '9 charts in rows', 1, 9),
    ],
  },
  {
    count: 10,
    options: [
      createLayoutOption('10-5x2', 10, '10 charts grid', 5, 2),
      createLayoutOption('10-columns', 10, '10 charts in columns', 10, 1),
      createLayoutOption('10-rows', 10, '10 charts in rows', 1, 10),
    ],
  },
  {
    count: 12,
    options: [
      createLayoutOption('12-6x2', 12, '12 charts grid', 6, 2),
      createLayoutOption('12-3x4', 12, '12 charts tall grid', 3, 4),
      createLayoutOption('12-columns', 12, '12 charts in columns', 12, 1),
    ],
  },
  { count: 14, options: [createLayoutOption('14-7x2', 14, '14 charts grid', 7, 2)] },
  {
    count: 16,
    options: [
      createLayoutOption('16-8x2', 16, '16 charts grid', 8, 2),
      createLayoutOption('16-4x4', 16, '16 charts wide grid', 4, 4),
    ],
  },
];

export const ALL_LAYOUT_OPTIONS = LAYOUT_GROUPS.flatMap((group) => group.options);
export const MAX_DRAWING_STORAGE_PANE_COUNT = Math.max(
  ...ALL_LAYOUT_OPTIONS.map((option) => option.cells.length),
);
export const DEFAULT_LAYOUT_ID = '1-single';
export const getLayoutOptionById = (layoutId: string) =>
  ALL_LAYOUT_OPTIONS.find((option) => option.id === layoutId) ?? ALL_LAYOUT_OPTIONS[0]!;
