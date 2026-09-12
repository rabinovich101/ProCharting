# Repeating the single-screen chart benchmark

Run only when authorized. The launcher opens production in fresh, headed repository
Playwright Chromium. Keep it visible, with stable display scale, power, and network
conditions. Collect server metrics separately with UTC timestamps for correlation.

```bash
rtk node scripts/benchmarks/run-chart-benchmark.mjs --help
rtk node scripts/benchmarks/run-chart-benchmark.mjs --venue=stocks --suite=ramp,mixed,unique --seconds=12 --market-state=open
```

Only `TEST_EMAIL` and `TEST_PASSWORD` are selected from root `.env`; unquoted `#` remains
literal. The file is never modified. Login uses the real UI. Auto-save must already be off:
both launcher and harness check it and stop if enabled. They never save cloud layouts.

The default venue is `stocks`; `--venue=both` runs crypto then stocks sequentially.
Suites run without indicators: `ramp` increases from one to sixteen panes; `mixed` covers
supported timeframes across sixteen panes; `unique` combines sixteen symbols and mixed
timeframes. Sampling follows the harness. Keep suite order and settings consistent.

Reports default to a UTC-named directory under `docs/benchmarks/runs/`; override with
`--output-dir=PATH`, which must be empty. `metadata.json` records UTC times, settings,
browser version, suite exit codes, local checkout SHA when available, and allowlisted
health/release metadata. The local SHA does not establish the deployed SHA. Each suite
writes aggregate JSONL. No screenshots or auth exports are requested; review before sharing.

`--market-state=open|closed|unspecified` is an operator label, not a calendar/feed check.
Saturday stock runs assess loading and interaction with closed-market data. Repeat during
an active regular trading session to assess live stock SSE; check calendar and feed activity
separately. Idle stock feeds and live crypto have different update workloads.

A fresh private profile is shared across suites, so later suites can benefit from browser
and server caches. Shared server caches are never cleared. Chromium debugging uses loopback
and an ephemeral port. Exits and interruptions terminate only owned processes and remove
their private profile; an uncatchable kill or power loss can leave that profile behind.

Harness failures stop subsequent suites. Observe operational alarms; interrupt with Ctrl-C
for server errors, sustained rate limiting, or browser hangs. This measures one screen's
usability. Enterprise multi-user capacity needs a separate authorized concurrency test.
