'use client';

import type { FinancialsPeriodMode } from '@/features/financials/types';

const PERIOD_OPTIONS: ReadonlyArray<{ value: FinancialsPeriodMode; label: string }> = [
  { value: 'annual', label: 'Annual' },
  { value: 'quarterly', label: 'Quarterly' },
];

interface PeriodToggleProps {
  value: FinancialsPeriodMode;
  /** Modes the answer has columns for; the other button is disabled. */
  availablePeriods: readonly FinancialsPeriodMode[];
  onPeriodChange: (period: FinancialsPeriodMode) => void;
}

/** The statement table's Annual | Quarterly segment: a track with a raised thumb, 88 × 28 buttons. */
export function PeriodToggle({ value, availablePeriods, onPeriodChange }: PeriodToggleProps) {
  return (
    <div className="fin-segment" role="group" aria-label="Period">
      {PERIOD_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className="fin-segment-btn"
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
