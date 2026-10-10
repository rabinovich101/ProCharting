/**
 * Lake daily closes for `GET /financials`: the closes at each period end and the latest settled
 * close, which the app's ratio tabs price their rows with. The wire shapes mirror
 * `app/procharts/types/financials.ts` (the scanner image does not contain the app); they live here
 * rather than in `financials-endpoint.ts` because `financials-db.ts` needs them too.
 */

/** The last New York session on or before a requested date, from `public.market_candles` (1d). */
export interface FinancialsCloseAtDate {
  /** The date asked about (a period end), `YYYY-MM-DD`. */
  asOf: string;
  /** The bar's New York trading date, `YYYY-MM-DD`; on or before `asOf`, possibly much earlier. */
  date: string;
  close: number;
}

/** The latest settled session: before New York today, or today's SIP row from 16:30 New York. */
export interface FinancialsSettledClose {
  /** New York trading date, `YYYY-MM-DD`. */
  date: string;
  close: number;
}

/** Closes from `public.market_candles` (venue `stocks`, interval `1d`) for one directory symbol. */
export interface FinancialsPrices {
  /** The lake series read: the directory key (`BRK.B`, never `BRK-B`). */
  symbol: string;
  /** One per requested date that has a bar on or before it, ascending by `asOf`. */
  closes: FinancialsCloseAtDate[];
  latest: FinancialsSettledClose | null;
}

/** A candidate for the settled close: today's bar (if stored) and the previous session's. */
export interface SettledCloseCandidate {
  /** New York trading date: a 1d key sits at the session open, so its UTC date is the session's. */
  date: string;
  close: number;
  sourceProvider: string | null;
}

export interface NewYorkClock {
  /** New York calendar date, `YYYY-MM-DD`. */
  today: string;
  /** `Date.parse(today + 'T00:00:00Z')`: the lowest 1d key of today's bar. */
  todayStartMs: number;
  tomorrowStartMs: number;
  /** Minutes since New York midnight. */
  minutesOfDay: number;
}

/**
 * The lake stores a SIP daily bar only once the session closed 15 minutes ago
 * (`ALPACA_SIP_DELAY_MS` in services/market-data), so from 16:30 today's SIP row is final. A
 * Yahoo row for today may still be the forming bar at any hour.
 */
export const SETTLED_SIP_MINUTES = 16 * 60 + 30;
/** The share of the app's 4 s scanner timeout a whole request may spend before the prices read. */
export const PRICES_DEADLINE_MS = 3_000;
export const PRICES_MAX_BUDGET_MS = 1_500;
/** Below this the read is skipped and answered `pending`: a cold read would only time out. */
export const PRICES_MIN_BUDGET_MS = 300;

const DAY_MS = 86_400_000;

const NEW_YORK_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  // `hour12: false` can print midnight as 24.
  hourCycle: 'h23',
});

export const readNewYorkClock = (nowMs: number): NewYorkClock => {
  const parts = Object.fromEntries(
    NEW_YORK_TIME.formatToParts(nowMs).map((part) => [part.type, part.value]),
  );
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const todayStartMs = Date.parse(`${today}T00:00:00Z`);
  return {
    today,
    todayStartMs,
    tomorrowStartMs: todayStartMs + DAY_MS,
    minutesOfDay: Number(parts.hour) * 60 + Number(parts.minute),
  };
};

/**
 * Today's bar only when it is the SIP row and New York time is 16:30 or later; otherwise the
 * previous session. `candidates` are newest first, none after today.
 */
export const chooseSettledClose = (
  candidates: readonly SettledCloseCandidate[],
  clock: NewYorkClock,
): FinancialsSettledClose | null => {
  const settled = candidates.find(
    (candidate) =>
      candidate.date < clock.today ||
      (candidate.date === clock.today &&
        candidate.sourceProvider === 'alpaca_sip' &&
        clock.minutesOfDay >= SETTLED_SIP_MINUTES),
  );
  return settled ? { date: settled.date, close: settled.close } : null;
};

/**
 * The prices read's statement timeout: `min(1500, 3000 − elapsed)`, so a request that spent its
 * time waiting for a connection or on cold documents still answers inside the app's timeout.
 * `null` under 300 ms: skip the read and answer `pending`.
 */
export const resolvePricesBudgetMs = (startedAtMs: number, nowMs: number): number | null => {
  const budgetMs = Math.floor(
    Math.min(PRICES_MAX_BUDGET_MS, PRICES_DEADLINE_MS - (nowMs - startedAtMs)),
  );
  return budgetMs < PRICES_MIN_BUDGET_MS ? null : budgetMs;
};
