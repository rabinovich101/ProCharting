import type { PriceScaleMode } from '@/features/chart/types/rendering';

export const PRICE_SCALE_MODE_OPTIONS: ReadonlyArray<{
  value: PriceScaleMode;
  label: string;
  shortcut?: string;
}> = [
  { value: 'regular', label: 'Regular' },
  { value: 'percent', label: 'Percent', shortcut: 'Alt + P' },
  { value: 'indexed-to-100', label: 'Indexed to 100' },
  { value: 'logarithmic', label: 'Logarithmic', shortcut: 'Alt + L' },
];

/**
 * The last-price line's thickness ladder, in CSS pixels — TradingView's own four steps.
 * Shared by the settings dialog (which offers them) and the layout normaliser (which
 * clamps a persisted value to them), so the two can never drift apart.
 */
export const LAST_PRICE_LINE_WIDTHS: readonly number[] = [1, 2, 3, 4];
