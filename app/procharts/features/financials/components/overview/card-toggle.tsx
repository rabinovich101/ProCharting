'use client';

import { useState } from 'react';

import {
  CARD_PERIOD_OPTIONS,
  listCardPeriods,
  resolveCardPeriod,
} from '@/features/financials/lib/overview/overview-layout';
import type { FinancialsPeriodMode, PeriodModels } from '@/features/financials/types';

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

/**
 * The card-level Annual | Quarterly: two quiet buttons, the committed one filled (.fin-toggle).
 * Each button holds a hidden bold copy of its label, as TradingView's do, so a button is always
 * the committed label's width and neither moves when the committed one changes.
 */
export function CardToggle({ value, availablePeriods, onPeriodChange }: CardToggleProps) {
  return (
    <div className="fin-toggle" role="group" aria-label="Period">
      {CARD_PERIOD_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className="fin-toggle-btn"
          aria-pressed={option.value === value}
          disabled={!availablePeriods.includes(option.value)}
          onClick={() => onPeriodChange(option.value)}
        >
          {option.label}
          <span className="fin-toggle-sizer" aria-hidden="true">
            {option.label}
          </span>
        </button>
      ))}
    </div>
  );
}
