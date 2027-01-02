import { useEffect, useState } from 'react';

import { createPriceTick, nextPriceTick } from '@/features/chart/lib/price-tick';

// Which session a Yahoo-backed instrument is trading in (see app/api/stocks/_lib).
// Continuously-traded venues never leave 'regular'.
export type MarketSession = 'pre' | 'regular' | 'post' | 'closed';

export const MARKET_SESSION_LABEL: Record<MarketSession, string> = {
  pre: 'Pre-market',
  regular: 'Market open',
  post: 'Post-market',
  closed: 'Market closed',
};

/** How long the whole number keeps the tick's colour; TradingView's own 500ms. */
export const PRICE_FLASH_MS = 500;

// A price that shows its last move: the whole number takes the direction's colour for
// PRICE_FLASH_MS, then only the digits that changed keep it until the next change — see
// design/DESIGN.md "Price flash". The first paint has no direction, so give it a `key` where one
// place shows different symbols in turn.
export function PriceFlash({ value, text }: { value: number | null; text: string }) {
  const [tick, setTick] = useState(() => createPriceTick(value, text));
  const [settledId, setSettledId] = useState(0);
  const current = nextPriceTick(tick, value, text);
  // Adjusted while rendering, so the new digits never paint once in the old colours.
  if (current !== tick) setTick(current);

  const { id, direction, changedFrom } = current;
  useEffect(() => {
    if (direction === null) return;
    const timer = window.setTimeout(() => setSettledId(id), PRICE_FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [id, direction]);

  if (direction === null) return <span className="price-flash">{text}</span>;
  return (
    <span className={`price-flash is-${direction}${id === settledId ? '' : ' is-lit'}`}>
      {text.slice(0, changedFrom)}
      <span className="price-flash-tail">{text.slice(changedFrom)}</span>
    </span>
  );
}

// 12px session glyph: a dot for open/closed (the status-dot recipe), a sunrise for
// pre-market and a moon for post-market — see design/DESIGN.md "Market session".
export function MarketSessionGlyph({ session }: { session: MarketSession }) {
  return (
    <span
      className={`market-session-glyph is-${session}`}
      title={MARKET_SESSION_LABEL[session]}
      role="img"
      aria-label={MARKET_SESSION_LABEL[session]}
    >
      {session === 'pre' && (
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" aria-hidden="true">
          <path d="M1.2 9.6h9.6" />
          <path d="M3.5 9.6a2.5 2.5 0 0 1 5 0" />
          <path d="M6 1.3v1.4M2.4 2.9l1 1M9.6 2.9l-1 1" />
        </svg>
      )}
      {session === 'post' && (
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinejoin="round" aria-hidden="true">
          <path d="M9.6 7.3A4.1 4.1 0 0 1 4.5 2.2 4.1 4.1 0 1 0 9.6 7.3Z" />
        </svg>
      )}
    </span>
  );
}
