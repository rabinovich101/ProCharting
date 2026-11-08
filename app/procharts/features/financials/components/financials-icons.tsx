/**
 * The Financials view's glyphs, drawn on the financials-*.html gallery pages
 * (design/gallery/components/financials-view.html, the shared sprite). One map so the view,
 * the statement table and the Metrics menu draw the same paths. Back, both searches, share, help,
 * define, the section heading's arrow and the More dots are TradingView's filled paths, copied
 * from its in-chart view (re-measured 2026-11-01).
 */
import type { ReactNode, SVGProps } from 'react';

export type FinancialsIconName =
  | 'back'
  | 'search'
  | 'metrics-search'
  | 'share'
  | 'chev'
  | 'heading-chev'
  | 'expand'
  | 'prev'
  | 'next'
  | 'help'
  | 'define'
  | 'close'
  | 'doc'
  | 'external'
  | 'metrics'
  | 'financials'
  | 'documents'
  | 'technicals'
  | 'seasonals'
  | 'news'
  | 'forecast'
  | 'community'
  | 'options'
  | 'bonds'
  | 'etfs'
  | 'profile'
  | 'no-dividends'
  | 'before-open'
  | 'after-close'
  | 'copy'
  | 'check'
  | 'more'
  | 'sort-down'
  | 'sort-up';

