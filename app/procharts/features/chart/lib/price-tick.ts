/** How long the whole number keeps the tick's colour; TradingView's own 500ms. */
export const PRICE_FLASH_MS = 500;

/** A printed price and which of its digits the last change moved (design/DESIGN.md § Price flash). */
export interface PriceTick {
  /** Grows by one with every change of the printed price. */
  id: number;
  value: number | null;
  text: string;
  /** `null` until the price has changed once. */
  direction: 'up' | 'down' | null;
  /** Index of the first character that differs from the previous text. */
  changedFrom: number;
}

export const createPriceTick = (value: number | null, text: string): PriceTick => ({
  id: 0,
  value,
  text,
  direction: null,
  changedFrom: text.length,
});

/** Returns `previous` itself when neither the value nor its text moved. */
export const nextPriceTick = (
  previous: PriceTick,
  value: number | null,
  text: string,
): PriceTick => {
  if (value === previous.value && text === previous.text) return previous;
  // A move below the printed precision shows nothing, so the last visible one keeps its colour.
  if (text === previous.text) return { ...previous, value };
  if (value === null || previous.value === null || value === previous.value) {
    return { ...createPriceTick(value, text), id: previous.id + 1 };
  }

  let changedFrom = 0;
  while (changedFrom < text.length && text[changedFrom] === previous.text[changedFrom]) {
    changedFrom += 1;
  }
  return {
    id: previous.id + 1,
    value,
    text,
    direction: value > previous.value ? 'up' : 'down',
    changedFrom,
  };
};
