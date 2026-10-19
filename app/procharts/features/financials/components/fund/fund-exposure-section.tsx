'use client';

import type { CSSProperties } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import {
  FundAsOf,
  FundSection,
  FundUnavailableLine,
} from '@/features/financials/components/fund/fund-section';
import { FundSunburst } from '@/features/financials/components/fund/fund-sunburst';
import type { FinancialsTabId } from '@/features/financials/types';
import type { FundDocumentState } from '@/features/financials/lib/fund/fund-document';
import { buildFundExposure } from '@/features/financials/lib/fund/fund-exposure';
import {
  buildFundHoldingRows,
  describeFundHoldingsAsOf,
  describeFundHoldingsTotal,
  type FundHoldingRow,
} from '@/features/financials/lib/fund/fund-holdings';
import { buildFundRegionRows } from '@/features/financials/lib/fund/fund-regions';
import { formatPercentFigure } from '@/lib/financial-number-format';

import type { TradingViewFundDocument } from '../../../../../../packages/scanner-core/src/financials/document.ts';

const TITLE = "What's in the fund";
/** Top 10 as 6 + 4 rows. */
const TOP_HOLDINGS = 10;
const TOP_LEFT_ROWS = 6;
const TOP_WEIGHT_COLOR_VAR = '--viz-series-4';
const LOADING_LIST_WIDTHS = [90, 160, 140, 80, 130, 120] as const;

function TopHoldingsTable({ rows, isClosed }: { rows: FundHoldingRow[]; isClosed: boolean }) {
  return (
    <div className={isClosed ? 'fin-dtable is-compact is-top10 is-closed' : 'fin-dtable is-compact is-top10'} role="table">
      <div role="row" className="fin-drow fin-dhead">
        <span role="columnheader">Symbol</span>
        <span role="columnheader" className="num">
          Weight
        </span>
      </div>
      {rows.map((row) => (
        <div key={row.index} role="row" className="fin-drow">
          <span role="cell" className="fin-symbol">
            <span className="fin-logo is-md" aria-hidden="true">
              {row.logo}
            </span>
            <span className="name">{row.name}</span>
            {row.ticker === null ? null : <span className="fin-ticker">{row.ticker}</span>}
          </span>
          <span role="cell" className="num">
            {row.weightText}
          </span>
        </div>
      ))}
    </div>
  );
}

interface TopHoldingsProps {
  document: TradingViewFundDocument;
  onTabSelect: (tab: FinancialsTabId) => void;
}

/** Top 10 holdings: the two tables, the Top 10 weight bar and count, "See all holdings". */
function TopHoldings({ document, onTabSelect }: TopHoldingsProps) {
  const { holdings } = document;
  const rows = buildFundHoldingRows(holdings).slice(0, TOP_HOLDINGS);
  const weight = holdings.weightTop10;
  const weightStyle = { '--s': `var(${TOP_WEIGHT_COLOR_VAR})` } as CSSProperties;
  return (
    <>
      <h3 className="fin-h3 fin-subhead is-top10">Top 10 holdings</h3>
      <div className="fin-top10">
        <TopHoldingsTable rows={rows.slice(0, TOP_LEFT_ROWS)} isClosed={false} />
        <div>
          {rows.length > TOP_LEFT_ROWS ? (
            <TopHoldingsTable rows={rows.slice(TOP_LEFT_ROWS)} isClosed />
          ) : null}
          <div className="fin-top10-meter">
            {weight === null ? null : (
              <div
                className="fin-progress"
                role="meter"
                aria-valuenow={weight}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Top 10 weight"
              >
                <i style={{ ...weightStyle, '--v': `${Math.min(100, Math.max(0, weight))}%` } as CSSProperties} />
              </div>
            )}
            <div className="fin-progress-caption" style={weightStyle}>
              <span>
                <span className="fin-dot" />
                {'Top 10 weight '}
                <span className="value">{formatPercentFigure(weight)}</span>
              </span>
              <span>{describeFundHoldingsTotal(holdings)}</span>
            </div>
          </div>
        </div>
      </div>
      <div className="fin-see-all">
        <button type="button" className="fin-link-line" onClick={() => onTabSelect('holdings')}>
          See all holdings
          <FinancialsIcon name="chev" />
        </button>
      </div>
    </>
  );
}

interface FundExposureSectionProps {
  fund: FundDocumentState<TradingViewFundDocument>;
  onTabSelect: (tab: FinancialsTabId) => void;
}

/**
 * What's in the fund (financials-profile.html): the exposure list beside the sunburst (under it at
 * phone width, globals.css), Breakdown by region, Top 10 holdings, under the holdings date. A block
 * the socket did not publish is left out; with none of the three the section goes. Loading: the
 * real title, a skeleton date, six list rows and the 320 circle (200, and first, at phone width).
 */
export function FundExposureSection({ fund, onTabSelect }: FundExposureSectionProps) {
  if (fund.status === 'loading') {
    return (
      <FundSection title={TITLE} meta={<Skeleton className="fin-asof-skeleton" width={200} height={18} />}>
        <div className="fin-cards is-top-aligned" aria-hidden="true">
          <div className="fin-list">
            {LOADING_LIST_WIDTHS.map((width) => (
              <div key={width} className="fin-list-row is-loading">
                <Skeleton width={width} height={14} />
                <Skeleton width={48} height={14} />
              </div>
            ))}
          </div>
          <div className="fin-sunburst-col">
            <Skeleton variant="circle" className="fin-sunburst-skeleton" />
          </div>
        </div>
      </FundSection>
    );
  }
  if (fund.status === 'unavailable') {
    return (
      <FundSection title={TITLE}>
        <FundUnavailableLine />
      </FundSection>
    );
  }
  const { document } = fund;
  const exposure = buildFundExposure(document.exposure);
  const regions = buildFundRegionRows(document.regions);
  const hasHoldings = document.holdings.status === 'ok' && document.holdings.rows.length > 0;
  if (exposure === null && regions === null && !hasHoldings) return null;
  return (
    <FundSection title={TITLE} meta={<FundAsOf text={describeFundHoldingsAsOf(document.holdings)} />}>
      {exposure === null ? null : (
        <div className="fin-cards is-top-aligned">
          <div>
            {exposure.groups.map((group) => (
              <div key={group.id} className="fin-list" role="list" aria-label={group.label}>
                <div role="listitem" className="fin-list-row has-dot is-group">
                  <span className="fin-dot" style={{ '--s': `var(${group.colorVar})` } as CSSProperties} />
                  <span>{group.label}</span>
                  <span className="value">{group.text}</span>
                </div>
                {group.members.map((member) => (
                  <div key={member.id} role="listitem" className="fin-list-row">
                    <span>{member.name}</span>
                    <span className="value">{member.text}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="fin-sunburst-col">
            <FundSunburst model={exposure} />
          </div>
        </div>
      )}
      {regions === null ? null : (
        <>
          <h3 className="fin-h3 fin-subhead">Breakdown by region</h3>
          <div className="fin-cards is-top-aligned">
            <div className="fin-list" role="list" aria-label="Breakdown by region">
              {regions.map((region) => (
                <div key={region.region} role="listitem" className="fin-list-row">
                  <span>{region.label}</span>
                  <span className="value">{region.text}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      {hasHoldings ? <TopHoldings document={document} onTabSelect={onTabSelect} /> : null}
    </FundSection>
  );
}