const FINANCIALS_ICONS: Record<FinancialsIconName, { viewBox: string; body: ReactNode }> = {
  // Back to chart: TradingView's ×.
  back: {
    viewBox: '0 0 28 28',
    body: (
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="m21.354 7.354-.707-.708L14 13.293 7.354 6.646l-.708.708L13.293 14l-6.647 6.647.708.707L14 14.707l6.647 6.647q.352-.354.707-.707L14.707 14z"
      />
    ),
  },
  search: {
    viewBox: '0 0 28 28',
    body: (
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M18.5 12.5a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-1.25 5.8a7.5 7.5 0 1 1 1.06-1.06l4.22 4.23.53.53L22 23.06l-.53-.53-4.22-4.22Z"
      />
    ),
  },
  // The Statements table head's Search metrics: TradingView's own magnifier there.
  'metrics-search': {
    viewBox: '0 0 28 28',
    body: (
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M17.44 18.14a7.5 7.5 0 1 1 .7-.7L23 22.29l-.71.7zM19 12.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0"
      />
    ),
  },
  share: {
    viewBox: '0 0 28 28',
    body: (
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M21 8.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm1 0a3.5 3.5 0 0 1-6.21 2.21l-4.06 2.44a3.49 3.49 0 0 1 0 2.7l4.06 2.44a3.5 3.5 0 1 1-.52.86l-4.06-2.44a3.5 3.5 0 1 1 0-4.42l4.06-2.44A3.49 3.49 0 0 1 18.5 5 3.5 3.5 0 0 1 22 8.5zm-1 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM8.5 17a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"
      />
    ),
  },
  chev: {
    viewBox: '0 0 18 18',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.4"
          d="M7.5 4.5 12 9l-4.5 4.5"
        />
      </>
    ),
  },
  // A section heading's arrow ("Valuation ›"): TradingView's 6 × 11 glyph.
  'heading-chev': {
    viewBox: '0 0 6 11',
    body: <path fill="currentColor" d="M1.6 10.96 0 9.66l3.26-3.7L0 2.26 1.6.96l4.4 5-4.4 5Z" />,
  },
  // A statement row's chevron: TradingView's arrow, a 1px stroke with butt caps and miter joins
  // (re-measured 2026-11-08, JPM at 801).
  expand: {
    viewBox: '0 0 18 18',
    body: <path fill="none" stroke="currentColor" d="M8 5l3.5 3.5L8 12" />,
  },
  prev: {
    viewBox: '0 0 18 18',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.4"
          d="M10.5 5 6.5 9l4 4"
        />
      </>
    ),
  },
  next: {
    viewBox: '0 0 18 18',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.4"
          d="m7.5 5 4 4-4 4"
        />
      </>
    ),
  },
  // A card title's help: the question mark is a hole in the disc.
  help: {
    viewBox: '0 0 18 18',
    body: (
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M9 17A8 8 0 1 0 9 1a8 8 0 0 0 0 16Zm-1-4a1 1 0 1 0 2 0 1 1 0 0 0-2 0Zm2.83-3.52c-.49.43-.97.85-1.06 1.52H8.26c.08-1.18.74-1.69 1.32-2.13.49-.38.92-.71.92-1.37C10.5 6.67 9.82 6 9 6s-1.5.67-1.5 1.5V8H6v-.5a3 3 0 1 1 6 0c0 .96-.6 1.48-1.17 1.98Z"
      />
    ),
  },
  // A Statistics row label's Show definition button: TradingView's own question mark (nonzero
  // fill, the mark wound against the disc, so it is a hole too).
  define: {
    viewBox: '0 0 18 18',
    body: (
      <path
        fill="currentColor"
        d="M9 17A8 8 0 1 0 9 1a8 8 0 0 0 0 16Zm0-3a1 1 0 1 1 0-2 1 1 0 0 1 0 2ZM6 7.5a3 3 0 1 1 6 0c0 .96-.6 1.48-1.17 1.98-.55.48-1.08.95-1.08 1.77h-1.5c0-1.37.7-1.9 1.33-2.38.49-.38.92-.71.92-1.37C10.5 6.67 9.82 6 9 6s-1.5.67-1.5 1.5H6Z"
      />
    ),
  },
  // The definition sheet's close button (financials-statistics.html).
  close: {
    viewBox: '0 0 28 28',
    body: (
      <path
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.4"
        d="m8.5 8.5 11 11M19.5 8.5l-11 11"
      />
    ),
  },
  doc: {
    viewBox: '0 0 18 18',
    body: (
      <>
        <path fill="none" stroke="currentColor" d="M5 3.5h5.5L13 6v8.5H5z" />
        <path fill="none" stroke="currentColor" d="M10.5 3.5V6H13M7 9h4M7 11.5h4" />
      </>
    ),
  },
  external: {
    viewBox: '0 0 18 18',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          d="M10.5 3.5h4v4M14.5 3.5 8.5 9.5M12.5 10.5v4h-9v-9h4"
        />
      </>
    ),
  },
  metrics: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <path
          fill="currentColor"
          fillRule="evenodd"
          d="M7 6h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1ZM5 7c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7Zm12-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm-2 1c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V7Zm-4 9H7a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-4a1 1 0 0 0-1-1Zm-4-1a2 2 0 0 0-2 2v4c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2H7Zm10 1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Zm-2 1c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-4Z"
        />
      </>
    ),
  },
  financials: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          d="M6.5 21.5h15M8.5 18.5v-4M12.5 18.5v-8M16.5 18.5v-6M20.5 18.5v-10"
        />
      </>
    ),
  },
  documents: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          strokeLinejoin="round"
          d="M8.5 5.5h7.5l3.5 3.5v13.5h-11z"
        />
        <path fill="none" stroke="currentColor" d="M16 5.5V9h3.5M11 13h6M11 16h6M11 19h4" />
      </>
    ),
  },
  technicals: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          d="M6.5 18.5a7.5 7.5 0 0 1 15 0"
        />
        <path fill="none" stroke="currentColor" strokeLinecap="round" d="m14 18.5 4-4.5" />
        <circle cx="14" cy="18.5" r="1.2" fill="currentColor" />
      </>
    ),
  },
  seasonals: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <rect x="6.5" y="7.5" width="15" height="14" rx="2" fill="none" stroke="currentColor" />
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          d="M6.5 11.5h15M10.5 5.5v3M17.5 5.5v3M9 17c1.5-2 3-2 4.5 0s3 2 4.5 0"
        />
      </>
    ),
  },
  news: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          strokeLinejoin="round"
          d="M7.5 7.5h11v13h-11zM18.5 10.5h2v8.5a1.5 1.5 0 0 1-3 0"
        />
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          d="M10 11h6M10 14h6M10 17h4"
        />
      </>
    ),
  },
  forecast: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <circle cx="14" cy="14" r="7.5" fill="none" stroke="currentColor" />
        <circle cx="14" cy="14" r="4" fill="none" stroke="currentColor" />
        <circle cx="14" cy="14" r="1" fill="currentColor" />
      </>
    ),
  },
  community: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          strokeLinejoin="round"
          d="M6.5 8.5h15v9h-8l-4 3.5v-3.5h-3z"
        />
      </>
    ),
  },
  options: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <path
          fill="none"
          stroke="currentColor"
          strokeLinejoin="round"
          d="m14 6.5 7.5 4-7.5 4-7.5-4zM6.5 14l7.5 4 7.5-4M6.5 17.5l7.5 4 7.5-4"
        />
      </>
    ),
  },
  bonds: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <rect x="6.5" y="8.5" width="15" height="11" rx="1.5" fill="none" stroke="currentColor" />
        <circle cx="14" cy="14" r="2.5" fill="none" stroke="currentColor" />
      </>
    ),
  },
  etfs: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <circle cx="14" cy="14" r="7.5" fill="none" stroke="currentColor" />
        <path fill="none" stroke="currentColor" d="M14 6.5V14l6.5 3.8" />
      </>
    ),
  },
  profile: {
    viewBox: '0 0 28 28',
    body: (
      <>
        <rect x="6.5" y="7.5" width="15" height="13" rx="2" fill="none" stroke="currentColor" />
        <circle cx="11.5" cy="12.5" r="2" fill="none" stroke="currentColor" />
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          d="M8.8 17.5c.6-1.4 1.6-2 2.7-2s2.1.6 2.7 2M16 12h3M16 15h3"
        />
      </>
    ),
  },
  'no-dividends': {
    viewBox: '0 0 120 120',
    body: (
      <>
        <circle cx="70" cy="66" r="22" fill="none" stroke="currentColor" strokeWidth="2" />
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="2"
          d="M70 54v24M76 59c-1-2-3.2-3-6-3-3.6 0-6 1.8-6 4.5 0 6 12 3 12 9 0 2.8-2.6 4.5-6 4.5-3 0-5.4-1.2-6.4-3.4"
        />
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          d="M30 38h40v8M30 38v44h18M38 48h18M38 58h12M38 68h10"
        />
        <path stroke="currentColor" strokeLinecap="round" strokeWidth="2" d="M24 96 96 24" />
      </>
    ),
  },
  // Next report date sessions (financials-earnings-dividends.html): a sun before the open.
  'before-open': {
    viewBox: '0 0 18 18',
    body: (
      <>
        <circle cx="9" cy="9" r="3" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="1.4"
          d="M9 2.5V4M9 14v1.5M2.5 9H4M14 9h1.5M4.4 4.4l1.06 1.06M12.54 12.54l1.06 1.06M4.4 13.6l1.06-1.06M12.54 5.46l1.06-1.06"
        />
      </>
    ),
  },
  // A crescent moon after the close.
  'after-close': {
    viewBox: '0 0 18 18',
    body: (
      <path
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.4"
        d="M14.5 11.4A6 6 0 0 1 6.6 3.5a6 6 0 1 0 7.9 7.9Z"
      />
    ),
  },
  copy: {
    viewBox: '0 0 18 18',
    body: (
      <>
        <rect x="2.5" y="5.5" width="10" height="10" rx="1.5" fill="none" stroke="currentColor" />
        <path
          fill="none"
          stroke="currentColor"
          d="M5.5 5.5V4A1.5 1.5 0 0 1 7 2.5h7A1.5 1.5 0 0 1 15.5 4v7a1.5 1.5 0 0 1-1.5 1.5h-1.5"
        />
      </>
    ),
  },
  check: {
    viewBox: '0 0 18 18',
    body: (
      <path
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.4"
        d="m4.5 9.5 3 3 6-7"
      />
    ),
  },
  // The ••• pill's three dots: r 3 at x 6, 14 and 22.
  more: {
    viewBox: '0 0 28 28',
    body: (
      <path
        fill="currentColor"
        d="M9 14a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm8 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm5 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"
      />
    ),
  },
  'sort-down': {
    viewBox: '0 0 18 18',
    body: (
      <path
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.3"
        d="M9 4v10M5 10l4 4 4-4"
      />
    ),
  },
  'sort-up': {
    viewBox: '0 0 18 18',
    body: (
      <path
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.3"
        d="M9 14V4M5 8l4-4 4 4"
      />
    ),
  },
};

interface FinancialsIconProps extends Omit<SVGProps<SVGSVGElement>, 'viewBox'> {
  name: FinancialsIconName;
}

/** Decorative by default; give it an `aria-label` and `role="img"` where it carries meaning. */
export function FinancialsIcon({ name, ...props }: FinancialsIconProps) {
  const icon = FINANCIALS_ICONS[name];
  return (
    <svg viewBox={icon.viewBox} aria-hidden="true" focusable="false" {...props}>
      {icon.body}
    </svg>
  );
}
