import { Skeleton } from '@/components/ui/skeleton';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import type { TabFact, TabKeyFactsProps } from '@/features/financials/types';
import { cn } from '@/lib/utils';

/** What a screen reader hears after a Next report date with a confirmed session. */
const SESSION_SR_SUFFIX: Record<NonNullable<TabFact['session']>, string> = {
  'before-open': ', before market open',
  'after-close': ', after market close',
};

/**
 * A fact's value: "≈ " before a projected one (spoken as `srPrefix`), the text, the session glyph
 * after a confirmed report date, then the unit (financials-earnings-dividends.html, key facts).
 */
function TabFactValue({ fact }: { fact: TabFact }) {
  return (
    <>
      {fact.srPrefix === null ? null : (
        <>
          <span aria-hidden="true">≈ </span>
          <span className="sr-only">{fact.srPrefix}</span>
        </>
      )}
      {fact.text}
      {fact.session ? (
        <>
          <span className="sr-only">{SESSION_SR_SUFFIX[fact.session]}</span>
          <FinancialsIcon name={fact.session} className="fin-session" />
        </>
      ) : null}
      {fact.unit === null ? null : <span className="fin-unit">{fact.unit}</span>}
    </>
  );
}

/**
 * A tab's key facts row (`.fin-facts.fin-tab-facts`): each label over its value and unit; while
 * loading, the labels stay and each value is a 120 × 20 skeleton. The row opens the Earnings and
 * Dividends tabs 24px under the tab bar when it is the scroller's first child.
 */
export function TabKeyFacts({ facts, isLoading = false }: TabKeyFactsProps) {
  return (
    <div className="fin-facts fin-tab-facts">
      {facts.map((fact) => (
        <div key={fact.id}>
          <div className="fin-fact-label">{fact.label}</div>
          {isLoading ? (
            <div className="fin-fact-value">
              <Skeleton width={120} height={20} />
            </div>
          ) : (
            <div className={cn('fin-fact-value', fact.isSoon && 'is-soon')}>
              <TabFactValue fact={fact} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
