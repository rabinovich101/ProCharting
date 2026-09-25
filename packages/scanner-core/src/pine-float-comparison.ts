/**
 * Pine rounds comparison operands to nine fractional digits, not intermediate arithmetic.
 * Decimal formatting avoids losing integer precision by scaling large prices by 1e9.
 * https://www.tradingview.com/pine-script-docs/language/type-system/#float
 */
const roundPineOperand = (value: number): number => Number(value.toFixed(9));

export const isPineEqual = (left: number, right: number): boolean =>
  roundPineOperand(left) === roundPineOperand(right);

export const isPineLess = (left: number, right: number): boolean =>
  roundPineOperand(left) < roundPineOperand(right);

export const isPineAtMost = (left: number, right: number): boolean =>
  roundPineOperand(left) <= roundPineOperand(right);

export const isPineGreater = (left: number, right: number): boolean =>
  roundPineOperand(left) > roundPineOperand(right);

export const isPineAtLeast = (left: number, right: number): boolean =>
  roundPineOperand(left) >= roundPineOperand(right);
