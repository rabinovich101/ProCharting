# Launcher smoke result

Command: `run-chart-benchmark.mjs --venue=stocks --suite=unique --seconds=3 --market-state=closed`
with this directory as `--output-dir`. The dedicated measurement browser had already closed.

- Launcher start: **2026-09-12 10:16:42.906 UTC**.
- Recorded finish: **2026-09-12 10:16:58.847 UTC**; process exited with code **1**.
- Production health: HTTP **200**, status **ok**, SHA
  `0dd93dc0ac1bfeb40c6aaf53227a3687b8e0eb2a`.
- Launcher checkout: `160a4074cef716dcf135d705e1aed56e92b3af1a`.
- Chromium: **151.0.7922.34**, viewport **1920x1080**, DPR **1**, visible tab.

The launcher successfully created its isolated browser, authenticated through the real UI,
verified Auto-save was off, recorded health metadata, and started the selected harness.
The setup record confirmed **0 active indicators**.

The sixteen-pane unique-stock configuration phase ran from **10:16:49.457** to
**10:16:56.840 UTC** (**7.383 seconds**). It recorded **26 HTTP 429 responses**, all from
`/api/stocks/stream`. The phase also recorded **30 candle HTTP 200 responses**, no failing
ordering/OHLC checks on available bodies, **0 page errors**, **30 aborted requests**, and
**16 canvases**. Two response bodies were unavailable for validation.
No response bodies were pending at the recorded phase end. Aborted requests during symbol
and timeframe changes are tracked separately from the confirmed HTTP rate-limit responses.

The HTTP-error guard rejected further escalation after the configuration phase. No repeated
idle/interaction samples, resize sample, or normal one-pane cleanup measurement followed.
This is a failed workload check with successful launcher failure handling; it is not evidence
that sixteen unique stock charts passed steady-state usability testing.

The sequence changes symbol and timeframe per pane in rapid succession. The result therefore
demonstrates rate limiting during configuration/reconnection churn in one fresh browser,
rather than measuring sixteen independently established live feeds. The market was closed.
Diagnosing the precise source of rejected stream requests requires correlation with server
admission/reconnection behavior; these observations alone do not establish its root cause.

The launcher terminated its owned browser and removed its private profile. Subsequent checks
found **0 matching temporary profiles** and **0 matching browser processes**. Only aggregate
JSONL, metadata, and this findings document remain. No screenshots or auth exports were saved.

Evidence: [metadata.json](metadata.json) and [stocks-unique.jsonl](stocks-unique.jsonl).
