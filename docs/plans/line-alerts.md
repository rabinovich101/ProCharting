# Plan: alerts that follow a drawn line

Status: A, B, C and D done and deployed. Written 2026-12-11.

Goal: an alert made on a drawn line compares the price with the line itself. Dragging or
reshaping the line moves the alert with it; deleting the line deletes the alert. It works in the
open chart and, with **Send email** on, in `services/alerts` when no chart is open.

Owner decisions (2026-12-11): every line drawing, flat and sloped; deleting a line deletes its
alerts.

## Where things stand

- An alert compares a source (price, volume, an indicator line) with a fixed `value` or with
  another source (`ChartAlertComparator`, `features/chart/lib/chart-alerts.ts`). Nothing links an
  alert to a drawing. An alert made at a line's price keeps that number after the line moves.
- The selected-drawing toolbar's alarm button (`selected-drawing-toolbar.tsx`, menu `alert`) has
  Condition, Frequency, Message and **Create alert**. It only sets `drawing.alertEnabled`. Nothing
  reads that flag: no alert is saved, nothing is evaluated, nothing appears in the Alerts list.
- A drawing anchor is `{ logicalIndex, price, time }`. The chart places it by bar count, not by
  clock time: `getLogicalIndexAtTime` (`features/chart/lib/drawing-anchors.ts`) binary-searches
  the loaded bars and extrapolates past either end at a spacing measured off the last 200 bars.
  On stocks, closed sessions are not bars, so a sloped line's price on a bar depends on how many
  bars lie between its anchors. A server that interpolated by clock time would disagree with the
  chart across every night and weekend.
- Line geometry by kind (`features/chart/lib/drawing-geometry.ts`):
  - `horizontal-line`, `cross-line`: one price everywhere.
  - `horizontal-ray`: one price from the anchor's bar to the right.
  - `trend-line`, `info-line`, `trend-angle`, `arrow`: the segment between two anchors, extended
    by `drawing.extend` (`trend-line` only; the others never extend).
  - `ray`: from the first anchor through the second, to the right.
  - `extended-line`: through both anchors, both ways.
  - `regression-trend`: its stored anchors hold the fitted start and end prices; a segment.
  - `parallel-channel`: a base line (anchors 1-2) and a rail shifted by the third anchor's
    distance from the base, plus the 0.5 midline; `drawing.extend` applies to all three.
  - `flat-top-bottom`: a sloped line (anchors 1-2) and a flat line at anchor 3's price, both
    between the first two anchors' bars.
  - `disjoint-channel`: two independent segments (anchors 1-2 and 3-4).
  - `vertical-line` has no price; it is out of scope.

## Decisions

1. **A line is a comparator.** New comparator kind
   `{ kind: 'drawing', drawingId, rail, label, line }`. `line` is the geometry the server needs:
   `{ shape: 'flat' | 'segment', anchors: [{ time, price }, ...], extendLeft, extendRight }`,
   where a channel is stored as the one rail the condition uses (`rail`: `base`, `offset`,
   `middle`, `top`, `bottom`, `first`, `second`). A channel's Entering, Exiting, Inside and
   Outside Channel operators take two rails of the same drawing as `lower` and `upper`.
   Storing the rail's own two points keeps one evaluator for every kind.
2. **One line function, shared.** `lineValueAtBar(line, candles, intervalMs, barIndex)` lives in a
   new `features/chart/lib/chart-alert-lines.ts`. It maps each anchor's `time` to a bar index with
   the same `getLogicalIndexAtTime` the chart draws with, then interpolates by bar index. It
   returns `undefined` outside the line's extent (a non-extended segment after its second anchor,
   a ray before its start), so the condition is simply not met there, as on the chart where the
   line is not drawn. `services/alerts` imports it by relative path, as it imports
   `chart-alerts.ts`, so the chart and the server cannot drift.
3. **The browser keeps the stored line current.** When a linked drawing is created, dragged,
   reshaped, its anchors edited in Settings, or moved by undo/redo, the workspace rewrites the
   `line` of every alert that names the drawing (one `updateAlert` per alert, after the drag
   ends, not on every pointer move). That is an evaluation change, so the alert re-arms
   (`triggerCount` 0, prior values cleared), and sync pushes it to the account for the server.
   While a drag is in progress the open chart already evaluates against the live drawing.
