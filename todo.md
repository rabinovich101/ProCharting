# Scanner: S/R Vol distances and ADX

Goal: add the chart's volume-scored support/resistance indicator and ADX to the stock scanner
without changing unrelated scanner behavior. S/R Vol screens the signed percentage distance to
the nearest resistance/support that the built-in indicator draws with its default calculation;
ADX screens TradingView's native ADX value. Both retain the scanner's existing timeframe choices.

## Checklist

- [x] 1. Extend the shared scanner contract
  - Add `adx` as a provider-backed numeric indicator field mapped to the native `ADX` column.
  - Add distinct S/R Vol resistance/support distance fields alongside the existing S/R Breaks
    fields, keeping Breaks pivot parameters and S/R Vol fixed-default semantics separate.
  - Update filter validation, identity, local-request collection, value resolution, and dynamic
    result/export column contracts.

- [x] 2. Rebuild S/R Vol levels from scanner history
  - Share the chart's computational defaults instead of duplicating magic numbers.
  - Extend the Alpaca bar cache from HLC to complete OHLCV/time candles while preserving aligned
    series and existing slope/S/R Breaks behavior.
  - Calculate the same volume-ranked levels as the chart, select the nearest drawn level on each
    side, and store them under timeframe-safe synthetic columns.

- [x] 3. Expose both indicators in scanner surfaces
  - Add ADX and both S/R Vol distance fields to the Technicals catalog with clear labels.
  - Add concise S/R Vol rail chips, a timeframe control, signed-distance guidance, filter-chip
    summaries, and parameter-aware result columns.
  - Update the scanner MCP schema/help and returned level summaries so API, UI, export, and MCP
    users share the same field semantics.

- [x] 4. Add focused regression coverage
  - Cover ADX column collection, filtering, timeframe handling, and validation.
  - Cover S/R Vol request deduplication, signed distances, identities, validation, filtering, and
    parity with the chart indicator's drawn default levels.
  - Cover scanner UI creation/restoration and visible result values for ADX and S/R Vol.

- [x] 5. Document and verify
  - Update `ARCHITECTURE.md` with the provider-backed ADX path and local OHLCV S/R Vol path.
  - Run focused scanner/indicator/export tests, TypeScript, lint, and the production build.
  - Run focused Playwright coverage and a browser/devtools desktop/mobile check; remove generated
    screenshots, reports, sessions, and development processes afterward.

- [x] 6. Review and publish
  - Review the final diff for scope, data alignment, and scanner/export compatibility.
  - Commit, push the current `codex/` branch, and leave the worktree clean and synchronized.

## Review

- Added TradingView-native ADX filtering with timeframe-aware `ADX` columns and no invented length.
- Added S/R Vol resistance/support signed-distance filters using the chart's shared built-in defaults,
  aligned OHLCV history, nearest drawn levels, dynamic result columns, exports, and MCP help.
- Independent review found a one-minute Alpaca pagination edge case: request chunks are now capped
  at five symbols and any still-paginated response is rejected instead of negative-caching unseen
  symbols. Direct regression assertions cover sizing and the incomplete-page guard; a final live
  five-symbol SIP check completed in four pages with no remaining token.
- Removed incidental formatter-only churn before final review; the remaining diff is task-scoped.
- Verification passed: scanner, scanner-levels, scanner-export, scanner-slope, shared-indicator, and
  full indicator tests (111,434 checks), TypeScript, lint, and the production build.
- Three focused Playwright flows passed for catalog discovery, ADX filtering, and S/R Vol filtering.
  Agent-browser desktop/mobile QA found no horizontal overflow or runtime errors; the live ADX ≥ 25
  flow returned HTTP 200 and narrowed 11,601 stocks to 3,882. Browser/server sessions and temporary
  screenshots were removed. Expected warnings were limited to existing Next/package configuration
  and the offline local-Supabase preset proxy used during Playwright.
