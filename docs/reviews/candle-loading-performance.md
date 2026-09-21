# Candle loading performance — system design review

Date: 2026-09-21 · Branch: `claude/candle-loading-perf-7e9e35` · Target: HON 1D on
`procharts.thefiscalwire.com`, reproduced from a 34 s screen recording.

## Verdict

**History paging is the problem**, and its dominant cost is not in the chart — it is the
server's cold path. (The opening load is not the bottleneck in this recording, but I measured
it at 0.87–2.1 s and did not audit it; for a snapshot-first design that is slower than it
should be and deserves its own pass.) A history page that the lake already holds
answers in **0.18 s**; the same page when the lake does not hold it takes **11.5–12.8 s
or fails with a 502 at a hard ceiling**. The client then walks backwards through that
path 120 bars at a time, serially, one request in flight.

## Measurements

### From the recording (5–10 fps frame analysis)

The left edge of the plot goes blank whenever the view extends before the oldest loaded
bar. Measuring the width of that blank region per frame across all 34.5 s gives this:

| Window | Blank left | Held for |
|---|---|---|
| 1.0 – 6.6 s | 257 px | **5.6 s** |
| 7.2 – 10.2 s | 257 px | **3.0 s** |
| 11.6 – 13.4 s | 257 px | 1.8 s |
| 16.4 – 20.3 s | 383 px | **3.9 s** |
| 20.6 – 26.8 s | 383 px | **6.2 s** |
| 27.9 s – end | 257 px | **≥ 4.0 s** (video ends still waiting) |

**About 24.5 s of a 34.5 s recording is spent frozen**, with the chart showing empty space.
The gaps between these rows are the user dragging; the rows themselves are the chart not
moving.

The widths are not arbitrary. Plugging the verified clamp formula into the measured plot
width (1482 px) predicts the blank at the zoom-out wall:

| Bars loaded `N` | Predicted blank | Measured |
|---|---|---|
| 300 | 388 px | **383 px** |
| 420 | 302 px | **306 px** |
| ~540–600 | 274–277 px | **257 px** |

So the long holds are the chart sitting against the zoom-out wall described in
*Why it is slow: the ratchet* below, waiting for a page that will move it. (The model is
not the whole story — the pan handlers bypass the clamp entirely (C7), which is why a
781 px blank appears at 13.6 s and why the implied `N` is not monotonic. The durations are
the robust part; the widths corroborate the mechanism.)

### Against the live endpoint

`GET /api/stocks?symbol=…&interval=1d&limit=…&endTime=…`

| Case | Result |
|---|---|
| Opening load (`limit=300&partial=true`) | 0.87 – 2.1 s, 200 |
| History page, **warm** (rows in lake) | **0.18 – 0.31 s**, 200 |
| History page, **cold** (rows absent) | **11.5 – 12.8 s**, 200 |
| History page, cold, isolated | **502 at a 14.17 s ceiling** |
| History page, cold, 6 in parallel | **6 / 6 502**, all at a **5.18 s** ceiling |
| Cold with `limit=3000` | 502 at 14.18 s — **cost does not scale with `limit`** |
| After one cold fill, `limit=3000` at same `endTime` | **0.31 s for 3000 bars** |

Four facts fall out of this, and they drive the whole design:

1. **Cold ≫ warm.** ~70×. Everything else is noise next to this.
2. **Cold cost is independent of how many bars you ask for.** A 120-bar cold page and
   a 3000-bar cold page both hit the same timeout. Asking for 120 buys nothing.
3. **One cold fill populates far more than the window requested** (≥ 3000 bars after a
   120-bar request). The fill is already bulk; only the *request* is small.
4. **Cold fills starve warm reads.** While six cold fills were in flight, a warm page
   that had been answering in 0.18 s took 4.1 s, and the opening load went 0.87 s →
   2.1 s. Cold requests hold a connection for 14 s each and the pool is shared.

> Caveat on method: these probes were issued against production and themselves caused
> the degradation in (4). Absolute numbers under real traffic will differ; the
> cold/warm *ratio* and the failure modes are the durable findings.

### What I could not pin down

The individual holds (1.8–6.2 s) are shorter than a measured cold page (11.5–12.8 s) and far
longer than a warm one (0.18–0.31 s), so no single regime explains all of them. The likely
reading is a mix: some pages genuinely cold, others warm-but-contended — I measured a warm
page degrading from 0.18 s to 4.1 s while other fills were in flight, and a real session also
runs SSE, quote polls and auth middleware that my `curl` did not.

