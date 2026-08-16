export const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

// Math.min/max via spread blows the call stack once the array grows past the engine's
// argument limit (~65k), which a dense timeframe reaches from visible bars alone. Every
// min/max over a per-bar array must go through these instead.
export const minOf = (values: number[], fallback = Number.POSITIVE_INFINITY) => {
  let result = fallback;
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] < result) result = values[index];
  }
  return result;
};

export const maxOf = (values: number[], fallback = Number.NEGATIVE_INFINITY) => {
  let result = fallback;
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] > result) result = values[index];
  }
  return result;
};
