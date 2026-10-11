'use client';

import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import type { FinancialsTabId, KeyFact, KeyFactsModel } from '@/features/financials/types';

/** One slot of the facts grid: a TradingView fact, or a Phase 5 fact that is not available yet. */
export type KeyFactSlot = { kind: 'fact'; fact: KeyFact } | { kind: 'not-yet'; label: string };

/**
 * The Phase 5 facts (Wikidata, 10-K Item 1) at their places in TradingView's grid, so the grid
 * does not move when they land.
 */
const NOT_YET_FACTS: ReadonlyArray<{ label: string; index: number }> = [
  { label: 'Founded', index: 4 },
  { label: 'CEO', index: 6 },
  { label: 'Website', index: 7 },
];

const NOT_YET_COPY = 'Not available yet';

/**
 * TradingView's order: Market capitalization, Dividend yield (indicated), Price to earnings Ratio
 * (TTM), Basic EPS (TTM), Founded, Employees (FY), CEO, Website.
 */
export const listKeyFactSlots = (facts: readonly KeyFact[]): KeyFactSlot[] => {
  const slots: KeyFactSlot[] = facts.map((fact) => ({ kind: 'fact', fact }));
  for (const { label, index } of NOT_YET_FACTS) {
    slots.splice(Math.min(index, slots.length), 0, { kind: 'not-yet', label });
  }
  return slots;
};

/** "Price as of Oct 9, 2026": the settled close every price-dependent Overview figure uses. */
export function KeyFactsPriceMeta({ dateLabel }: { dateLabel: string }) {
  return (
    <span className="fin-meta">
      Price as of <span className="value">{dateLabel}</span>
    </span>
  );
}

function NotYetValue() {
  return (
    <div className="fin-fact-value">
      <span className="fin-unavailable">{NOT_YET_COPY}</span>
    </div>
  );
}

interface KeyFactsProps {
  model: KeyFactsModel;
  onTabSelect: (tab: FinancialsTabId) => void;
}

/**
 * The Key facts grid and About (financials-overview.html): a fact whose tab is built opens it
 * from its label; Founded, CEO, Website and About keep their label and slot with "Not available
 * yet", never —, which means fetched with no value.
 */
export function KeyFacts({ model, onTabSelect }: KeyFactsProps) {
  return (
    <>
      <div className="fin-facts">
        {listKeyFactSlots(model.facts).map((slot) => {
          if (slot.kind === 'not-yet') {
            return (
              <div key={slot.label}>
                <div className="fin-fact-label">{slot.label}</div>
                <NotYetValue />
              </div>
            );
          }
          const { fact } = slot;
          const { linkTab } = fact;
          return (
            <div key={fact.id}>
              {linkTab === null ? (
                <div className="fin-fact-label">{fact.label}</div>
              ) : (
                <button
                  type="button"
                  className="fin-fact-label is-link"
                  onClick={() => onTabSelect(linkTab)}
                >
                  {fact.label}
                  <FinancialsIcon name="chev" className="fin-chev" />
                </button>
              )}
              <div className="fin-fact-value">
                {fact.text}
                {fact.unit === null ? null : <span className="fin-unit">{fact.unit}</span>}
              </div>
            </div>
          );
        })}
      </div>
      <div className="fin-about">
        <div className="fin-fact-label">About</div>
        <NotYetValue />
      </div>
    </>
  );
}
