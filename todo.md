# TODO: TradingView-style technical indicator scanner filters

Goal: make Bollinger Bands a first-class stock-scanner filter matching the supplied
TradingView recording, and expose the other already provider-backed channel/overlay
indicators through the same scanner contract without adding a parallel calculation path.

## Implementation checklist

- [x] 1. Inspect the recording and existing scanner architecture
  - Confirmed the reference is a filter builder, not an added result-table column.
  - Confirmed the app already supports parameterized technical filters and has hidden
    provider mappings for Bollinger Bands, Donchian Channels, Keltner Channels,
    Ichimoku Cloud, and Parabolic SAR as moving-average comparison targets.
  - Verified TradingView's served Bollinger columns for length 20 and 50, including
    `BB.upper_50`, `BB.basis_50`, and `BB.lower_50` plus timeframe/history modifiers.
- [x] 2. Extend the shared scanner indicator contract
  - Promote Bollinger Bands, Donchian Channels, Keltner Channels, Ichimoku Cloud, and
    Parabolic SAR to validated first-class indicator fields.
  - Add a source-line parameter for multi-line indicators, while keeping `targetLine`
    independent for indicator-to-indicator comparisons.
  - Map source values, previous-bar values, timeframes, Bollinger 20/50 lengths,
    dynamic provider-column collection, identity/deduplication, and filtering through
    the existing `ScannerFieldFilter` pipeline.
- [x] 3. Add the TradingView-style scanner UI flow
  - Add the new fields to the searchable Technicals catalog and surface Bollinger Bands
    on the quick filter rail.
  - Add curated Bollinger presets from the recording before Manual setup.
  - Add source plot, length, timeframe, condition, target, target length/plot, and value
    controls using the existing scanner popover and design-system recipes.
  - Restore every parameter correctly when an applied chip is reopened.
- [x] 4. Keep all scanner entry points on the same contract
  - Preserve URL and saved-preset round trips through shared validation.
  - Pass the new source-line parameter through the `scan_market` MCP handler.
- [x] 5. Add regression coverage
  - [x] Unit-test raw TradingView column names, validation, column budgeting, comparisons,
        crosses, identities, parsing, and evaluation for the new indicators.
  - [x] Add a focused Playwright flow for discovery, presets, Manual setup, applying a
        Bollinger filter, result filtering, and editor restoration.
- [x] 6. Update architecture documentation
  - Document the promoted indicator family, Bollinger length/plot mapping, shared
    comparison semantics, and stock-only provider constraint in `ARCHITECTURE.md`.
- [x] 7. Verify implementation quality
  - Run scanner unit tests, scanner export/related suites, TypeScript, lint, and build
    checks in proportion to the changed surface.
  - Run the scanner in Playwright with devtools evidence, test the primary interaction
    end to end, check console/network failures, and visually compare the reference and
    implementation at the same desktop state.
  - Save a passing `design-qa.md`, then remove temporary screenshots/video frames and
    stop temporary development processes.
- [x] 8. Review and publish
  - Review the final diff for unrelated edits, update this checklist/review, commit,
    push, and leave the worktree clean.

## Review

- Added first-class provider-backed Bollinger Bands, Donchian Channels, Keltner Channels,
  Ichimoku Cloud, and Parabolic SAR filters without adding a second calculation path.
- Bollinger Bands now exposes the recording's preset-first workflow, 20/50 lengths,
  source Plot, timeframe, manual comparisons, independent target length/plot, compact chip
  summary, and complete editor restoration.
- Shared API, saved-filter, URL, and `scan_market` validation all carry the source `line`
  independently from `targetLine`; provider mapping and filtering remain stock-only.
- Regression coverage verifies exact provider columns, history/timeframe modifiers,
  validation, column budgeting, current/cross evaluation, identity/deduplication, URL state,
  all five catalog entries, the ten Bollinger presets, filtered rows, and restored controls.
- Verification passed: scanner unit tests; scanner export tests (10/10); TypeScript; ESLint;
  production Next.js build; focused Chromium Playwright E2E; console/page/network checks; and
  1914 × 1012 full/focused visual comparison (`design-qa.md`: `final result: passed`).
- Temporary video frames, screenshots, Playwright traces/results, and dev servers were cleaned.
