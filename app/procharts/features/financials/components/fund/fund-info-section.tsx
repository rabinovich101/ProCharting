'use client';

import { useEffect, useId, useRef, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import {
  FundSection,
  FundStatGridSkeleton,
  FundUnavailableLine,
} from '@/features/financials/components/fund/fund-section';
import { CompanyAbout } from '@/features/financials/components/overview/company-about';
import type { FundDocumentState } from '@/features/financials/lib/fund/fund-document';
import { buildFundInfoRows, type FundInfoRow } from '@/features/financials/lib/fund/fund-info';
import { useDismissLayer } from '@/lib/useDismissLayer';
import { cn } from '@/lib/utils';

import type { TradingViewFundDocument } from '../../../../../../packages/scanner-core/src/financials/document.ts';

/** How long the copy glyph shows its check. */
const COPY_DONE_MS = 1_500;
/** Fund info while the fund document loads: the label and value bars of eight stats. */
const LOADING_STATS = [
  [60, 200],
  [50, 60],
  [80, 90],
  [110, 110],
  [70, 160],
  [100, 60],
  [130, 80],
  [130, 70],
] as const;
const ABOUT_SKELETON_WIDTHS = [664, 640, 420] as const;

interface CopyButtonProps {
  value: string;
  /** "ISIN", "CFI code". */
  name: string;
}

/** Copies the value; the glyph turns to a check in the up tone for 1.5 s. */
function CopyButton({ value, name }: CopyButtonProps) {
  const [isDone, setIsDone] = useState(false);

  useEffect(() => {
    if (!isDone) return undefined;
    const timer = window.setTimeout(() => setIsDone(false), COPY_DONE_MS);
    return () => window.clearTimeout(timer);
  }, [isDone]);

  const handleClick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setIsDone(true);
    } catch {
      // A refused clipboard (no permission, an insecure context) leaves the glyph as it is: the
      // value stays on screen to select by hand.
    }
  };

  return (
    <button
      type="button"
      className={cn('fin-copy', isDone && 'is-done')}
      aria-label={isDone ? `${name} copied` : `Copy ${name}`}
      onClick={handleClick}
    >
      <FinancialsIcon name={isDone ? 'check' : 'copy'} />
    </button>
  );
}

type IdentifiersRow = Extract<FundInfoRow, { kind: 'identifiers' }>;

/**
 * The identifiers in TradingView's two shapes, one shown by the area (globals.css): under a 702
 * area ISIN, CUSIP and FIGI as their own stats with a copy button each, from 702 one Identifiers
 * stat with "+2 more".
 */
function IdentifiersStats({ row }: { row: IdentifiersRow }) {
  return (
    <>
      {[row.primary, ...row.more].map((identifier) => (
        <div key={identifier.name} className="fin-stat is-narrow-only">
          <div className="fin-stat-label">{identifier.name}</div>
          <div className="fin-stat-value is-row">
            <span>{identifier.value}</span>
            <CopyButton value={identifier.value} name={identifier.name} />
          </div>
        </div>
      ))}
      <div className="fin-stat is-wide-only">
        <div className="fin-stat-label">{row.label}</div>
        <IdentifiersValue row={row} />
      </div>
    </>
  );
}

/** ISIN with its copy button, and "+2 more" opening CUSIP and FIGI under it. */
function IdentifiersValue({ row }: { row: IdentifiersRow }) {
  const listId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const tagRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);

  useDismissLayer({
    active: isOpen,
    priority: 'popup',
    onEscape: (event) => {
      // Focus inside the popover would fall to <body> when it unmounts: it goes back to the tag.
      const hadFocus = event.target instanceof Node && popoverRef.current?.contains(event.target);
      setIsOpen(false);
      if (hadFocus) tagRef.current?.focus();
    },
    onOutsidePointer: (event) => {
      if (event.target instanceof Node && containerRef.current?.contains(event.target)) return;
      setIsOpen(false);
    },
  });

  return (
    <div ref={containerRef} className="fin-stat-value is-row is-identifiers">
      <span>{`${row.primary.name} ${row.primary.value}`}</span>
      <CopyButton value={row.primary.value} name={row.primary.name} />
      {row.more.length > 0 ? (
        <button
          ref={tagRef}
          type="button"
          className="fin-tag"
          aria-expanded={isOpen}
          aria-controls={listId}
          onClick={() => setIsOpen((open) => !open)}
        >
          {`+${row.more.length} more`}
        </button>
      ) : null}
      {isOpen ? (
        <div
          ref={popoverRef}
          id={listId}
          className="fin-id-popover"
          role="group"
          aria-label="Other identifiers"
        >
          {row.more.map((identifier) => (
            <div key={identifier.name} className="fin-id-row">
              <span>{`${identifier.name} ${identifier.value}`}</span>
              <CopyButton value={identifier.value} name={identifier.name} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FundInfoValue({ row }: { row: FundInfoRow }) {
  switch (row.kind) {
    case 'link':
      return (
        <div className="fin-stat-value">
          <a className="fin-ext-link" href={row.href} target="_blank" rel="noopener noreferrer">
            {row.host}
            <FinancialsIcon name="external" className="fin-ext" />
          </a>
        </div>
      );
    case 'identifiers':
      // Drawn by IdentifiersStats in both of its shapes.
      return <IdentifiersValue row={row} />;
    case 'copy':
      return (
        <div className="fin-stat-value is-row">
          <span className="fin-dotted" title="Classification of Financial Instruments code">
            {row.value}
          </span>
          <CopyButton value={row.value} name={row.label} />
        </div>
      );
    case 'text':
      // The issuer carries its logo letter, as on TradingView; there is no issuer page to open.
      return row.id === 'issuer' ? (
        <div className="fin-stat-value is-row is-issuer">
          <span className="fin-logo is-sm" aria-hidden="true">
            {row.value.trim().charAt(0).toUpperCase()}
          </span>
          <span className="fin-stat-text">{row.value}</span>
        </div>
      ) : (
        <div className="fin-stat-value">{row.value}</div>
      );
    default: {
      const unhandled: never = row;
      return unhandled;
    }
  }
}

/**
 * Fund info (financials-profile.html): the rows the socket sends, in TradingView's order, then the
 * description 24 under the grid. Loading draws eight stats and three About lines; an unavailable
 * fund document keeps the title over the muted line.
 */
export function FundInfoSection({ fund }: { fund: FundDocumentState<TradingViewFundDocument> }) {
  if (fund.status === 'loading') {
    return (
      <FundSection title="Fund info">
        <FundStatGridSkeleton widths={LOADING_STATS} />
        <div className="fin-about is-fund is-loading" aria-hidden="true">
          {ABOUT_SKELETON_WIDTHS.map((width) => (
            <Skeleton key={width} width={width} height={16} />
          ))}
        </div>
      </FundSection>
    );
  }
  if (fund.status === 'unavailable') {
    return (
      <FundSection title="Fund info">
        <FundUnavailableLine />
      </FundSection>
    );
  }
  const { document } = fund;
  const about = document.profile.about;
  return (
    <FundSection title="Fund info">
      <div className="fin-stats">
        {buildFundInfoRows(document).map((row) =>
          row.kind === 'identifiers' ? (
            <IdentifiersStats key={row.id} row={row} />
          ) : (
            <div key={row.id} className="fin-stat">
              <div className="fin-stat-label">{row.label}</div>
              <FundInfoValue row={row} />
            </div>
          ),
        )}
      </div>
      {about === null ? null : (
        <CompanyAbout key={document.ticker} text={about} variant="fund" />
      )}
    </FundSection>
  );
}
