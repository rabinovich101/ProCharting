'use client';

import { useState } from 'react';

import type { FinancialsPeriodMode, PeriodModels } from '@/features/financials/types';

const PERIOD_OPTIONS: ReadonlyArray<{ value: FinancialsPeriodMode; label: string }> = [
  { value: 'annual', label: 'Annual' },
  { value: 'quarterly', label: 'Quarterly' },
];

/** The modes a card has a model for, Annual first. */
export const listCardPeriods = (models: PeriodModels<unknown> | null): FinancialsPeriodMode[] =>
  models === null
    ? []
    : PERIOD_OPTIONS.flatMap(({ value }) => (models[value] !== null ? [value] : []));

/** The selected mode while the card has it, else its first mode (a quarterly-only card). */
export const resolveCardPeriod = (
  selected: FinancialsPeriodMode,
  availablePeriods: readonly FinancialsPeriodMode[],
): FinancialsPeriodMode =>
  availablePeriods.includes(selected) ? selected : (availablePeriods[0] ?? selected);

/** One card's period, kept per card: Annual by default, Quarterly for the Earnings cards (tv-08). */
export function useCardPeriod<Model>(
  models: PeriodModels<Model> | null,
  defaultPeriod: FinancialsPeriodMode = 'annual',
) {
  const [selectedPeriod, setSelectedPeriod] = useState<FinancialsPeriodMode>(defaultPeriod);
  const availablePeriods = listCardPeriods(models);
  const period = resolveCardPeriod(selectedPeriod, availablePeriods);
  return {
    period,
    availablePeriods,
    model: models?.[period] ?? null,
    handlePeriodChange: setSelectedPeriod,
  };
}

interface CardToggleProps {
  value: FinancialsPeriodMode;
  /** Modes with data; the other button is disabled. */
  availablePeriods: readonly FinancialsPeriodMode[];
  onPeriodChange: (period: FinancialsPeriodMode) => void;
}

/** The card-level Annual | Quarterly: two quiet buttons, the committed one filled (.fin-toggle). */
export function CardToggle({ value, availablePeriods, onPeriodChange }: CardToggleProps) {
  return (
    <div className="fin-toggle" role="group" aria-label="Period">
      {PERIOD_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className="fin-toggle-btn"
          aria-pressed={option.value === value}
          disabled={!availablePeriods.includes(option.value)}
          onClick={() => onPeriodChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
