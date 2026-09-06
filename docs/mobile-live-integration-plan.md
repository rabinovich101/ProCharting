# Mobile market-data integration

First integration slice: replace the native Watchlist's demo prices with the existing public
ProCharting market-data APIs. Preserve the current screen, collections, search, sorting and
quote sheets. Account authentication and cloud list membership are separate future work.

Follow the existing Bulletproof React adaptation: feature-owned API adapter and lifecycle
hook under `features/watchlist`, native presentation in its components, no Next.js imports
or provider credentials in the app. Keep native contracts local while adapting the existing
wire shapes; extracting a shared package would also alter the web application unnecessarily.

- [x] Locate the mobile worktree, inspect its architecture and existing API routes.
- [x] Initialize CodeGraph as requested by the user.
- [x] Promote loading, stale, unavailable, refresh and source states in the design reference.
- [x] Replace demo quote values with a metadata catalog and explicit backend symbol mappings.
- [x] Add validated quote reads, partial-failure handling, cancellation and request deadlines.
- [x] Poll active collections, pause in background, refresh on resume and user request.
- [x] Update rows and open detail sheets together; keep stale prices visibly identified.
- [x] Verify contracts and lifecycle failure paths with unit tests and Playwright/DevTools.
- [x] Run real backend reads and inspect iOS behavior using XcodeBuildMCP.
- [x] Update architecture/setup/review, commit and push only this task, clean QA artifacts.

## Review

Replaced runtime demo prices with exact stock/index and Binance spot adapters, nullable
quote states, foreground polling and manual retry. The catalog now contains metadata only.
Open quote sheets follow current data; received time is explicitly labeled Fetched. The
allowlisted web-preview proxy keeps browser checks on the same backend as native devices.

Validation: 25 unit/HTTP middleware tests, 11 Playwright tests, TypeScript and ESLint pass.
Web, iOS and Android production bundles export. Real backend reads returned all 21 requested
stock/index and 10 supported crypto quotes; browser display matched those payloads and Chrome
DevTools recorded no runtime exceptions or console errors. Gallery checks cover loading,
ready, stale, unavailable and unsupported states in light/dark at phone widths.

XcodeBuildMCP verified the app in Expo Go 57.0.9 on iPhone 17 Pro / iOS 26.5: real values,
Apple search/details, source/session/receipt labels, crypto, unsupported symbols, refresh,
collection switches and background/foreground recovery. Testing found and fixed native
text auto-fit shrinking BTC after a loading placeholder: numeric text now fills its column
and uses natural line height. It also caught a preview proxy response-body failure path,
covered by a real interrupted-response HTTP test. Native app logs contain no React runtime
errors. Android was bundled, not exercised on a device.

Limits: quote snapshots may be delayed or served from upstream cache; the existing backend
exposes no market timestamp/cache age. ATOMUSD and BTC.D remain explicitly unsupported.
Account login, cloud collection persistence and the other app destinations are future work.
No backend deployment, `.env` edit, provider credentials or dependency additions were needed.

Delivery branch: `codex/mobile-live-quotes` (the earlier mobile branch no longer exists on
origin). Temporary browser/native screenshots and generated QA output are removed at delivery.
