# Pre/post-market price for stocks (TradingView parity, Yahoo data)

## Goal

For Yahoo-backed instruments (stocks + indices) show the **market session** and the
**extended-hours (pre-market / post-market) price** the way TradingView does:

- TV's chart legend carries a `statuses-pill` right after the symbol title: an 18px
  session glyph — sunrise for pre-market (`#EF6C00`), moon for post-market, filled
  dot for open, muted dot for closed — with a tooltip
  `"Pre-market · One update every 5 seconds · NASDAQ by Cboe One"`.
  (Captured live from `tradingview.com/chart/?symbol=NASDAQ:AAPL` at 08:32 UTC,
  pre-market. Classes: `marketStatusPre/Post/Open/Close-poFlIIKj`.)
- TV's symbol header prints the extended quote as a second block:
  `312.15 USD +2.77 +0.90%` labelled `Pre-market`, changed **against the last
  regular-session close** (309.38) — not against the previous day's close.

Yahoo serves all of this credential-free from
`v8/finance/chart/<sym>?interval=1m&range=1d&includePrePost=true`:
`meta.currentTradingPeriod.{pre,regular,post}` + `meta.hasPrePostMarketData` +
extended-hours bars in the series (`v7/finance/quote` and `quoteSummary` are 401 now).

**Out of scope (stated, not silently skipped):** plotting extended-hours *candles*
on the chart (TV's "Extended trading hours" session toggle). This change adds the
readout, not a new session mode for history.

## Checklist

### 1 · Propose (design flow stage 1)
- [x] `design/proposals/market-session.md` — anatomy, states, tokens, TV reference

### 2 · Draw (stage 2)
- [x] `design/gallery/components/market-session.html` — all 4 sessions, both themes
- [x] `.pc-session-*` recipe in `design/gallery/preview.css`
- [x] Card in `design/gallery/index.html`

### 3 · Review (stage 3)
- [x] Playwright screenshots of the gallery page (dark + light) vs the TV capture

### 4 · Promote (stage 4 = approval gate)
- [x] `market-session` component spec into `design/DESIGN.md` (frontmatter + prose)
- [x] Tokens: `--positive` open, `--warn` pre/post, `--text-muted` closed (no new tokens)

### 5 · Implement (stage 5)
- [x] `app/api/stocks/_lib.ts`: `includePrePost` option on `fetchYahooChartData`,
      `MarketSession` type, `deriveMarketSessionQuote()` (session + extended price,
      change vs last regular close)
- [x] `app/api/stocks/stream/route.ts`: poll with pre/post on, emit `session` SSE
      events alongside `bar` events; regular-session bars only keep feeding the chart
- [x] `app/api/stocks/snapshots/route.ts`: session field on each ticker entry
- [x] `app/page.tsx`: session state from the SSE relay; legend glyph + extended-hours
      chip; details block extended quote + real status line; watchlist row glyph
- [x] `app/globals.css`: token-pure styles for glyph + chip (`--warn` declared)

### 6 · Verify (stage 6)
- [x] `tests/stock-provider.test.mts` — session derivation (pre/regular/post/closed,
      change base, previous-day extended prints, symbols without extended data)
- [x] `pnpm test` green (stock-provider added to the `test` script — it was never run)
- [x] Playwright: app legend/rows/details vs gallery spec, dark + light
- [x] Grep gate: no new hex/rgba in changed CSS beyond the two `--warn` token values
- [x] Live check against TradingView during an actual pre-market session

### 7 · Ship (stage 7)
- [x] `ARCHITECTURE.md` synced ("Market Session and Extended-Hours Quote")
- [x] Deleted the proposal file, cleaned screenshots/scratch scripts
- [ ] Commit + push

## Review

### What changed

**Data — `app/api/stocks/_lib.ts`.** `fetchYahooChartData` takes an `includePrePost`
option, and the Yahoo meta parser now keeps `hasPrePostMarketData` plus
`currentTradingPeriod` (as `tradingWindows`, epoch ms). `getMarketSession()` resolves
`now` against those windows into `pre | regular | post | closed`; symbols Yahoo gives no
windows for stay `regular` rather than being reported shut.
`deriveMarketSessionQuote()` returns the session plus, in pre/post, the last extended
print with its change **against the last regular close** — TradingView's base, checked
live: TV quoted AAPL's pre-market as `312.15 +2.77 +0.90%` off the `309.38` close, and
the app printed the same numbers minutes later.

**Relay — `stream/route.ts`.** The 15-second Yahoo poll that already existed now asks
for pre/post data, so the readout costs no extra upstream request. Each poll emits a
`session` event per symbol next to the existing `bar` events, and bars run through
`isExtendedHoursCandle()` so extended prints never reach the candle series.

**Snapshots.** Each ticker entry carries `session` (free — it comes off the same meta).
The extended *price* deliberately does not go here: it would need an intraday request
per watchlist symbol, and the legend already gets it live from the relay.

**UI — `app/page.tsx` / `app/globals.css`.** The legend's hardcoded green dot became
`MarketSessionGlyph` (dot / sunrise / moon / muted dot, native `title` tooltip), followed
by a `PRE-MARKET 312.15 +2.77 (+0.90%)` chip while the symbol is in extended hours. The
right-bar details block repeats the extended quote under the regular one — TradingView's
symbol-header shape — and its status line now reports the real session instead of always
saying "Market open". Watchlist rows show the glyph in their leading 12px marker column
(table view) or after the ticker (compact view), only when the session is not regular.
Crypto venues are untouched: no session data means `regular`, i.e. the same green dot.

### One bug found and fixed mid-flight

With `includePrePost` on, the first cut filtered candles against Yahoo's *current*
windows only — so yesterday's post-market prints passed as regular bars, and the relay
pushed AAPL's 23:59 UTC print (volume 0) as the latest candle. `isExtendedHoursCandle()`
now matches on time-of-day, which covers every day in the 24-hour poll window. After the
fix the relay emits the true 19:59 UTC regular close (volume 949,562). Covered by tests.

### Follow-up (same session)

The details block showed the session name twice — a `PRE-MARKET` label beside the
extended price and the status line right under it. The label is gone; the extended
price now takes the direction tint alongside its change (`--positive`/`--negative`),
so colour marks the moving quote instead of a repeated word. The regular quote above
keeps its neutral price. Drawn into the gallery as a third card
(`details block — extended quote stacked under the regular one`) and specced in
`DESIGN.md` as `session-quote-details`, since the details variant had only existed in
prose before.

### Follow-up 2 — price tick flash

Live numbers changed silently, so nothing told the reader the feed was alive. Every
polled quote now flashes its direction on change: a 22% tint of `--positive`/
`--negative` fading out over a new `--motion-flash` (520ms ease-out) token. Lighter
than TradingView's solid success/danger block on purpose — on a dense violet list
several solid cells at once read as alerts, a soft tint registers peripherally.

Applied to watchlist rows (table + compact) and the details quotes including the
extended-hours one; the chart legend and price-scale label are excluded (they retick
many times a second on crypto — a strobe, not a signal). First paint never flashes,
and flashes never overlap: the charted symbol's row is fed by the live socket, so a
change arriving mid-flash is absorbed. Measured in the running app: 23 flashes in 25s
across 9 elements, smallest gap on a single element 1998ms — well over the 520ms
ceiling. `prefers-reduced-motion: reduce` removes the animation (verified:
`animation-name: none`).

**Build gotcha worth remembering:** the first cut animated `background` between two
`color-mix()` keyframes and rendered *nothing* in the app while working fine in the
gallery. Lightning CSS drops a `from` frame whose value is `color-mix()`, leaving
`@keyframes { to { background: none } }`. The fix — colour in a normal rule on a
`::before` layer, only `opacity` animated — is now what both the app and the gallery
use, and is documented in ARCHITECTURE.md so the next animation does not rediscover it.

### Notes / known drift

- Extended-hours **candles** are still not plotted; the series stays regular-hours only.
  That is TradingView's default too (ETH is an opt-in session setting) and it keeps this
  change to a readout. Plotting them is the natural follow-up.
- Indices report `hasPrePostMarketData: false`: they get the open/closed glyph, no chip.
- `--warn` existed in `design/tokens.css` and `DESIGN.md` but had never been declared in
  the app; it is now, with the same dark/light values. First consumer is this element.
- Pre-existing drift, not touched here: the gallery draws legend numbers in
  `--font-mono`, the app renders them in Rubik. The new chip follows its own row in each
  context, so it matches its siblings in both — but the legend row itself is off-spec and
  should be reconciled in a typography pass.

