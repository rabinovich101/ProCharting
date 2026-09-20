# HANDOFF — the legend's `Delayed` chip

Written 2026-09-20. Read this before touching `isPaneTailStale`.

## 1. What exists right now

| Where | What |
|---|---|
| `main` | The chip, merged as **#457** (`f6ff925`). **It is defective — see §2.** |
| `claude/pane-delayed-fixes` (PR **#461**) | Fixes 4 *other* defects. Correct, tested, rebased. **Not merged** — CI is blocked, see §6. |
| Not written | The real fix. See §4/§5. |

**The feature:** a `Delayed` chip beside the symbol in the instrument legend, meaning *"the market
is open but this pane is painting a bar whose interval already closed."* It exists because the
opening-bell bug (#454) left a pane showing the previous session's OHLC beside a green
"Market open" dot, with nothing to say so.

Code: `isPaneTailStale` in `app/procharts/features/chart/lib/candle-series.ts`,
rendered in `features/chart/components/instrument-legend.tsx`.
Spec: `design/DESIGN.md` → "Market session" → `session-delayed`;
gallery `design/gallery/components/market-session.html`.

## 2. What is wrong with it (all live on `main` today)

All three were confirmed by adversarial review against **live Yahoo data**, not by reasoning.

**A. Thin symbols light it for most of the session — CRITICAL.**
"No bar for this interval" is indistinguishable from "the feed is dead". Measured: **PBJ showed
`Delayed` for 234 consecutive minutes** on 1m (2026-09-16), and its **1D pane for 43 minutes after
the opening bell** (2026-09-14), because nothing had traded yet. Feed perfectly healthy throughout.

**B. Commodity/bond futures light it every weekday — CRITICAL.**
Yahoo reports a 24-hour `regular` window for `=F` symbols, but CME halts 17:00–18:00 New York.
Nothing in the app models the halt, so every `GC=F` / `CL=F` / `ZB=F` pane shows `Delayed`
**21:01:30Z–22:00Z daily** on 1m–1h.

**C. It goes dark during the outage it exists to report — MAJOR.**
The guard "an unreported session is not `regular`" means *no session report ⇒ never stale*. But the
session report comes from **the same Yahoo upstream whose failure the chip reports**: when Yahoo
returns the empty-chart shape, `loadSessionChartShared` rejects, the relay swallows it
(`app/api/stocks/stream/route.ts:189`, *"Session labels are optional"*), `stockSessions` stays
undefined, and the chip stays dark beside a green dot and a months-old price.
Also: `stockSessions` is never cleared or aged, so a report stuck at `closed` from before an outage
keeps it dark through the following session.

Net effect: **noisy when healthy, silent when broken.** By the design's own rule ("a chip that
lights routinely is worse than no chip"), this is currently net-negative.

Related, pre-existing, same family: `getMarketSession` returns `'regular'` when Yahoo sends no
`currentTradingPeriod` (`app/procharts/app/api/stocks/_lib.ts:812-814`, *"some indices, some foreign
listings"*), and `stream/route.ts:188` sends it unconditionally — so such a symbol is judged 24/7.

## 3. THE TRAPS — read before designing anything

Four independent reviewers (two models, four lenses) converged on these. Each is **verified in
code**, not speculation. They are the reason the obvious fixes don't work.

**TRAP 1 — the confirmation signals do not discriminate.**
Do **not** build this on `pane.candlesConfirmed`, `pane.feedStatus`, `pane.confirmedThrough`, the
relay `status` event, `x-candle-confirmed`, `x-market-data-refresh`, or `X-Market-Data-Tail-State`.

> An empty tail refresh scores `fresh-unverified` (`services/market-data/src/gapfill.ts:527-534`),
> and `server.ts:540` renames it `fresh` on the only header the client parses
> (`app/procharts/lib/market-data.ts:202-210`).
> **A dark Yahoo and a healthy thin symbol are byte-identical on the client.**

This kills the intuitive "clock + confirmation" fix. It was my proposed fix; it is wrong.

**TRAP 2 — `fresh-unverified` is not trouble, and per-request use of it lights the chip forever.**
`gapfill.ts:146-152` states in its own comment that this state is what *"a delisted symbol answers
forever and its chart is correct."* Worse, the mechanics:
- `procharting-app` runs `minReplicas 2`.
- `STOCK_STREAM_POLL_MS` (10s) **equals** `config.tailRefreshBucketMs` (10s), and poll phases are stable.
- A leg that loses the tail claim returns before any upstream call (`gapfill.ts:300-304`), so
  `failed=0, degraded=false, tailRows=0` → `fresh-unverified`.
- Claim mechanics: `gapfill.ts:316-320`, `db.ts:822-838`, `db.ts:859-861`.

⇒ **The losing pod scores `fresh-unverified` on every tick, forever, on a healthy feed.** A naive
mapping would light the chip permanently for half your users. A consecutive-tick counter does not
save it — the losses are consecutive by construction. Only a **shared receipt** (a DB row) survives.

**TRAP 3 — Alpaca masks the outage on the most-charted symbols.**
`services/market-data/src/upstream/stocks.ts:1378-1382`: the Alpaca leg runs whenever
`startTime < now-15min` (true for every 1m tail window), gated on `hasAlpacaIntradayAccess`. If
Yahoo goes empty but Alpaca returns settled SIP rows, `tailRows>0` scores a genuine `fresh` and the
chip stays dark. **A Yahoo-only outage on `AAPL` is caught by Alpaca or not at all.**

**TRAP 4 — a delisted symbol's chart is *correct*.** Anything that lights on "upstream stopped
answering" will light permanently on delisted symbols, whose charts are right. #462 establishes that
Yahoo's 404 for a delisted symbol is **byte-identical** to one for a bogus ticker, and that CCRN — a
months-stale symbol — still scores `fresh` because upstream answers with a frozen quote row.

## 4. What would actually work, and what it costs

The only approach that meets case C is a **shared feed receipt**: persist, in the lake, when
anything last *positively obtained provider rows* for a given (venue, symbol, interval), and carry
that to the browser as an **age**, not a per-request boolean. Then:

> delayed ⇔ nothing has vouched for this series in ~60s **AND** the newest bar's interval has closed.

Cost: roughly **eleven plumbing hops across two separately deployed images** (market-data service +
the app), including a new lake query over `market_fetch_windows`, a new response header, a new
snapshot-cache field, a new pane field, and wiring through the SSE relay. Sketch of the hops is in
the workflow output referenced in §7.

**And even then, Trap 3 still applies** — Alpaca masks Yahoo-only outages on plain US equities.

## 5. Recommendation

**Revert the chip from `main`**, then treat the receipt work as its own project.

Rationale: its purpose (case C) is unreachable with signals that exist client-side today; it
actively misinforms on thin symbols and futures right now; and the real fix is a cross-service
change that deserves a proper design pass with Traps 1–4 understood up front. When reverting,
correct `ARCHITECTURE.md` to say the affordance is **not implemented and why**, rather than
overclaiming a third time (it has already overclaimed twice — see §8).

If instead you want to keep something shipping now: **merge #461** (it removes 4 real defects and
adds none) and accept that A/B/C remain until the receipt lands. #461 is strictly better than `main`
— but it does not make the feature correct.

## 6. Practical blockers

**CI is red repo-wide — not a code problem.** The self-hosted runner (Proxmox **VM 104**,
label `procharts-ci`) has a **100% full disk**:

```
/dev/sda1   38G   38G   2.9M  100%  /
```

Every job fails `No space left on device`. Three branches are red; `main`'s last green was
2026-09-19 17:33. Breakdown: 136 Docker images (1 active, 19.7 GB), 137 volumes (12.2 GB, 6.9 GB
reclaimable), 396 build-cache entries (2.9 GB). Suggested, with the runner idle:

```bash
ssh proxmox 'qm guest exec 104 --timeout 600 -- /bin/sh -c "docker builder prune -af && docker image prune -af && docker volume prune -f && df -h /"'
```

**Security item, unresolved:** SSH to the runner guest `10.10.10.133` fails with
`REMOTE HOST IDENTIFICATION HAS CHANGED` (`~/.ssh/known_hosts:51`). I did **not** override it and
used the Proxmox guest agent instead. Plausibly benign (the guest is on DHCP, so the address may
now belong to a different VM) but a human should confirm before anyone trusts that key.

## 7. Evidence trail

- Review that found A/B/C, with live-data probes:
  `~/.claude/projects/-Users-olegrabinovich-Documents-ooo-ProCharting--claude-worktrees-bold-swanson-35b276/d3f41777-1670-4310-b109-94472130c575/subagents/workflows/wf_dfc6389d-afd/journal.jsonl`
- Design panel (4 approaches × 4 judges) with the eleven-hop plumbing sketch:
  `.../workflows/wf_a40fbaf9-99d/journal.jsonl`
- `todo.md` entries dated 2026-09-19 and 2026-09-20.

## 8. The recurring failure in this feature — worth knowing

Three separate `confirmed`-related doc claims went stale or were wrong here:

1. "A badge keyed off `candlesConfirmed` would be lit forever" — conflated the HTTP header
   (then always false) with the client field (routinely true, and it gates candle alerts).
2. The same justification rested on `staleSnapshotResponse` hard-coding `confirmed:false` — which
   **#458 then fixed**, making the stated reason false the moment it merged.
3. The clock-only condition was documented as "cannot be fooled" — Traps 1–4 show it can.

**Pattern:** a justification that leans on a *current bug elsewhere* expires when that bug is fixed.
A reason resting on what a value *means* does not. Prefer the latter in `ARCHITECTURE.md`.

Also: this feature's own promise in `ARCHITECTURE.md` ("stale panes remain visibly unconfirmed") was
false for months before anyone noticed, which is what started this work. Don't restate it until the
code keeps it.
