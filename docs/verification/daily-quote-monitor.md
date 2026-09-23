# Daily quote monitor verification

The data-quality quote regression reproduces the ALAB incident through an actual HTTP snapshot
endpoint, persists its result in PostgreSQL, and checks the private operations API in Chromium.

## Fixture and scope

- Quote: September 22, 2026, $363.46.
- Verified preceding trading session: September 21, $340.74.
- Older close: September 18, $303.25.
- Latest Yahoo daily candle: null.
- Faulty snapshot: +$60.21 / +19.85%, using the older close.
- Corrected snapshot: +$22.72 / +6.67%, using the preceding session.

The test starts its own loopback HTTP servers on random ports and uses a separate empty database
named `data_quality_quote_test`. It intercepts only the remote Yahoo daily chart and Alpaca calendar
requests. Snapshot and operations requests use real HTTP, and issue persistence uses real PostgreSQL.
These fixtures verify monitor behavior, not live provider availability or production deployment.

## Required assertions

- The faulty snapshot creates the open `quote:stocks:ALAB` service incident with kind
  `quote_consistency` and `details.status: mismatch`.
- `/status` exposes the quote audit summary and completion timestamp.
- An unavailable independent reference keeps the same incident open with `details.status:
unavailable`; it cannot certify that the corrected quote is healthy.
- A missing candle for the exact preceding trading session also remains unavailable. An older valid
  candle cannot substitute for the required baseline.
- A verified corrected snapshot resolves the same incident and records its recovery event.
- GitHub synchronization creates one incident group, keeps it open through both unavailable cases,
  and closes it only after verified recovery. GitHub requests are intercepted by an injected fixture;
  the test does not create or update real GitHub issues.
- Chromium shows the open incident, reloads to an empty open list after verified recovery, and shows
  the incident in `/issues?status=resolved`.
- DevTools reports no runtime exceptions, console errors, failed requests, or HTTP errors.
- An active per-symbol lease prevents another audit from fetching the same snapshot. After the held
  audit's lease expires, a newer mismatched audit can persist; the late healthy result from the old
  audit cannot resolve the newer incident or record a completed check.

## Run

Install the existing service dependencies and the web app's Playwright/Chromium dependencies. Point
the environment variable below at an owned, empty disposable PostgreSQL database. The quote test
uses its own database variable to avoid races with the existing operations fixture.

```sh
rtk proxy env DATA_QUALITY_QUOTE_TEST_DATABASE_URL='postgresql://USER:PASSWORD@127.0.0.1:PORT/data_quality_quote_test' DATA_QUALITY_BROWSER_TEST=1 node --experimental-strip-types --test services/data-quality/tests/quote-operations.test.mts
```

The test closes its browsers and HTTP servers and drops only its owned fixture schema. It does not
create screenshots, traces, or downloads. Stop the PostgreSQL container created for the run after
checking the result.

## Result

Passed on September 23, 2026: one integration test, with the browser branch enabled and no skips.
The initial lifecycle made four real snapshot HTTP requests: mismatch, provider HTTP failure,
missing exact prior close, then healthy recovery. PostgreSQL recorded three open events and one
resolved event for the same incident. GitHub synchronization retained one group across all four
states and made its closing request only after verified recovery.

The overlap scenario then held a healthy audit's reference request, proved that another audit could
not fetch while its lease was active, forced the held lease to expire, and let a newer mismatched
audit finish. Releasing the old healthy response returned zero completed checks and left the newer
mismatch open. Both audit completions left no active lease. The full run made six real snapshot
HTTP requests.

Chromium verified `/status`, the open `/issues` response, recovery after reload, and resolved history.
CDP/browser diagnostics reported zero runtime exceptions, console errors, failed requests, or HTTP
errors.

The fixture schema had zero remaining tables after the test. The owned PostgreSQL container was
stopped and removed. No screenshots, traces, or downloads were created, and port 3100 was not used.
