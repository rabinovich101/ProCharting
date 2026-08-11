# Bar replay — TradingView parity

Reference: a 96-second screen recording of TradingView's Bar Replay on `BINANCE:BTCUSDT`,
frame-extracted to read every control, tooltip, menu, dialog and state. Live inspection of
tradingview.com was attempted and confirmed only one thing before hitting a wall: logged
out, TV serves the same "Unlock Bar Replay" paywall the app already shipped, and no
signed-in Chrome session was connected to this machine.

Scope decisions taken by the user: full intrabar "Update interval" exactly as TradingView,
and replay stays signed-in only. TradingView's Replay Trading strip is out of scope.

## Plan

**1 · Design (design/WORKFLOW.md stages 1–4)**
- [x] `design/proposals/bar-replay.md` from the template
- [x] `design/gallery/components/bar-replay.html` — toolbar (rest/hover/active/disabled),
      all three menus, Select-date modal, Leave dialog, start-point badge, veil, watermark
- [x] `.pc-replay-*` recipes + `.pc-menu-eyebrow` / `.pc-menu-glyph` in `preview.css`,
      card in `gallery/index.html`
- [x] Reviewed in both themes against the extracted frames; fixed the watermark glyph
      (filled disc, knocked-out chevrons) and a calendar grid overflow
- [x] Promoted into `DESIGN.md`; proposal deleted

**2 · State and truncation**
- [x] `lib/replay.ts` — `ReplayState`, speeds, cursor lookup, forming candle, advance
- [x] `displayPanes` memo wired into all six read seams; writers untouched
- [x] `shouldFollowLatestCandle` guard so live bars cannot scroll the chart during replay
- [x] View repositions and refits on every start-point change

**3 · Intrabar update interval**
- [x] Sub-bar fetch via the existing `fetchMarketCandles` (`endTime` + `limit`), cached and
      prefetched one bar ahead, evicted outside the cursor window
- [x] Playback timer honouring the nine reference speeds; auto-stop at the live edge

**4 · Chrome**
- [x] Floating toolbar, three menus, Select-date modal, Leave dialog with save/resume
- [x] `Shift+→` step and `Shift+↓` play/pause
- [x] Header button drives replay; the guest gate is unchanged

**5 · Canvas**
- [x] Picker line, future veil, `Re: Sat 27 Sep '25` axis badge, centred watermark
- [x] Drawings confirmed still visible past the cutoff

**6 · Verify**
- [x] `tests/replay.test.mts` — 40 assertions, wired into `pnpm test`
- [x] `tests/e2e/bar-replay.spec.ts` — 6 specs, all green
- [x] Colour gate, `tsc`, `next lint` clean; full unit suite green
- [x] Browser-verified in both themes on real Binance data

## Review

**The one idea the feature rests on.** `pane.candles` is read in ~200 places and written in
~9. Replay truncates from the *right*, which leaves index space untouched — bar 1 stays at
index 1, so every view range, drawing anchor and indicator series keeps its meaning and
only `candles.length` changes. That made it possible to leave every writer alone and insert
a single derived `displayPanes` layer between state and renderer. Six read seams point at
it; nothing below them knows replay exists. The alternative — threading a cursor through
every consumer — would have touched hundreds of call sites.

The cursor is stored as a **timestamp**, never an index, because history backfill prepends
pages and shifts every index underneath it.

**What live data proved.** Stepping a 1D BTCUSDT chart at a 1h update interval produced
open pinned at 30,466.93 across four steps while the low extended 30,372.48 → 30,278.08 and
the close moved independently — a real candle forming hour by hour. A replay cursor placed
on 2023-03-15 rendered O 24,670.41 H 25,196.97 L 23,896.95 C 24,285.66, matching Binance's
own bar for that date exactly.

**Two fixes the browser found that review would not have.**
- `focusReplayCursor` kept the trader's zoom, which on a fit-to-all chart meant a view range
  wider than the history behind the cursor — a screenful of dead space to its left. Now
  clamped to what actually exists.
- The toolbar docked 12px from the bottom of the chart cell, covering the canvas time-axis
  labels. It now clears the 38px axis first.

**One spec change back-ported.** The gallery drew the future veil as `--scrim`. On the light
canvas that reads as a selection, not as absent data — and the reference washes the future
*out*, toward the background. The implementation fades toward `--surface-0` at 62%, and
`DESIGN.md` plus the gallery page were updated to match rather than left to drift.

**Two things worth knowing for later.** Synthetic `mouseleave` does not reach React's
delegated handler, so the pane hover ref survives it — a legend read after a scripted
mousemove shows the hovered bar, not the cursor bar, and that cost a false alarm during
verification. And Playwright's default substring name matching makes `{ name: 'Play' }`
collide with "Replay speed" and "Close replay"; the transport locators need `exact: true`.

**Not built, deliberately.** TradingView's Replay Trading strip (paper trades placed inside
a replay) is a separate feature and was excluded up front.
