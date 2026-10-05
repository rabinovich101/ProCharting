# Scanner timeout investigation — 2026-10-05

The scanner recovered during investigation. The owner then approved a brief
maintenance window to reclaim the confirmed table bloat. No environment file was
edited; the maintenance preserved every stored row.

## Evidence

- Public app health served release `f3b3e8ab4b8297c7c87382c9e5ab4731f79dbdf1`.
  Scanner health reported database up and leadership acquired; data-quality health
  also passed. These endpoints did not detect scan latency.
- Scanner logs contained client cancellations at 19,999–20,001 ms, matching the
  app's 20-second scanner deadline. Other cancellations were shorter and cannot
  be attributed to the deadline.
- A public default stock scan returned HTTP 200 with 22,962 candidates in 13.31 s.
  A subsequent request through the app's loopback port took 3.36 s. Neither was a
  captured failing request; the user independently confirmed recovery.
- `scanner_fundamentals` still occupied an 823 MB heap (828 MB total). A bounded,
  read-only `EXPLAIN ANALYZE` of `max(fetched_at)` scanned 11,432 rows, read 99,908
  shared buffers and hit 5,421. That warm observation took 290.778 ms; it does not
  measure cold-disk or incident-time latency.
- Five recent fundamentals refreshes succeeded, each fetching 11,432 rows and
  writing only 119–144. The previously deployed change-only write fix is active;
  it has not reclaimed the existing oversized heap.
- The sampled database had no transactions older than five minutes holding an
  XID/XMIN, no replication slots, and no prepared transactions. This is a point
  in time observation, not a guarantee for a future maintenance window.
- Both `DATA_QUALITY_GITHUB_TOKEN` and `DATA_QUALITY_ALERT_WEBHOOK_URL` were absent
  in the running data-quality container. Only booleans were read; no secret values
  were printed. Existing data-quality audits inspect stored readiness and do not
  exercise the public scan request.

## Diagnosis and prevention plan

Confirmed: requests reached the scanner deadline, the fundamentals heap remains
oversized, and no existing delivery channel was configured. The scanner waits for
the table's aggregate watermark before serving cached rows. A changed joined
fingerprint also forces a complete base-row read. This makes database I/O a likely
contributor to intermittent latency. The recovered request was not traced end to
end, so this investigation does not prove that I/O alone caused every timeout.

1. Keep the existing change-only fundamentals writer; recent production runs prove
   it no longer rewrites every row on each refresh.
2. Enable independent real-scan monitoring with bounded retries, one assigned
   GitHub incident, and verified recovery closure. Existing app failures already
   show `Scanner unavailable` and `Try again`.
3. Reclaim the existing heap during an approved brief maintenance window using
   [`scanner-fundamentals-bloat-reclaim.md`](../runbooks/scanner-fundamentals-bloat-reclaim.md).
   Recheck transaction horizons and write counts first. The `pg_repack` extension
   is available but is not installed; installing it would be a separate change.
   The existing `VACUUM FULL` procedure stops only scanner/data-quality, bounds
   lock wait to 5 s and rewrite to 180 s, and compares exact before/after checksums.
   Restart the same containers even if maintenance fails, then verify scan rows,
   pagination, timing, next fundamentals refresh, and storage size.
4. If latency remains after reclaim, capture the failing scan's query and wait
   events. Consider joined-value incremental refresh or narrowly bounded SQL only
   with that evidence and regressions for deletions, completeness, and strict scans.

## Approved maintenance and recovery

After explicit owner approval, scanner and data-quality were stopped for the
bounded rewrite. The script installed a restart trap before stopping either
container; no unrelated service was stopped. A first preflight-only SSH attempt
ended before stopping services because a Docker stdin read consumed the streamed
script. The subsequent attempt loaded the complete script before executing it.

At 09:50:44–09:51:21 UTC, `VACUUM (FULL, ANALYZE, VERBOSE)` reduced the heap from
862,855,168 to 38,707,200 bytes; total storage fell from 867,950,592 to 38,993,920
bytes. Rewrite plus analysis took 35 seconds. The row count stayed at 11,437 and
the exact before/after checksum was `292147e00be8af37bb8a2ed77ef33530`.

Both containers restarted successfully. Scanner reported database up and acquired
leadership; data-quality resumed audits with no failures in the observed startup
batch. Fundamentals run 53898 succeeded at 09:51:27 UTC, fetching 11,437 rows and
writing 133. Two public scan probes returned valid stock rows in 6.314 s and 1.739 s.
These timings establish recovery, not a long-term performance guarantee. The
confirmed old bloat has been removed; monitoring covers recurrence of slow/failing
default scans while change-only writes limit unnecessary future heap churn.

## Verification

- Eight focused scanner Playwright cases passed. They cover structured/legacy/HTML
  failures, malformed successful responses, normal empty scans, and support scans
  transitioning from incomplete to complete to unavailable. The app and account
  responses are fixtures; no live provider or account persistence claim follows.
- CDP evidence for both support cases reported no runtime exceptions, console
  errors, or uncanceled network failures. Scanner statuses were 200 (initial),
  200 (incomplete), 200 (complete), and the expected 503 (unavailable).
- Trace screenshots showed `Scanner unavailable`, its error text, and `Try again`.
  This verifies the retry control's presence, not a click-and-recovery sequence.
  Compact local evidence is `.cache/verification/scanner-outage/devtools.json`.
- Monitor unit tests and a live read-only probe are recorded in the task review.
  GitHub incident mutations use fixtures; real delivery will be observed on an
  actual incident. The workflow's first healthy production run is tracked in the PR.
