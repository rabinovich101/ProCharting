'use client';

import { Skeleton } from '@/components/ui/skeleton';
import { FundDividendsSection } from '@/features/financials/components/fund/fund-dividends-section';
import { FundExposureSection } from '@/features/financials/components/fund/fund-exposure-section';
import { FundInfoSection } from '@/features/financials/components/fund/fund-info-section';
import {
  FundSection,
  FundStatGrid,
  FundStatGridSkeleton,
  FundUnavailableLine,
} from '@/features/financials/components/fund/fund-section';
import { FundSeriesSections } from '@/features/financials/components/fund/fund-series-section';
import type { FinancialsTabId } from '@/features/financials/types';
import { buildFundClassificationRows } from '@/features/financials/lib/fund/fund-classification';
import {
  readFundDocumentState,
  readFundScanState,
  readFundSeriesState,
  type FundDocumentState,
} from '@/features/financials/lib/fund/fund-document';
import {
  buildFundKeyStats,
  buildFundReturnsRows,
  FUND_RETURN_COLUMNS,
} from '@/features/financials/lib/fund/fund-key-stats';
import type { FinancialsReady } from '@/types/financials';
import { isExchangeTradedNote } from '../../../../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';

import type {
  TradingViewFundDocument,
  TradingViewFundScanDocument,
} from '../../../../../../packages/scanner-core/src/financials/document.ts';

/** Classification while the fund document loads: four stats. */
const CLASSIFICATION_LOADING = [
  [80, 60],
  [70, 110],
  [40, 80],
  [40, 90],
] as const;
/** The whole page while the first answer loads: Key stats' six stats, then a section of four. */
const KEY_STATS_LOADING = [
  [230, 110],
  [120, 90],
  [190, 60],
  [200, 60],
  [150, 70],
  [110, 60],
] as const;
const SECOND_SECTION_LOADING = KEY_STATS_LOADING.slice(0, 4);

function KeyStatsSection({ scan }: { scan: FundDocumentState<TradingViewFundScanDocument> }) {
  return (
    <FundSection title="Key stats">
      {scan.status === 'ready' ? (
        <FundStatGrid stats={buildFundKeyStats(scan.document)} />
      ) : (
        <FundUnavailableLine />
      )}
    </FundSection>
  );
}

function ReturnsSection({ scan }: { scan: FundDocumentState<TradingViewFundScanDocument> }) {
  if (scan.status !== 'ready') {
    return (
      <FundSection title="Returns">
        <FundUnavailableLine />
      </FundSection>
    );
  }
  return (
    <FundSection title="Returns" className="is-returns">
      <div className="fin-dtable is-bleed is-returns" role="table" aria-label="Returns">
        <div role="row" className="fin-drow fin-dhead">
          <span role="columnheader" />
          {FUND_RETURN_COLUMNS.map((column) => (
            <span key={column.period} role="columnheader" className="num">
              {column.label}
            </span>
          ))}
        </div>
        {buildFundReturnsRows(scan.document).map((row) => (
          <div key={row.id} role="row" className="fin-drow">
            <span role="cell">{row.label}</span>
            {row.cells.map((cell, index) => (
              <span
                key={FUND_RETURN_COLUMNS[index].period}
                role="cell"
                className={cell.tone === null ? 'num' : `num ${cell.tone}`}
              >
                {cell.text}
              </span>
            ))}
          </div>
        ))}
      </div>
    </FundSection>
  );
}

function ClassificationSection({ fund }: { fund: FundDocumentState<TradingViewFundDocument> }) {
  if (fund.status === 'loading') {
    return (
      <FundSection title="Classification">
        <FundStatGridSkeleton widths={CLASSIFICATION_LOADING} />
      </FundSection>
    );
  }
  if (fund.status === 'unavailable') {
    return (
      <FundSection title="Classification">
        <FundUnavailableLine />
      </FundSection>
    );
  }
  const rows = buildFundClassificationRows(fund.document.classification);
  if (rows.length === 0) return null;
  return (
    <FundSection title="Classification">
      <FundStatGrid stats={rows.map((row) => ({ ...row, text: row.value, unit: null }))} />
    </FundSection>
  );
}

interface FundProfileOverviewProps {
  response: FinancialsReady;
  isPolling: boolean;
  onTabSelect: (tab: FinancialsTabId) => void;
}

/**
 * The Profile's Overview (financials-profile.html), in TradingView's order: Key stats, Fund info,
 * Classification, Returns, What's in the fund, Dividends, AUM and Fund Flows. Key stats and Returns
 * read the scan document; the fund document's sections and the series charts keep their own
 * loading shapes. An exchange-traded note draws no Classification, What's in the fund or Dividends.
 */
export function FundProfileOverview({ response, isPolling, onTabSelect }: FundProfileOverviewProps) {
  const scan = readFundScanState(response, isPolling);
  const fund = readFundDocumentState(response, isPolling);
  const series = readFundSeriesState(response, isPolling);
  const isNote = fund.status === 'ready' && isExchangeTradedNote(fund.document);
  const currency = scan.status === 'ready' ? scan.document.currency : null;
  return (
    <>
      <KeyStatsSection scan={scan} />
      <FundInfoSection fund={fund} />
      {isNote ? null : <ClassificationSection fund={fund} />}
      <ReturnsSection scan={scan} />
      {isNote ? null : <FundExposureSection fund={fund} onTabSelect={onTabSelect} />}
      {isNote ? null : <FundDividendsSection fund={fund} currency={currency} />}
      <FundSeriesSections key={response.ticker} series={series} />
    </>
  );
}

/** The Profile while the first answer loads: skeleton titles over skeleton stats. */
export function FundProfileSkeleton() {
  return (
    <>
      {[KEY_STATS_LOADING, SECOND_SECTION_LOADING].map((widths, index) => (
        <section key={index} className="fin-section" aria-hidden="true">
          <Skeleton className="fin-section-title-skeleton" width={180} height={28} />
          <FundStatGridSkeleton widths={widths} />
        </section>
      ))}
    </>
  );
}