What is not in doubt: the chart spends most of the recording waiting on the network, at a
wall it will not let the user past. Client-side request timing would settle the attribution.

---

# Findings

31 candidate findings were raised and independently attacked; **16 survived**. The 14 below
are those 16 with one duplicate merged and one folded into Tier 4 (no CDN in front of the
API); a further finding about opening-load preflight was immaterial to history paging. Two of
my own initial claims were among the refuted — see *Why it is slow* below. Each finding is
cited to a file and line.

## Server — the dominant cost

### S1. The 14.17 s wall is your own timeout  ·  `app/procharts/lib/market-data.ts:8`

```ts
const LAKE_TIMEOUT_MS = Number(process.env.MARKET_DATA_TIMEOUT_MS ?? 14_000) || 14_000;
// :270  AbortSignal.timeout(request.timeoutMs ?? LAKE_TIMEOUT_MS)
```

`MARKET_DATA_TIMEOUT_MS` is set nowhere in `infra/` or `.github/`, so 14 000 ms is live.
Caddy (`infra/proxy/Caddyfile.tmpl`) sets no read timeout, so nothing upstream competes.
14 000 ms + overhead = the measured 14.17 s, constant because it is a constant.

The `catch` collapses the `AbortError` into `null`, which `route.ts:340` cannot distinguish
from an unreachable lake — hence the bare **502**.

### S2. The lake's own budget is longer than the app's  ·  `services/market-data/src/gapfill.ts:396`

For a historical (`refreshTail: false`) range there is **no overall lake deadline**.
`fetchJson` retries up to 3×, each with its own `AbortSignal.timeout(12_000)`
(`config.ts:11`), plus 500 ms/1 s backoff and an honoured `retry-after` of up to 30 s.

So the app's 14 s sits **between 1× and 2× the per-attempt budget**. Any fill whose first
attempt does not land starts a second at ≥ 12.5 s and cannot finish before 14 s. That is
exactly the bimodal distribution I measured: **11.5–12.8 s success, or a hard 14.17 s wall.**

### S3. A timed-out fill is destroyed, not banked  ·  `services/market-data/src/server.ts:117`

This is the most important finding in the review.

`server.ts:918` passes `createDisconnectSignal(request, res)` into `getLakeCandles`; that
controller aborts on `res.once('close')`. When the app's fetch gives up at 14 s the socket
closes, the signal fires, and `gapfill`/`fetchJson` throw **before `upsertCandles` ever runs**.

**The fetched rows can be discarded rather than banked, leaving the next request equally cold.**

This produces two regimes in the measurements, and both were observed:

- **Recovered:** HON 502'd twice, then returned 200 in 0.17 s on retry — something banked the
  work (an adjacent range completing under `Promise.allSettled`, the earlier Mar-2024 fill
  covering the window, or the data-quality tail lane reaching it between probes).
- **Did not recover:** PNR and DOV each returned two consecutive 14.17 s 502s; CAT, MMM and
  ETN also 502'd on retry. For those symbols the deep history was not merely slow — it was
  **unreachable through the chart** for as long as I observed it.

The mechanism is verified in source; what is *not* established is which gap shapes fall into
which regime. That is worth determining, because the second regime is a permanent
availability hole, not a latency problem.

### S4. The fill runs entirely inside the request  ·  `app/procharts/app/api/stocks/route.ts:317`

The historical branch awaits the whole pipeline — read, plan gaps, provider fetch,
canonicalize, upsert, update ingestion state, re-read — before sending a byte.

