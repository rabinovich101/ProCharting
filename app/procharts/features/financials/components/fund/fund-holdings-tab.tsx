'use client';

import { useMemo, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import {
  FundAsOf,
  FundSection,
  FUND_DATA_UNAVAILABLE,
} from '@/features/financials/components/fund/fund-section';
import type { FundDocumentState } from '@/features/financials/lib/fund/fund-document';
import {
  buildFundHoldingRows,
  DEFAULT_FUND_HOLDINGS_SORT,
  describeFundHoldingsAsOf,
  describeFundHoldingsCut,
  nextFundHoldingsSort,
  sortFundHoldingRows,
  type FundHoldingsSort,
  type FundHoldingsSortKey,
} from '@/features/financials/lib/fund/fund-holdings';
import { isExchangeTradedNote } from '../../../../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import { cn } from '@/lib/utils';

import type { TradingViewFundDocument } from '../../../../../../packages/scanner-core/src/financials/document.ts';

const COLUMNS: readonly { key: FundHoldingsSortKey; label: string; isNumeric: boolean }[] = [
  { key: 'symbol', label: 'Symbol', isNumeric: false },
  { key: 'weight', label: 'Weight %', isNumeric: true },
  { key: 'shares', label: 'Shares', isNumeric: true },
  { key: 'marketValue', label: 'Market value', isNumeric: true },
];

/** Loading: five rows with a 24 logo circle, a name bar and three figure bars. */
const LOADING_NAME_WIDTHS = [180, 140, 200, 120, 160] as const;
/**
 * The frozen column's seam shows once the table has scrolled this far, as TradingView's (its
 * intersection indicator sits 4px in).
 */
const SEAM_SCROLL_LEFT = 5;

/** The settled fact in the "No dividends" grammar: an ETN, or an ETF answered without holdings. */
function NoHoldingsFact({ message }: { message: string }) {
  return (
    <div className="fin-fact-empty is-tab" role="status">
      <FinancialsIcon name="no-dividends" />
      <strong>No holdings</strong>
      <p>{message}</p>
    </div>
  );
}

function HoldingsHead({
  sort,
  onSortChange,
}: {
  sort: FundHoldingsSort | null;
  onSortChange: ((key: FundHoldingsSortKey) => void) | null;
}) {
  return (
    <div role="row" className="fin-drow fin-dhead">
      {COLUMNS.map((column) => {
        const isActive = sort?.key === column.key;
        // TradingView lays out every sortable head's arrow, hidden until its column is sorted:
        // before the title in a figure column, after it in the Symbol column.
        const sortIcon = (
          <FinancialsIcon
            name={isActive && sort.direction === 'ascending' ? 'sort-up' : 'sort-down'}
            className={isActive ? undefined : 'is-hidden'}
          />
        );
        return (
          <span
            key={column.key}
            role="columnheader"
            className={column.isNumeric ? 'num' : undefined}
            aria-sort={isActive ? sort.direction : undefined}
          >
            {onSortChange === null ? (
              column.label
            ) : (
              <button
                type="button"
                className={cn('fin-sort', isActive && 'is-active')}
                onClick={() => onSortChange(column.key)}
              >
                {column.isNumeric ? sortIcon : null}
                <span className="fin-sort-label">{column.label}</span>
                {column.isNumeric ? null : sortIcon}
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}

interface FundHoldingsTableProps {
  document: TradingViewFundDocument;
}

/**
 * Every stored row (up to 1,000), Weight % descending, sortable by any column. The table scrolls
 * sideways under its frozen Symbol column when the area is narrower than its columns.
 */
function FundHoldingsTable({ document }: FundHoldingsTableProps) {
  const { holdings } = document;
  const [sort, setSort] = useState<FundHoldingsSort>(DEFAULT_FUND_HOLDINGS_SORT);
  const [isScrolled, setIsScrolled] = useState(false);
  const rows = useMemo(() => buildFundHoldingRows(holdings), [holdings]);
  const sortedRows = useMemo(() => sortFundHoldingRows(rows, sort), [rows, sort]);
  const cut = describeFundHoldingsCut(holdings);
  const unit = holdings.currency;
  return (
    <>
      <div
        className={cn(
          'fin-dtable is-bleed is-boxed is-strong is-hoverable is-holdings',
          isScrolled && 'is-scrolled',
        )}
        onScroll={(event) => setIsScrolled(event.currentTarget.scrollLeft >= SEAM_SCROLL_LEFT)}
        role="table"
        aria-label={
          cut === null
            ? 'Fund composition'
            : `Fund composition, the ${rows.length.toLocaleString('en-US')} largest of ${(holdings.total ?? rows.length).toLocaleString('en-US')} holdings`
        }
      >
        <HoldingsHead sort={sort} onSortChange={(key) => setSort((current) => nextFundHoldingsSort(current, key))} />
        {sortedRows.map((row) => (
          <div key={row.index} role="row" className="fin-drow">
            <span role="cell" className="fin-symbol">
              <span className="fin-logo is-md" aria-hidden="true">
                {row.logo}
              </span>
              {row.ticker === null ? null : <span className="fin-ticker">{row.ticker}</span>}
              <span className="name">{row.name}</span>
            </span>
            <span role="cell" className="num">
              {row.weightText}
            </span>
            <span role="cell" className="num">
              {row.sharesText}
            </span>
            <span role="cell" className="num">
              {row.marketValueText}
              {unit === null || row.marketValue === null ? null : (
                <span className="fin-dunit">{unit}</span>
              )}
            </span>
          </div>
        ))}
      </div>
      {cut === null ? null : <p className="fin-holdings-note">{cut}</p>}
    </>
  );
}

interface FundHoldingsTabProps {
  fund: FundDocumentState<TradingViewFundDocument>;
  displaySymbol: string;
}

/**
 * The Holdings tab (financials-profile.html § Holdings): Fund composition under the holdings date.
 * Loading keeps the real head over five skeleton rows; an unavailable fund document is one muted
 * line; an ETN, or an ETF answered without holdings, is the settled "No holdings" fact.
 */
export function FundHoldingsTab({ fund, displaySymbol }: FundHoldingsTabProps) {
  if (fund.status === 'loading') {
    return (
      <FundSection
        title="Fund composition"
        className="is-holdings"
        meta={<Skeleton className="fin-asof-skeleton" width={200} height={18} />}
      >
        <div className="fin-dtable is-bleed is-boxed is-strong is-holdings" role="table" aria-busy="true">
          <HoldingsHead sort={null} onSortChange={null} />
          {LOADING_NAME_WIDTHS.map((width) => (
            <div key={width} role="row" className="fin-drow" aria-hidden="true">
              <span role="cell" className="fin-symbol">
                <Skeleton variant="circle" width={24} height={24} />
                <Skeleton width={width} height={14} />
              </span>
              <span role="cell" className="num">
                <Skeleton width={48} height={14} />
              </span>
              <span role="cell" className="num">
                <Skeleton width={64} height={14} />
              </span>
              <span role="cell" className="num">
                <Skeleton width={72} height={14} />
              </span>
            </div>
          ))}
        </div>
      </FundSection>
    );
  }
  if (fund.status === 'unavailable') {
    return <p className="fin-unavailable fin-tab-line">{FUND_DATA_UNAVAILABLE}</p>;
  }
  const { document } = fund;
  if (isExchangeTradedNote(document)) {
    return (
      <NoHoldingsFact
        message={`${displaySymbol} is an exchange-traded note: a debt of its issuer that holds no securities.`}
      />
    );
  }
  if (document.holdings.status !== 'ok' || document.holdings.rows.length === 0) {
    return <NoHoldingsFact message={`${displaySymbol}’s holdings aren’t in its TradingView data.`} />;
  }
  return (
    <FundSection
      title="Fund composition"
      className="is-holdings"
      meta={<FundAsOf text={describeFundHoldingsAsOf(document.holdings)} />}
    >
      <FundHoldingsTable key={document.ticker} document={document} />
    </FundSection>
  );
}
