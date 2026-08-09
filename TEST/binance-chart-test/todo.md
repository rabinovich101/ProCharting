# Fix: drawings leak across symbols + Parallel Channel TradingView parity

Reported: "draw a parallel channel and lock it on one chart, go to another stock, the
channel is still there — this happens with all kinds of drawings. Also the parallel
channel itself doesn't behave exactly like TradingView."

## Root cause (verified)

`ChartDrawing` (`app/page.tsx:468`) carries **no instrument identity** — only `paneIndex`
and an optional `indicatorId`. So:

- `procharting.drawings` (`app/page.tsx:1009`) is one un-namespaced localStorage bucket.
- The hydrate effect (`app/page.tsx:11880`) has an empty dep array — it runs once on mount
  and never reacts to a symbol change.
- `selectSymbolSearchOption` (`app/page.tsx:20105`) swaps `pane.symbol` and has no drawing
  side effects at all.
- Every consumer filters on pane + timeframe only, never symbol: render `:18185`,
  hit-test `:14633`/`:14651`, object tree `:24559`, pane counts `:21766`/`:21768`.

**`locked` is a red herring.** Lock has zero effect on persistence or any render filter; it
only blocks the four *deletion* paths. So an unlocked stray can be erased after switching
symbols, while a locked stray answers every delete attempt with "Unlock drawing to delete
it" and visibly persists. Lock doesn't cause the leak — it removes the escape hatch from it.

## Plan

### Phase 1 — symbol-scope the drawings
- [x] Add `symbol: string` to `ChartDrawing`
- [x] Stamp it in `createChartDrawing` from `paneStatesRef.current[paneIndex]?.symbol`
- [x] Sanitize on load in `sanitizeSavedDrawings`
- [x] Add `shouldRenderDrawingForSymbol` next to the timeframe gate
- [x] Apply at all consumers, using each pane's own symbol (multi-pane safe)
- [x] Clear `selectedDrawingId` + `pendingDrawing` on symbol change
- [x] Lazy migration for symbol-less drawings on the `[chartPanes]` effect, which already
      waits for `pane.candles.length` so the symbol is settled

### Phase 2 — escape hatch
- [x] Wire the dormant `syncGlobally` field to a "Show on all symbols" row in the ⋯ menu

### Phase 3 — Parallel Channel parity
- [x] Rubber-band base-line preview from the second click (channels were the only
      multi-click tools rendering nothing until the final click)
- [x] Hide the dead arrow-end controls in both settings panels — the painter already
      suppresses arrow ends for channels, so the toggles did nothing
- [ ] **Blocked:** width-preserving endpoint drag · middle-line toggle + default ·
      extend left/right · background option · clickable interior.
      TradingView now gates the parallel channel behind "Join for free", so live ground
      truth could not be captured. These need TV's actual behaviour before implementing —
      guessing would be worse than leaving them.

### Phase 4 — verification
- [x] Symbol scoping verified in-browser: locked channel on BTCUSDT disappears on ETH
      (pane count 0), returns on BTC, survives reload
- [x] "Show on all symbols" verified both directions (pane count 1 ↔ 0)
- [x] Preview + removed arrow controls verified visually
- [x] `npm test` (exit 0) and `npm run build` both pass; `ARCHITECTURE.md` updated

## Review

**The reported bug is fixed and its cause was not what it looked like.** `ChartDrawing`
carried no instrument identity at all, so `procharting.drawings` was one global bucket
shared by every symbol; the hydrate effect had an empty dep array and the symbol-change
path had no drawing side effects. Every tool leaked, not just channels.

`locked` was a red herring — it has zero effect on persistence or any render filter. It
only blocks the four deletion paths, so a locked stray refuses "delete" on the wrong
symbol while an unlocked one can be erased. Lock didn't cause the leak; it removed the
escape hatch from it.

Fix: one `symbol` field, one predicate (`shouldRenderDrawingForSymbol`) mirroring the
existing `shouldRenderDrawingForTimeframe` gate, applied at each consumer against *that
pane's* symbol. The dormant `syncGlobally` field — already in the type, already
sanitized, already defaulted false, previously read only by a test attribute — became the
"Show on all symbols" opt-in.

Two traps worth recording. Migrating symbol-less drawings inside the hydrate effect would
have silently mis-tagged them: React runs effects in declaration order, so drawings
hydrate *before* the layout/`?symbol=` restore, when `pane.symbol` is still the default.
Stamping instead rides the `[chartPanes]` effect that waits on `pane.candles.length`.
And a `done` migration flag would have been worse than none — written during that same
first flush it would mark the migration complete having migrated nothing; the
`symbol === ''` test is self-limiting and needs no flag.

Parallel channel: two divergences were fixable without TradingView (missing preview, dead
arrow controls). The rest genuinely depend on TV's behaviour, which is now behind a
signup wall — left unimplemented rather than guessed.