The route **already owns** the out-of-band primitive: `continueAfterResponse` (`:259`,
wrapping Next's `after()`). It is called exactly once, at `:360`, on the *current-tail*
branch. The historical branch never uses it.

### S5. One cold fill is several serial upstream round trips  ·  `services/market-data/src/upstream/stocks.ts:812`

An Alpaca calendar call, then N Alpaca bar pages, then possibly a whole Yahoo fetch — all
sequential, all inside the response. This is what fills the 11.5–12.8 s.

### S6. Partial answers are gated off exactly where they are needed  ·  `services/market-data/src/server.ts:503`

```ts
const allowPartial = refreshTail && url.searchParams.get('partial') === 'true';
```

The opening load's graceful degradation depends on `partial=true` — but it is `&&`-gated on
`refreshTail`, and history pages send `refreshTail: false`. **The one path that needs a
bounded partial answer is the one path that cannot ask for it.**

## Client — the multiplier

### C1. Strictly serial, armed only after the blank is painted  ·  `chart-workspace.tsx:8457`

`reachedHistoryEdge = pane.viewRange.startIndex <= 0` — the fetch starts *after* empty space
is on screen. One page in flight per `symbol|timeframe`. No prefetch on approach.

### C2. Failures retry with no backoff, forever — or never  ·  `chart-workspace.tsx:8522`

```ts
} catch {
  historyBackfillRef.current.set(backfillKey, { loading: false, exhausted: false });
}
```

No backoff, no error surface, no timer. During market hours the 5 s quote poll re-renders and
re-arms the effect, so a permanently-cold symbol re-issues **full 14 s requests every 5 s**.
Outside market hours nothing re-renders, so it is never retried at all.

### C3. `exhausted` is sticky and over-eager  ·  `chart-workspace.tsx:8490`

Set on any empty-looking response, not only a proven feed edge, and never cleared for the
session. One bad response permanently disables history for that symbol until reload.

### C4. No loading state during an 11.5–12.8 s page  ·  `chart-workspace.tsx:8446`

The paging effect never sets `pane.loading`. **Blank space is the entire user-facing feedback.**
This is precisely what the recording shows, and it is why the chart reads as broken rather
than as busy.

### C5. S/R Vol walks to inception, 1000 bars at a time  ·  `use-support-resistance-sources.ts:32`

The `S/R Vol 300 20` study visible in the recording does **not** refetch on prepend — but its
*first* load is a serial walk back to inception at 1000 bars per page, and **each of those
pages can hit the cold path independently**. On a chart with this study enabled, that is a
second, concurrent chain of the same expensive requests.

### C6. Auto TL drives warmup to the 600-bar cap  ·  `indicator-warmup.ts:12`

The docstring states automatic trend lines are "outside this bound". They are not — Auto TL
pushes the pane's warmup to `MAX_INDICATOR_WARMUP_BARS = 600`, which raises `requiredBars`
and makes the *first* backfill page up to ~600 bars rather than 120. Comment and behaviour
disagree; one of them is wrong.

### C7. `startIndex` is never clamped to ≥ 0  ·  `chart-workspace.tsx:2616`

And the two pan handlers bypass `normalizeViewRange` entirely. This is why the view can sit
over empty space at all.

### C8. Every render marks the canvas dirty  ·  `chart-workspace.tsx:5045`

Unconditionally, so a prepend pays recompute and a full repaint in one synchronous turn.
Measured at tens of ms — real, but ~0.5 % of a cold page. Listed for completeness, not as a
cause.

---

# Why it is slow: the ratchet

My first reading was that the 120-bar page constant was the client-side villain. An
adversarial pass refuted that, and the corrected story is more interesting.

Every zoom path — `zoomPaneView` (`:7223`), wheel zoom (`:11676`), `applyMarqueeZoom`
(`:11545`), pinch (`:12889`) — clamps through `normalizeViewRange` (`:2606`) to:

```
maxVisibleBars = N + getFutureBarCapacity(N)       where N = candles loaded
getFutureBarCapacity(N) = max(120, N/4)            (verified: MIN_NAVIGATION_FUTURE_BARS = 120,
                                                    DEFAULT_LATEST_CANDLE_POSITION_RATIO = 0.8)
```

From the 228-bar default view with N = 300, the **widest reachable view is 420 bars — about
1.8×**. The user cannot ask for ten years in one gesture; the UI will not let them express it.

So the page size is not "failing to respond to a deep zoom". **The zoom is already throttled
by the loaded count.** The two form a ratchet:

```
   drag to zoom out  ──▶  hit wall at N + max(120, N/4)
            ▲                        │
            │                        ▼
   wall moves up          one history page (12 s cold / 0.2 s warm)
            ▲                        │
            └────────────────────────┘        ~14 turns to reach 2 500 bars
```

Each turn costs one round trip, and the user experiences it as the frozen blank region the
recording measures. **This is why fixing the page size alone does not fix the problem.**

### Corrected cost model

Reaching a ~2 500-bar (10-year daily) view, starting from the opening load:

| Configuration | Round trips | Why |
|---|---|---|
| **Today** | ~14 | first page ≈ 600 (Auto TL warmup, C6), then flat 120 |
| **Page sized to the view only** (R3 alone) | ~5 | page ≈ N/4 ⇒ N grows 1.25× per turn — geometric, but still a ratchet |
| **Clamp relaxed + page sized to the view** (R3 + R5) | **1** | the gesture expresses the whole range; one request answers it |

R3 alone is worth ~3×. **R3 and R5 together are worth ~14×.** They are one change, not two —
my earlier ordering of R5 as an optional extra was wrong.

Independently, S1–S4 decide whether each of those round trips costs 0.2 s or 12 s (or never
completes). The two axes multiply.

---

# Recommendations

### Tier 1 — correctness. These are bugs, not tuning.

**S3 · Bank the work before the deadline kills it.**
A timed-out fill currently discards everything it fetched, so repeatedly-cold symbols are
permanently unreachable. Persist what was fetched before honouring the abort, or run the
fill under a signal that is *not* tied to the client socket. Without this, every other
server fix is undone by the first timeout.

**C2/C3 · Stop the retry pathology.**
Add backoff and an error surface to the `catch`; stop setting `exhausted` on anything short
of a proven feed edge, and clear it on symbol/timeframe change. Today a cold symbol fires a
14 s request every 5 s during market hours and none at all after the close.

**S1/S2 · Reconcile the two deadlines.**
The app cuts the wire at 14 s; the lake has no overall deadline and can legitimately need
3 × 12 s + backoff. Give the lake a real deadline *below* the app's, so it returns a bounded
answer instead of being severed. Do not simply raise `LAKE_TIMEOUT_MS` — alone that converts
a 502 into a 30 s spinner.

### Tier 2 — the dominant latency win.

**S4 + S6 · Move the fill out of the request.**
On a historical lake miss: return **200** with whatever rows exist plus a coverage header,
enqueue the gap, and let the client fill in when it lands. The primitive already exists —
`continueAfterResponse` at `route.ts:259` — and is used on the current-tail branch but not
this one. This requires ungating `allowPartial` from `refreshTail` (S6).

Then wire the enqueue to the service that already exists for it: `services/data-quality`
has a `mode='history'` lane and a `priority_until` fast path, but `prioritizeActiveSeries`
(`services/data-quality/src/db.ts:155`) filters on `job.mode = 'tail'`, so a live chart
waiting on 2022 never promotes the history lane. Its README is explicit: *"History keeps its
own cadence entirely"* — measured at **26.5 h minimum for a tail sweep over 13 012 symbols;
initial history coverage takes longer.**

> **The architectural mismatch, in one line:** the chart request path performs,
> synchronously and on the critical path, exactly the work an existing background service
> was built to do out of band — and never hands off to it.

*Bound it:* promote history only for series with a live claim, and cap outstanding history
promotions, so a few zoomed-out users cannot starve tail freshness for everyone.

### Tier 3 — the round-trip multiplier. Ship R3 and R5 together.

**R3 · Size the page from the view.** Feed the actual head deficit,
`Math.max(0, Math.ceil(-pane.viewRange.startIndex))`, into `requestLimit` alongside the
existing width/warmup floor. Risk is lower than I first stated: the effect's deps are
`[chartPanes, paneWarmupKey]` and `chartPanes` already carries `viewRange`, so this reads
state the effect re-evaluates on anyway.

**R5 · Relax the zoom clamp** toward `getMaxVisibleBarsForWidth` so a gesture can express
intent, rendering the unloaded region as empty (it already does when `startIndex < 0`).

*This is the highest-risk item in the review.* The comments at `chart-workspace.tsx`
~8400–8437 say the clamp protects two invariants: the default view must not snap on the
first drag, and the exact margin test must not mistake a live-bar append for a pan.
Re-verify both before touching it. Note also that `bar-density.ts` cites
`research/tv-candle-load-report.md` for `TV_HISTORY_PAGE_BARS = 120` — but §5 of that report
measured **panning**, not zoom-out. TradingView parity is not an argument for the current
clamp in either direction.

### Tier 4 — worthwhile, smaller.

- **C4 · Show a loading state.** The paging effect never sets `pane.loading`; blank space is
  the only feedback during a 12 s page. Cheapest perceived-performance fix in the document.
- **C1 · Prefetch at `startIndex < 0.25 × candlesPerView`** instead of `<= 0`.
- **C5 · Bound the S/R Vol inception walk**, or defer it until the study is actually drawn —
  today it is a second concurrent chain of cold-capable requests.
- **C6 · Reconcile Auto TL's warmup** with the docstring that claims it is excluded.
- **Provider-fill concurrency cap** — six concurrent fills took a warm page from 0.18 s to
  4.1 s and the opening load from 0.87 s to 2.1 s.
- **Cache headers on `endTime` responses.** Lower value than I first thought: there is no
  CDN or edge cache in front of the API (`infra/proxy/Caddyfile.tmpl:21`), so this reaches
  only the browser cache. Use a short, revision-keyed TTL — never `immutable`, since splits
  and backfills do restate history.

---

# Checklist

Tier 1 first — without S3 the rest is undone by the first timeout.

- [ ] **S3** Persist a fill before the abort kills it; decouple the fill from the client socket — `services/market-data/src/server.ts:117`
- [ ] **C2** Backoff + error surface in the history `catch` — `chart-workspace.tsx:8522`
- [ ] **C3** `exhausted` only on a proven feed edge; clear on symbol/timeframe change — `:8490`
- [ ] **S1/S2** Give the lake a deadline below the app's 14 s; stop emitting bare 502s
- [ ] **S6** Ungate `allowPartial` from `refreshTail` — `services/market-data/src/server.ts:503`
- [ ] **S4** Historical lake miss → 200 + partial + coverage header + enqueue, via `continueAfterResponse`
- [ ] **R2** Let a live claim promote `mode='history'`, bounded — `services/data-quality/src/db.ts:155`
- [ ] **C4** Set `pane.loading` during a history page — `:8446`
- [ ] **R3 + R5** Size the page from `-startIndex` **and** relax the clamp — ship together
- [ ] **C1** Prefetch at `startIndex < 0.25 × candlesPerView`
- [ ] **C5** Bound or defer the S/R Vol inception walk — `use-support-resistance-sources.ts:32`
- [ ] **C6** Reconcile Auto TL warmup with its docstring — `indicator-warmup.ts:12`
- [ ] Cap provider-fill concurrency so cold fills cannot starve warm reads
- [ ] Determine which gap shapes recover after a timeout and which never do (S3, two regimes)
- [ ] Separate pass on the opening load (0.87–2.1 s measured, not audited)

## How to verify

1. **Endpoint** — cold vs warm page latency on a symbol with no deep history.
   Target: no chart request over ~1 s; **zero 502s**; a repeatedly-cold symbol converges
   instead of failing identically forever (that is the S3 regression test).
2. **Recording** — re-record the same HON 1D zoom-out and re-run the 10 fps blank-left
   analysis in this document. Target: no frozen interval over ~500 ms.
3. Per `CLAUDE.md`: verify with the `verify-procharting` skill plus Playwright/DevTools
   before merging, and update `ARCHITECTURE.md` if S4/R2 move the service boundary.

## What I would revisit as this grows

- **Intraday cannot use the same answer.** Deep-backfilling `1d/1w/1M` for ~13 k symbols is
  a few GB and clearly worth it; doing it for `1m` is not — the data-quality README already
  gates catalogue-wide intraday seeding behind `ALLOW_LARGE_BACKFILL`. Expect intraday
  zoom-out to stay on demand, which makes S4's graceful degradation the permanent answer
  there rather than a stopgap.
- **A range API instead of a backwards page walk.** The chart's real need is
  `(symbol, interval, tStart, tEnd)` — one range query. Expressing it as a reverse walk of
  `(limit, endTime)` pages is what creates the serial chain. R3+R5 make the existing shape
  behave; a range endpoint would make the pathology unrepresentable.
- **Provider budget becomes the binding constraint.** Once Tier 2 lands, the question stops
  being "why is this request slow" and becomes "who gets the next provider call". That wants
  explicit accounting and a `/status` figure for history-lane backlog, as the tail lane
  already reports `sweepAgeSeconds`.

## Assumptions and limits

- Measurements came from one client on one network against production, and were themselves
  load-generating. The **cold/warm ratio and the failure modes** are the durable findings;
  absolute milliseconds are indicative.
- The recording's 2.3–6.2 s stalls were not isolated to a specific cause (see above). Most
  likely warm-but-contended, but unproven.
- Round-trip counts in the cost model are derived from the verified clamp formula, not
  measured end to end.
- 16 of 31 candidate findings survived adversarial verification; 15 were refuted, including
  two of my own initial claims. Refuted material is deliberately absent.

## Method

- 10 fps frame extraction from the screen recording; blank-left width measured by candle-ink
  detection per column (`ffmpeg` + PIL).
- Direct latency probes against `https://procharts.thefiscalwire.com/api/stocks`.
- Source audit by 35 agents across four subsystems — server cold-fill, client paging/clamp,
  caching/dedup, render/indicator cost — each finding then checked by an independent agent
  prompted to refute it.
