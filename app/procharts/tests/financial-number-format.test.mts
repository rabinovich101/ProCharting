import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  MINUS_SIGN,
  NARROW_NO_BREAK_SPACE,
  NO_VALUE,
  formatCalendarDate,
  formatCompactCount,
  formatCompactFigure,
  formatEpochDate,
  formatFiscalPeriodName,
  formatMultiple,
  formatPayoutAmount,
  formatPercentFigure,
  formatPerShareFigure,
  formatSignedPercent,
} from '../lib/financial-number-format.ts';
import * as financialNumberFormat from '../lib/financial-number-format.ts';
import { formatWbCompact } from '../features/chart/lib/widgetbar-format.ts';
import { DECIMAL_TIES } from './fixtures/decimal-ties.mts';

// Strings are the AAOI income statement in design/gallery/components/financials-statements.html.
const NNBSP = NARROW_NO_BREAK_SPACE;
const MINUS = MINUS_SIGN;

/** The widget bar's compact formatter as it was before the lift, kept to pin its output. */
const legacyWbCompact = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)} T`;
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)} B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)} M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(2)} K`;
  return `${sign}${abs.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
};

describe('formatCompactFigure in statement mode', () => {
  const statement = (value: number | null) => formatCompactFigure(value, { fixedSmallFigures: true });

  test('prints magnitudes with a narrow no-break space and two decimals', () => {
    assert.equal(statement(189_900_000), `189.90${NNBSP}M`);
    assert.equal(statement(455_715_000), `455.71${NNBSP}M`);
    assert.equal(statement(990_000), `990.00${NNBSP}K`);
    assert.equal(statement(26_560_000_000), `26.56${NNBSP}B`);
    assert.equal(statement(1_250_000_000_000), `1.25${NNBSP}T`);
  });

  test('signs a negative figure with U+2212', () => {
    assert.equal(statement(-129_870_000), `${MINUS}129.87${NNBSP}M`);
    assert.equal(statement(-375_000), `${MINUS}375.00${NNBSP}K`);
    assert.equal(statement(-2_000), `${MINUS}2.00${NNBSP}K`);
    assert.equal(statement(-1).includes('-'), false);
  });

  test('keeps two decimals under 1,000 and prints zero unsigned', () => {
    assert.equal(statement(0), '0.00');
    assert.equal(statement(-0.001), '0.00');
    assert.equal(statement(12.5), '12.50');
    assert.equal(statement(-999.99), `${MINUS}999.99`);
  });

  test('a figure that rounds up to 1,000 of a scale prints on the next scale', () => {
    assert.equal(statement(999_999), `1.00${NNBSP}M`);
    assert.equal(statement(-999_996_000), `${MINUS}1.00${NNBSP}B`);
    assert.equal(statement(999.996), `1.00${NNBSP}K`);
    assert.equal(statement(999_994), `999.99${NNBSP}K`);
    // The widget bar shares the scaled path.
    assert.equal(formatWbCompact(999_999), `1.00${NNBSP}M`);
  });

  test('prints the em dash for a missing value', () => {
    assert.equal(statement(null), NO_VALUE);
    assert.equal(formatCompactFigure(Number.NaN), NO_VALUE);
    assert.equal(formatCompactFigure(Number.POSITIVE_INFINITY), NO_VALUE);
  });
});

describe('formatWbCompact after the lift', () => {
  test('is byte-identical to the widget bar formatter it replaced', () => {
    const values = [
      null,
      undefined,
      Number.NaN,
      0,
      -0,
      0.004,
      -0.004,
      1,
      12.5,
      -12.345,
      999.994,
      999.995,
      1_000,
      -1_000,
      88_330_000,
      -4_300_000_000,
      7_120_000_000_000,
    ];
    for (const value of values) {
      assert.equal(formatWbCompact(value), legacyWbCompact(value), `value ${String(value)}`);
    }
  });
});

// TradingView's symbol pages, 2026-10-11: AAPL Employees (FY) "166 K" and shareholders
// "22.43 K"; INTC employees "121.1 K" … "85.1 K" and shareholders "87 K".
describe('formatCompactCount', () => {
  test("drops a scaled count's trailing zeros, as TradingView prints employees", () => {
    assert.equal(formatCompactCount(166_000), `166${NNBSP}K`);
    assert.equal(formatCompactCount(121_100), `121.1${NNBSP}K`);
    assert.equal(formatCompactCount(87_000), `87${NNBSP}K`);
    assert.equal(formatCompactCount(100_000), `100${NNBSP}K`);
    assert.equal(formatCompactCount(1_000), `1${NNBSP}K`);
    assert.equal(formatCompactCount(22_429), `22.43${NNBSP}K`);
    assert.equal(formatCompactCount(4_691), `4.69${NNBSP}K`);
    assert.equal(formatCompactCount(1_200_000_000), `1.2${NNBSP}B`);
    // 999,999 rounds to "1000.00 K", which prints on the next scale.
    assert.equal(formatCompactCount(999_999), `1${NNBSP}M`);
  });

  test('prints a count under 1,000 as it is and a missing one as the em dash', () => {
    assert.equal(formatCompactCount(58), '58');
    assert.equal(formatCompactCount(0), '0');
    assert.equal(formatCompactCount(null), NO_VALUE);
    assert.equal(formatCompactCount(Number.NaN), NO_VALUE);
  });

  test('leaves the shared compact figure, and so the widget bar, at two decimals', () => {
    assert.equal(formatCompactFigure(166_000), `166.00${NNBSP}K`);
    assert.equal(formatWbCompact(166_000), `166.00${NNBSP}K`);
  });
});

describe('formatPerShareFigure', () => {
  test('prints two decimals with thousands separators', () => {
    assert.equal(formatPerShareFigure(0.69), '0.69');
    assert.equal(formatPerShareFigure(-4.5), `${MINUS}4.50`);
    assert.equal(formatPerShareFigure(1_250.364), '1,250.36');
    assert.equal(formatPerShareFigure(-0.001), '0.00');
    assert.equal(formatPerShareFigure(null), NO_VALUE);
  });
});

describe('formatSignedPercent', () => {
  test('signs both directions and groups thousands', () => {
    assert.equal(formatSignedPercent(45.58), '+45.58%');
    assert.equal(formatSignedPercent(-30.04), `${MINUS}30.04%`);
    assert.equal(formatSignedPercent(-2_977.77), `${MINUS}2,977.77%`);
  });

  test('prints a change that rounds to zero unsigned', () => {
    assert.equal(formatSignedPercent(0), '0.00%');
    assert.equal(formatSignedPercent(-0.004), '0.00%');
    assert.equal(formatSignedPercent(0.004), '0.00%');
  });

  test('prints the em dash for a missing value', () => {
    assert.equal(formatSignedPercent(null), NO_VALUE);
    assert.equal(formatSignedPercent(Number.NaN), NO_VALUE);
  });
});

describe('formatMultiple', () => {
  test('prints two decimals and an x, as the Overview ratios do', () => {
    assert.equal(formatMultiple(16.7712), '16.77x');
    assert.equal(formatMultiple(6.15), '6.15x');
    assert.equal(formatMultiple(38.5909002327), '38.59x');
    assert.equal(formatMultiple(3_130.4), '3,130.40x');
    assert.equal(formatMultiple(-1.25), `${MINUS}1.25x`);
    assert.equal(formatMultiple(-0.001), '0.00x');
    assert.equal(formatMultiple(null), NO_VALUE);
    assert.equal(formatMultiple(Number.NaN), NO_VALUE);
  });
});

describe('formatPercentFigure', () => {
  test('prints shares and margins unsigned when positive', () => {
    assert.equal(formatPercentFigure(94.8522), '94.85%');
    assert.equal(formatPercentFigure(5.1478), '5.15%');
    assert.equal(formatPercentFigure(-8.3886), `${MINUS}8.39%`);
    assert.equal(formatPercentFigure(0.32083), '0.32%');
    assert.equal(formatPercentFigure(1_234.5), '1,234.50%');
  });

  test('takes a decimals option and prints a value that rounds to zero unsigned', () => {
    assert.equal(formatPercentFigure(-8.39, { decimals: 0 }), `${MINUS}8%`);
    assert.equal(formatPercentFigure(-0.004), '0.00%');
    assert.equal(formatPercentFigure(-0.4, { decimals: 0 }), '0%');
    assert.equal(formatPercentFigure(null), NO_VALUE);
    assert.equal(formatPercentFigure(Number.POSITIVE_INFINITY), NO_VALUE);
  });
});

describe('formatCalendarDate and formatEpochDate', () => {
  test('read an ISO date from the string, with no time zone', () => {
    assert.equal(formatCalendarDate('2026-10-09'), 'Oct 9, 2026');
    assert.equal(formatCalendarDate('2026-01-31'), 'Jan 31, 2026');
    assert.equal(formatCalendarDate('not a date'), NO_VALUE);
  });

  test('print an epoch instant as its UTC calendar date', () => {
    assert.equal(formatEpochDate(Date.UTC(2026, 7, 13)), 'Aug 13, 2026');
    // 23:30 UTC is already the next day east of UTC; the UTC date is what prints.
    assert.equal(formatEpochDate(Date.UTC(2026, 7, 10, 23, 30)), 'Aug 10, 2026');
    assert.equal(formatEpochDate(Number.NaN), NO_VALUE);
  });
});

describe('formatPayoutAmount', () => {
  test('prints three decimals after stripping float noise', () => {
    assert.equal(formatPayoutAmount(0.270000011), '0.270');
    assert.equal(formatPayoutAmount(0.25), '0.250');
    assert.equal(formatPayoutAmount(0.98), '0.980');
    assert.equal(formatPayoutAmount(1.0425), '1.043');
    assert.equal(formatPayoutAmount(12.5), '12.500');
  });

  test('rounds a stored half up, as written, not as the binary float sits below it', () => {
    // 0.2465 is 0.24649999… in binary: `toFixed(3)` gives "0.246".
    assert.equal(formatPayoutAmount(0.2465), '0.247');
  });

  test('prints U+2212, no sign on a value that rounds to zero, and — when not finite', () => {
    assert.equal(formatPayoutAmount(-0.27), `${MINUS}0.270`);
    assert.equal(formatPayoutAmount(-0.0000001), '0.000');
    assert.equal(formatPayoutAmount(0), '0.000');
    assert.equal(formatPayoutAmount(Number.NaN), NO_VALUE);
  });
});

describe('decimal ties', () => {
  // financial-number-format-half-even.test.mts runs the same cases on a half-even Intl (Hermes).
  test('round half up on the decimal as written', () => {
    for (const [value, print, expected] of DECIMAL_TIES) {
      assert.equal(print(financialNumberFormat), expected, `value ${value}`);
    }
  });
});

describe('formatFiscalPeriodName', () => {
  test('names a quarter or a half before its year and keeps a fiscal year', () => {
    assert.equal(formatFiscalPeriodName('2026-Q3'), 'Q3 2026');
    assert.equal(formatFiscalPeriodName('2026-H1'), 'H1 2026');
    assert.equal(formatFiscalPeriodName('2025'), '2025');
  });

  test('prints an unknown label as it is', () => {
    assert.equal(formatFiscalPeriodName('2026-Q5'), '2026-Q5');
    assert.equal(formatFiscalPeriodName('FY2025'), 'FY2025');
  });
});
