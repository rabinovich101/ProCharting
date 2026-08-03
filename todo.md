# Task: Add SMA Cross to the chart and scanner

Expose the chart's existing simple-moving-average crossover calculation as **SMA Cross**
and give it the same first-class scanner workflow as EMA Cross. Both signals must detect
only a crossover on the latest bar, including a move away from exact equality.

## Investigation and design

- The chart already computes two simple moving averages and crossover markers under the
  stable `ma-cross` indicator id. Keep that id so saved chart layouts continue to load, but
  change its user-facing name, line labels, descriptions, and settings labels to SMA Cross.
- EMA Cross scanner filters already provide the required end-to-end pattern: two lengths,
  timeframe, up/down direction, current/prior TradingView columns, local signal evaluation,
  preset/API/MCP validation, and desktop/mobile editor behavior.
- Add `smaCross` as a canonical scanner field. Map it to `SMA{length}` and
  `SMA{length}[1]` columns, while keeping `emaCross` mapped to EMA columns.
- Share the crossover validation and evaluation path between SMA Cross and EMA Cross so
  their equality behavior cannot drift. Retain the 9 / 21 chart defaults and reject equal
  fast/slow periods.
- Increase the existing dynamic-column cap only through its current field-count rule; adding
  one canonical field changes the cap from nine to ten without weakening request validation.

## Checklist

- [x] 1. Trace the existing chart MA/EMA Cross calculations and scanner UI/API/provider/MCP flow.
- [x] 2. Rename the chart's visible MA Cross terminology to SMA Cross without changing its stable id.
- [x] 3. Add shared SMA/EMA crossover modeling, column collection, validation, identity, and evaluation.
- [x] 4. Add SMA Cross to the scanner catalog, quick rail, editor, summaries, presets, and MCP schema.
- [x] 5. Add focused chart, scanner unit, and Playwright coverage for SMA calculation and UI behavior.
- [x] 6. Update `ARCHITECTURE.md` with the shared moving-average crossover path.
- [x] 7. Run focused tests, the full unit suite, TypeScript/lint/build checks, and Playwright/devtools verification.
- [x] 8. Remove browser artifacts, review the scoped diff, complete the review below, commit, push, and confirm a clean worktree.

## Review

### Changes made

- Renamed the chart's visible `ma-cross` definition to SMA Cross while retaining its stable
  id for saved-layout compatibility. Its plotted series and color settings now use explicit
  Short SMA / Long SMA terminology, backed by the existing simple-moving-average math.
- Added canonical `smaCross` scanner filters with the same 9 / 21 defaults, configurable
  fast/slow lengths and timeframe, Crossed up/down values, persistence, and equal-period
  rejection as EMA Cross.
- Generalized the scanner's moving-average crossover path so SMA Cross and EMA Cross share
  validation, identity/deduplication, current/prior-bar column collection, and exact direction
  evaluation. SMA Cross requests `SMA` columns; EMA Cross continues to request `EMA` columns.
- Added SMA Cross to the scanner quick rail and Technicals catalog, including the two-length
  editor, timeframe and direction controls, applied-filter summaries, API serialization, and
  MCP schema documentation.
- Added focused indicator, scanner unit, and browser coverage and updated `ARCHITECTURE.md`
  with the shared crossover architecture and ten-column dynamic request cap.

### Verification

- Scanner unit tests passed, including SMA current/prior column mapping, validation,
  deduplication, query parsing, and up/down filtering.
- Indicator reference and registry suite passed all 94,463 checks, including explicit SMA
  line calculations and labels for the stable `ma-cross` definition.
- Full app unit suite, TypeScript, changed-file ESLint, Next.js production build, and the
  standalone MCP bundle build all passed.
- Full scanner Playwright suite passed: 12 tests, including the new SMA Cross discovery,
  defaults, serialization, filtering, and parameter restoration flow plus the unchanged EMA
  Cross desktop/mobile coverage.
- Live chart verification found SMA Cross in the built-in picker, added it successfully, and
  confirmed the active indicator count and SMA Cross legend.
- Live scanner/devtools verification serialized `smaCross` 12 / 26 on 1h, received HTTP 200,
  and returned 196 current cross-down matches with the expected four TradingView SMA columns.
- Browser inspection found only the existing environment failures for Google Tag Manager DNS
  and the optional community-indicators endpoint; no SMA Cross scanner or runtime failures.
- Browser artifacts were removed, and `.env` was not modified.