4. **The browser evaluates against the live drawing.** `chartAlertSnapshots` adds one value per
   linked line per pane: `drawing:<id>:<rail>` at the current and the previous bar, computed with
   `lineValueAtBar` on the pane's loaded bars. The comparator reads that key. When the pane does
   not show the drawing's symbol, the stored `line` and the pane's bars give the same answer.
5. **The server counts bars.** For each series with a line alert, `services/alerts` keeps the
   bars from the earliest anchor time to now in memory: one paged fetch through the app's candle
   routes (`endTime` paging, at most 20,000 bars a series), then the existing two-bar read each
   pass appends or replaces the newest bar. Anchors older than the cap are extrapolated at the
   measured spacing, as the chart does past its loaded range. A restart refetches.
6. **Deleting a line deletes its alerts.** Every path that removes a drawing (Delete, the
   toolbar's trash, Object tree, Remove drawings, symbol-wide clears) deletes the alerts that
   name it, after a confirm that says how many alerts go with it. Undo restores the drawing, not
   the alerts; the confirm says so.
7. **Entry points.** The toolbar's alarm button opens the real **Create alert** dialog with
   Price, Crossing, and this line as the comparator (TradingView's "Add alert on Trend Line").
   The fake Condition/Frequency/Message menu goes; `alertEnabled`, `alertCondition`,
   `alertFrequency` and `alertMessage` stay in the drawing type for stored layouts and are no
   longer shown. The dialog's comparator list gains the pane's lines by name ("Trend Line",
   "Parallel Channel · Upper"). The alarm button shows as active when the line has an alert.
8. **Scope limits.** Price-pane drawings only (a drawing on an RSI pane compares an indicator the
   server cannot compute). Lines on a ratio or breadth symbol stay browser-only, as today for
   those symbols. `vertical-line` gets no alarm button.

## Risks

- **Old tabs.** The alerts parser rejects an unknown comparator kind and, with it, the whole
  stored payload. A tab still running the previous release would read the new payload as empty
  and could write back only its own alerts. The account copy is the backstop: the next pull in a
  new tab restores them. Part A checks this path in a test before anything ships.
- **Bars the browser has not loaded.** If an anchor lies before the chart's loaded history, the
  chart extrapolates and the server (which fetched that far) interpolates real bars, so the two can
  differ until the chart loads that history. The server's answer is the correct one.
- **Line on another timeframe.** An alert keeps the interval it was made on; the line's price on
  that interval's bars is what counts, also when the chart now shows another timeframe.

## Work, in parts

### A. Domain: the line comparator — done

- [x] `bar-index.ts`: the logical-index axis (`getLogicalIndexAtTime`, `getTimeAtVirtualIndex`)
      moved out of `drawing-anchors.ts` with no imports, so the service can load it.
- [x] `chart-alert-lines.ts`: `ChartAlertLine` (one or two points, `extendStart`, `extendEnd`),
      `getChartAlertLineValueAtBar`, the parser, the frame key. `drawing-alert-lines.ts`:
      `getDrawingAlertLine(drawing, rail, candles, intervalMs)` and the rails per kind (browser
      only).
- [x] `chart-alerts.ts`: comparator kind `drawing` in the type and parser;
      `readComparatorValue` reads `drawing:<id>:<rail>`; the summary says the line's label.
      `canEmailChartAlertConditions` still refuses it: that moves to C, when the server can
      compute lines. The dialog keeps a line comparator it is given.
- [x] Service: the Dockerfile copies the two new files; the CI path filter lists them.
- [x] Tests: every line kind and rail against `getDrawingRenderedSegments` on session-gapped 1D
      and 4H bars, a future anchor included (two planted bugs both fail it); extents; parser
      round trip and rejects; a line alert through the account row, and the account restoring
      it after an older tab wiped the local copy (nothing marks it deleted).

### B. Browser: link, follow, delete — done

- [x] Each pane's alert snapshot carries its bars and interval; the hook computes a line's price
      from the alert's stored points (the same function the server will use), not from the live
      drawing. Decision 4 changed: the chart and the server read one thing, so they cannot
      disagree; during a drag the alert keeps the old line until the drag ends.
- [x] A drawing edited after an alert was last saved (`updatedAt`, stamped by drags and settings
      edits) is re-read into the alert once any drag has ended. A first version remembered each
      line's shape when first seen and missed an edit made soon after the alert was created;
      comparing edit times has no such window and survives a reload.
- [x] Deleting a line deletes its alerts, in `setDrawingsWithHistory`, which every user delete
      goes through. Decision 6 changed: no confirm. The owner chose "delete the alert too", and a
      confirm would have had to intercept five delete paths; undo restores the line, not the
      alerts (noted in the feature map).
- [x] Design flow: gallery `chart-alerts.html` § Alert on a drawn line (a line comparator, a
      channel condition, the alarm button with and without an alert, both themes); DESIGN.md
      **Alerts on drawn lines**. A channel line's name leads with its place
      (*Upper · Parallel channel*) so a narrow field still shows which line.
- [x] The alarm button opens the dialog as Price Crossing the line; only line drawings on the
      price pane offer it; the old Condition/Frequency/Message menu is gone.
- [x] E2E `chart-alerts.spec.ts -g "drawn line"`: alarm → dialog with the line → fires; Settings →
      Coordinates → Ok moves the line, the stored line follows and the alert re-arms; Delete
      drawing deletes the alert. It uses the suite's crypto fixture; session gaps are covered by
      the unit test. Disabling the follow step or the delete step fails it.

### C. Server: lines in `services/alerts` — done

- [x] `src/bar-history.ts`: bar times per series from the oldest line point, paged back with
      `endTime` (1,000 a page, cap 20,000), advanced by each pass's two-bar read; a read that no
      longer overlaps drops the history so the next pass reloads it. In memory; a restart pages
      again. `fetchLatestBar` now also returns the read's bar times.
- [x] Evaluation adds `drawing:<id>:<rail>` at the newest bar (`lineValuesAt`), from the same
      `getChartAlertLineValueAtBar` the chart uses. `canEmailChartAlertConditions` accepts line
      comparators, so the dialog's *Send email* works for line alerts.
- [x] The Dockerfile copies `timeframes.ts`; the CI filter lists it.
- [x] Tests (`tests/lines.test.mts`): paging stops at the oldest point and at the listing, the
      cap, a failed page, append and gap, a sloped line on paged bars equals the whole series,
      and a full pass that fires a line alert and re-arms after the line moves. Three planted
      bugs each fail them. Live check: paging AAPL 1d and 1h and BTCUSDT 1h from tradingvoo.com
      matches one large read bar for bar.

### D. Verification

- [x] Combination test `test:chart-alert-line-matrix`: every line drawing and channel line (21
      drawings; one drawn into the future, one with its midline hidden, one 2,200 bars back on
      crypto) on stock 1D, stock 4H and crypto 1m bars, every comparison operator, every channel
      operator between two lines and between a value and a line, a line ANDed with volume, Once
      and Every time: 1,970 alerts, run through the chart's evaluation and `AlertEvaluator` and
      checked against prices read off the painted segments. Five planted bugs each fail it.
- [x] It found two faults, both fixed:
      - A channel with its midline hidden still offered *Middle*. Now offered only while drawn.
      - A parallel channel drawn into the future with its width point between its points: the
        alert stored the rail's distance as a fixed price, but the chart measures it on the bars
        at hand, and on a stock the projected bars move as real ones arrive. The rail and midline
        now store the width point (`ChartAlertLine.shift`), and the price function measures it
        per bar as the painter does.
- [x] E2E every line drawing: alarm → dialog on that line → create → Settings → Coordinates
      moves the alert → Delete drawing and Remove drawings delete the alerts; a vertical line,
      a rectangle and a fib retracement offer no alarm.
- [x] Live, 2026-12-12: `AlertEvaluator` on tradingvoo.com's BTCUSDT 1m bars with a sloped line
      1,500 bars long (its history paged to 2,000 bars) fired four times, each at a real crossing,
      and held a fifth inside the one-minute limit; each trigger queued its email.
- [x] Production, 2026-12-12, on the owner's account: a horizontal-line and a trend-line alert on
      BTCUSDT 1m fired and both emails arrived; the horizontal line, moved, re-armed and fired
      again and that email arrived. The email's unsubscribe link (fixed in #816) opens the confirm
      page and *Stop emails* turns email off for that alert. The test alerts were then deleted.
- [x] Feature map `.agents/skills/verify-procharting/features/chart.md`;
      `docs/architecture/chart-controls.md` § Chart alerts; `docs/architecture/alerts.md`.
