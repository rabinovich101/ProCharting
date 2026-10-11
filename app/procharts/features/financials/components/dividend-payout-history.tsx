import { Skeleton } from '@/components/ui/skeleton';
import type { DividendPayoutsState } from '@/features/financials/lib/dividends-view-model';

/** Loading rows under the real head (financials-earnings-dividends.html, Dividends loading). */
const LOADING_ROW_COUNT = 3;
const LOADING_ROWS = Array.from({ length: LOADING_ROW_COUNT }, (_, index) => index);

const COLUMN_HEADS = (
  <div className="fin-history-row is-head" role="row">
    <span role="columnheader">Ex-dividend date</span>
    <span role="columnheader">Record date</span>
    <span role="columnheader">Payment date</span>
    <span className="num" role="columnheader">
      Amount
    </span>
    <span role="columnheader">Frequency</span>
  </div>
);

const SKELETON_CELL = <Skeleton width={72} height={12} />;

interface DividendPayoutHistoryProps {
  payouts: Exclude<DividendPayoutsState, { status: 'absent' }>;
}

/**
 * The Dividends tab's payout history (`.fin-history`): every distribution the source holds, newest
 * first, with no "Show more", on TradingView's column edges (20% / 20% / 20% / 13% with Amount
 * right-aligned, then Frequency).
 * Yahoo rows carry the source note under the title. Loading keeps the title and the head row and
 * draws three skeleton rows.
 */
export function DividendPayoutHistory({ payouts }: DividendPayoutHistoryProps) {
  const isLoading = payouts.status === 'loading';
  return (
    <div className="fin-history-block">
      <h2 className="fin-history-title">Dividend payout history</h2>
      {payouts.status === 'ready' && payouts.note !== null ? (
        <p className="fin-history-note">{payouts.note}</p>
      ) : null}
      <div
        className="fin-history"
        role="table"
        aria-label="Dividend payout history"
        aria-busy={isLoading || undefined}
      >
        {COLUMN_HEADS}
        {payouts.status === 'loading'
          ? LOADING_ROWS.map((index) => (
              <div key={index} className="fin-history-row is-loading" role="row" aria-hidden="true">
                <span role="cell">{SKELETON_CELL}</span>
                <span role="cell">{SKELETON_CELL}</span>
                <span role="cell">{SKELETON_CELL}</span>
                <span className="num" role="cell">
                  {SKELETON_CELL}
                </span>
                <span role="cell">{SKELETON_CELL}</span>
              </div>
            ))
          : payouts.rows.map((row) => (
              <div key={row.id} className="fin-history-row" role="row">
                <span role="cell">{row.exDateText}</span>
                <span role="cell">{row.recordDateText}</span>
                <span role="cell">{row.paymentDateText}</span>
                <span className="num" role="cell">
                  {row.amountText}
                </span>
                <span role="cell">{row.frequencyText}</span>
              </div>
            ))}
      </div>
    </div>
  );
}
