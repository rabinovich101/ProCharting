'use client';

import { useMemo } from 'react';

import {
  EarningsMetricBlock,
  type EarningsPeriodControl,
} from '@/features/financials/components/earnings-metric-block';
import { EarningsTabSkeleton } from '@/features/financials/components/earnings-tab-skeleton';
import { PreparingLine } from '@/features/financials/components/financials-states';
import { TabKeyFacts } from '@/features/financials/components/tab-key-facts';
import { buildEarningsTabModel } from '@/features/financials/lib/earnings-view-model';
import { hasPendingSection } from '@/features/financials/lib/financials-poll';
import type { FinancialsTabBodyProps } from '@/features/financials/types';

const HOUR_MS = 3_600_000;

type EarningsTabProps = FinancialsTabBodyProps & EarningsPeriodControl;

/**
 * The Earnings tab (financials-earnings-dividends.html): key facts, then the EPS (adjusted) and
 * Revenue blocks, each a reported-and-estimate chart over its table with its own Annual |
 * Quarterly segment. TradingView loading: the tab's loading frame; no TradingView document: one
 * line where the first block would start.
 *
 * Its blocks are direct children of the view's scroller, as Statistics' are.
 */
export function EarningsTab({
  response,
  isPolling,
  stillPreparing,
  displaySymbol,
  onRetry,
  selectedPeriods,
  onPeriodChange,
  handedSegmentFocusRef,
}: EarningsTabProps) {
  // Hour precision: the model only counts New York calendar days to the next report date, and New
  // York's midnight falls on the hour.
  const nowHour = Math.floor(Date.now() / HOUR_MS);
  const model = useMemo(
    () => buildEarningsTabModel({ response, isPolling, nowMs: nowHour * HOUR_MS }),
    [response, isPolling, nowHour],
  );

  if (model.kind === 'loading') {
    return (
      <>
        {stillPreparing && isPolling && hasPendingSection(response) ? (
          <div className="fin-status">
            <PreparingLine displaySymbol={displaySymbol} stillPreparing onRetry={onRetry} />
          </div>
        ) : null}
        <EarningsTabSkeleton
          selectedPeriods={selectedPeriods}
          onPeriodChange={onPeriodChange}
          handedSegmentFocusRef={handedSegmentFocusRef}
        />
      </>
    );
  }

  if (model.kind === 'unavailable') {
    return <p className="fin-unavailable fin-tab-line">{model.message}</p>;
  }

  return (
    <>
      <TabKeyFacts facts={model.facts} />
      {model.blocks.map((block) => (
        <EarningsMetricBlock
          key={block.metric}
          block={block}
          selectedPeriod={selectedPeriods[block.metric]}
          onPeriodChange={(period) => onPeriodChange(block.metric, period)}
          handedSegmentFocusRef={handedSegmentFocusRef}
        />
      ))}
    </>
  );
}
