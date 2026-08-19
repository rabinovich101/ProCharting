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
