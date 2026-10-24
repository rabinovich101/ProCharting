'use client';

import { useState, type ComponentProps } from 'react';

type NumberInputProps = Omit<
  ComponentProps<'input'>,
  'type' | 'value' | 'defaultValue' | 'onChange'
> & {
  /** The applied value. NaN shows an empty field. */
  value: number;
  /** Applies a typed number: each accepted keystroke, and the clamped value when an edit ends. */
  onValueChange: (value: number) => void;
  /** Which typed numbers apply while typing. Without it every finite number applies. */
  isValueAccepted?: (value: number) => boolean;
  /**
   * Applied as soon as the field holds no number (cleared, or half-typed like '-'), for a field
   * where empty means something (NaN: no value yet, 0: Auto). Without it such a field applies
   * nothing and shows the applied value again when the edit ends.
   */
  emptyValue?: number;
};

/** The typed text as a number, or null while it is empty or not a number yet ('-', '1e'). */
const readTypedNumber = (text: string): number | null => {
  if (text.trim() === '') return null;
  const typed = Number(text);
  return Number.isFinite(typed) ? typed : null;
};

const readBound = (bound: number | string | undefined, fallback: number): number => {
  const value = Number(bound);
  return bound === undefined || bound === '' || Number.isNaN(value) ? fallback : value;
};

/**
 * The app's one number field (DESIGN.md `number-input`). While focused it shows exactly what is
 * typed, so deleting every digit leaves it empty instead of snapping to a value, and a lone minus
 * stays. Blur or Enter ends the edit: a typed number that was not accepted applies clamped to
 * `min`/`max` when the clamped value is accepted, and anything else shows the applied value
 * again. globals.css hides the native spinner arrows of every number input.
 */
export function NumberInput({
  value,
  onValueChange,
  isValueAccepted,
  emptyValue,
  min,
  max,
  onBlur,
  onKeyDown,
  ...inputProps
}: NumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const isAccepted = (typed: number) => isValueAccepted?.(typed) ?? true;

  const endEdit = (text: string) => {
    setDraft(null);
    const typed = readTypedNumber(text);
    if (typed === null || isAccepted(typed)) return;
    const bounded = Math.min(
      Math.max(typed, readBound(min, -Infinity)),
      readBound(max, Infinity),
    );
    if (bounded !== typed && isAccepted(bounded)) onValueChange(bounded);
  };

  return (
    <input
      {...inputProps}
      type="number"
      min={min}
      max={max}
      value={draft ?? (Number.isFinite(value) ? String(value) : '')}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const typed = readTypedNumber(text);
        if (typed !== null) {
          if (isAccepted(typed)) onValueChange(typed);
        } else if (emptyValue !== undefined) {
          onValueChange(emptyValue);
        }
      }}
      onBlur={(event) => {
        endEdit(event.target.value);
        onBlur?.(event);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') endEdit(event.currentTarget.value);
        onKeyDown?.(event);
      }}
    />
  );
}
