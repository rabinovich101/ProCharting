'use client';

import { useLayoutEffect, useRef } from 'react';

import {
  EarningsMetricLoading,
  useHandedSegmentFocus,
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

interface EarningsLoadingHeadProps {
  metric: EarningsMetric;
  selectedPeriod: FinancialsPeriodMode;
  onPeriodChange: (period: FinancialsPeriodMode) => void;
  handedSegmentFocusRef: EarningsPeriodControl['handedSegmentFocusRef'];
}

/**
 * A block's title and live segment in the loading frame. The frame gives way (to the block once
 * TradingView arrives, or to the next frame) by unmounting, which drops a focused button's focus
 * to the page; the head names that button for the head replacing it, and takes the focus the frame
 * before it named.
 */
function EarningsLoadingHead({
  metric,
  selectedPeriod,
  onPeriodChange,
  handedSegmentFocusRef,
}: EarningsLoadingHeadProps) {
  const headRef = useRef<HTMLDivElement>(null);
  useHandedSegmentFocus(metric, headRef, handedSegmentFocusRef);
  // A layout cleanup runs while the head is still in the document.
  useLayoutEffect(() => {
    const head = headRef.current;
    return () => {
      const active = document.activeElement;
      if (head === null || !(active instanceof HTMLButtonElement) || !head.contains(active)) {
        return;
      }
      handedSegmentFocusRef.current = {
        metric,
        buttonIndex: Array.from(head.querySelectorAll('button')).indexOf(active),
      };
    };
  }, [handedSegmentFocusRef, metric]);

  return (
    <div ref={headRef} className="fin-tab-head">
      <h2 className="fin-h3">{EARNINGS_METRIC_TITLES[metric]}</h2>
      <PeriodToggle
        value={selectedPeriod}
        availablePeriods={PERIODS}
        onPeriodChange={onPeriodChange}
      />
    </div>
  );
}

/**
 * The Earnings tab while TradingView is loading (financials-earnings-dividends.html, tv-21): the
 * four fact labels over skeleton values, then both metric blocks with their title, segment, grid
 * rules, legend and table frame. The segments stay live, so a switch made here is the block's mode
 * once the figures arrive (TradingView mutes them); the rest is inert.
 */
export function EarningsTabSkeleton({
  selectedPeriods,
  onPeriodChange,
  handedSegmentFocusRef,
}: EarningsPeriodControl) {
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
          <EarningsLoadingHead
            metric={metric}
            selectedPeriod={selectedPeriods[metric]}
            onPeriodChange={(period) => onPeriodChange(metric, period)}
            handedSegmentFocusRef={handedSegmentFocusRef}
          />
          <div aria-hidden="true" inert>
            <EarningsMetricLoading metric={metric} />
          </div>
        </div>
      ))}
    </div>
  );
}
