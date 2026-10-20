import type * as FinancialNumberFormat from '../../lib/financial-number-format.ts';

// Type-only import: the half-even suite must load the formatter after it swaps Intl, so this file
// writes U+2212 and U+202F itself instead of importing MINUS_SIGN and NARROW_NO_BREAK_SPACE.
const MINUS = '−';
const NNBSP = ' ';

type DecimalTie = readonly [
  value: number,
  print: (format: typeof FinancialNumberFormat) => string,
  expected: string,
];

/**
 * Decimal ties and their neighbours, with the strings the website printed on V8 before the
 * formatter rounded in JS (2026-10-20). Hermes's Intl rounds the same ties to even: "0.246",
 * "1.000", "1.12", "12.34", "0.12".
 */
export const DECIMAL_TIES: ReadonlyArray<DecimalTie> = [
  [0.2465, (format) => format.formatPayoutAmount(0.2465), '0.247'],
  [1.0005, (format) => format.formatPayoutAmount(1.0005), '1.001'],
  [0.2464999999, (format) => format.formatPayoutAmount(0.2464999999), '0.247'],
  [-1.0005, (format) => format.formatPayoutAmount(-1.0005), `${MINUS}1.001`],
  [1.125, (format) => format.formatPerShareFigure(1.125), '1.13'],
  // 2.675 and 1.005 sit below the tie in binary; the written decimal rounds up.
  [2.675, (format) => format.formatPerShareFigure(2.675), '2.68'],
  [1.005, (format) => format.formatPerShareFigure(1.005), '1.01'],
  [-1.125, (format) => format.formatPerShareFigure(-1.125), `${MINUS}1.13`],
  // Seventeen digits: "…21.497" is read as written, not as a tie.
  [
    421871691942.21497,
    (format) => format.formatPerShareFigure(421871691942.21497),
    '421,871,691,942.21',
  ],
  [12.345, (format) => format.formatCompactFigure(12.345, { fixedSmallFigures: true }), '12.35'],
  [0.125, (format) => format.formatCompactFigure(0.125, { fixedSmallFigures: true }), '0.13'],
  [
    -0.125,
    (format) => format.formatCompactFigure(-0.125, { fixedSmallFigures: true }),
    `${MINUS}0.13`,
  ],
  [
    999.995,
    (format) => format.formatCompactFigure(999.995, { fixedSmallFigures: true }),
    `1.00${NNBSP}K`,
  ],
  [12.345, (format) => format.formatCompactFigure(12.345), '12.35'],
  [0.125, (format) => format.formatCompactFigure(0.125), '0.13'],
  [999.995, (format) => format.formatCompactFigure(999.995), '1,000'],
  [1.125, (format) => format.formatSignedPercent(1.125), '+1.13%'],
  [-0.005, (format) => format.formatSignedPercent(-0.005), `${MINUS}0.01%`],
  [1.125, (format) => format.formatMultiple(1.125), '1.13x'],
  [1_234.565, (format) => format.formatPercentFigure(1_234.565), '1,234.57%'],
  [0.5, (format) => format.formatPercentFigure(0.5, { decimals: 0 }), '1%'],
  [2.5, (format) => format.formatPercentFigure(2.5, { decimals: 0 }), '3%'],
  [-0.5, (format) => format.formatPercentFigure(-0.5, { decimals: 0 }), `${MINUS}1%`],
];
