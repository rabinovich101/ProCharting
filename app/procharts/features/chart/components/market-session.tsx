import { useEffect, useRef, useState, type ReactNode } from 'react';

// Which session a Yahoo-backed instrument is trading in (see app/api/stocks/_lib).
// Continuously-traded venues never leave 'regular'.
export type MarketSession = 'pre' | 'regular' | 'post' | 'closed';

export const MARKET_SESSION_LABEL: Record<MarketSession, string> = {
  pre: 'Pre-market',
  regular: 'Market open',
  post: 'Post-market',
  closed: 'Market closed',
};

// Mirrors --motion-flash in globals.css: no flash starts while one is still running.
export const PRICE_FLASH_MS = 520;

// Flashes its own direction whenever `value` changes — see design/DESIGN.md
// "Price flash". Own component rather than a hook so it can be used inside the
// watchlist row map, and so a re-render that does not move the price is free.
// First paint never flashes: a value that just mounted has not changed.
export function PriceFlash({ value, children }: { value: number | null; children: ReactNode }) {
  const previousValue = useRef(value);
  const flashingUntil = useRef(0);
  const [direction, setDirection] = useState<'up' | 'down' | null>(null);

  useEffect(() => {
    const previous = previousValue.current;
    previousValue.current = value;
    if (value === null || previous === null || value === previous) return;

    // The charted symbol's row reads its price off the live socket, not the poll, so
    // on crypto it can move several times a second. Let a running flash finish rather
    // than restarting it — a pulse, not a strobe. The number itself always updates.
    const now = Date.now();
    if (now < flashingUntil.current) return;
    flashingUntil.current = now + PRICE_FLASH_MS;

    // Restart the animation even when the direction repeats: React keeps the same
    // node, and a class that is already there would not replay.
    setDirection(null);
    const frame = window.requestAnimationFrame(() => setDirection(value > previous ? 'up' : 'down'));
    return () => window.cancelAnimationFrame(frame);
  }, [value]);

  return (
    <span className={`price-flash${direction ? ` is-${direction}` : ''}`}>{children}</span>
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
