import {
  EarningsMetricLoading,
  type EarningsPeriodControl,
} from '@/features/financials/components/earnings-metric-block';
import { PeriodToggle } from '@/features/financials/components/period-toggle';
import { TabKeyFacts } from '@/features/financials/components/tab-key-facts';
import {
  EARNINGS_LOADING_FACTS,
  EARNINGS_METRIC_TITLES,
  type EarningsMetric,
} from '@/features/financials/lib/earnings-view-model';
import type { FinancialsPeriodMode } from '@/features/financials/types';

const METRICS: readonly EarningsMetric[] = ['eps', 'revenue'];
const PERIODS: readonly FinancialsPeriodMode[] = ['annual', 'quarterly'];

/**
 * The Earnings tab while TradingView is loading (financials-earnings-dividends.html, tv-21): the
 * four fact labels over skeleton values, then both metric blocks with their title, segment, grid
 * rules, legend and table frame. The segments stay live, so a switch made here is the block's mode
 * once the figures arrive (TradingView mutes them); the rest is inert.
 */
export function EarningsTabSkeleton({ selectedPeriods, onPeriodChange }: EarningsPeriodControl) {
  return (
    <div className="fin-earnings-skeleton" aria-busy="true">
      <span className="sr-only" role="status">
        Loading earnings
      </span>
      <div aria-hidden="true" inert>
        <TabKeyFacts facts={EARNINGS_LOADING_FACTS} isLoading />
      </div>
      {METRICS.map((metric) => (
        <div key={metric} className="fin-metric-block">
          <div className="fin-tab-head">
            <h2 className="fin-h3">{EARNINGS_METRIC_TITLES[metric]}</h2>
            <PeriodToggle
              value={selectedPeriods[metric]}
              availablePeriods={PERIODS}
              onPeriodChange={(period) => onPeriodChange(metric, period)}
            />
          </div>
          <div aria-hidden="true" inert>
            <EarningsMetricLoading metric={metric} />
          </div>
        </div>
      ))}
    </div>
  );
}
