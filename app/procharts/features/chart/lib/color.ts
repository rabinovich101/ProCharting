import { clamp } from '@/features/chart/lib/math';

export const COLOR_INPUT_FALLBACK = '#2962ff';

export const colorToInputValue = (color: string | undefined, fallback = COLOR_INPUT_FALLBACK) => {
  if (!color) return fallback;

  const hex = color.trim();
  const shortHexMatch = hex.match(/^#([0-9a-f]{3})$/i);
  if (shortHexMatch) {
    return `#${shortHexMatch[1]
      .split('')
      .map((char) => `${char}${char}`)
      .join('')}`;
  }

  if (/^#[0-9a-f]{6}$/i.test(hex)) return hex;

  const rgbMatch = hex.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
  if (!rgbMatch) return fallback;

  const [, r, g, b] = rgbMatch;
  return `#${[r, g, b]
    .map((channel) => clamp(Number(channel), 0, 255).toString(16).padStart(2, '0'))
    .join('')}`;
};

export const hexToRgba = (hex: string, alpha: number) => {
  const input = colorToInputValue(hex);
  const red = parseInt(input.slice(1, 3), 16);
  const green = parseInt(input.slice(3, 5), 16);
  const blue = parseInt(input.slice(5, 7), 16);

  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
};
