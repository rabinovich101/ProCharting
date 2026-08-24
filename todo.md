# Remove the orphaned `/screens/macd-divergence` market-data endpoint

## Context

Commit `1892258` removed the `macdFourBarDivergence` scanner filter from the Next app, which
deleted `fetchLakeMacdDivergenceScreenResult` and its payload parser from
`app/procharts/lib/market-data.ts`. The `services/market-data` endpoint the filter was built
for now has no caller in the repo. This task removes that server-side boundary.

**Stays (still used by the price-chart overlay):**
- `packages/proscript/src/macd-four-bar-divergence.ts`
- the `macd-four-bar-divergence` indicator in `app/procharts/lib/indicators.ts`
- the pivot `macd-divergence` oscillator indicator and the `macdDivergence` scanner field

## Checklist

- [x] Confirm nothing outside the screen references the endpoint (source, docker, compose,
      deploy workflow, scripts)
- [x] Delete `services/market-data/src/macd-divergence-screen.ts`
- [x] Delete `services/market-data/tests/macd-divergence-screen.test.mts`
- [x] `services/market-data/src/server.ts`: drop the `./macd-divergence-screen.ts` import block,
      `MACD_DIVERGENCE_SCREEN_MAX_BODY_BYTES`, `MACD_DIVERGENCE_SCREEN_MAX_IN_FLIGHT`,
      `macdDivergenceScreensInFlight`, `handleMacdDivergenceScreen`, the
      `macdDivergenceScreens` `ServerOptions` field + `createServer` default, and the
      `/screens/macd-divergence` route
- [x] `services/market-data/tests/server.test.mts`: drop the
      `MACD_DIVERGENCE_SCREEN_MAX_BODY_BYTES` import, the `./macd-divergence-screen.ts` import
      block, the `macdDivergenceScreens` fixture, the `createServer` wiring, and the whole
      route test
- [x] `services/market-data/README.md`: drop the `POST /screens/macd-divergence` endpoint entry,
      the "Full-universe MACD four-bar screen" section, and the
      `MARKET_DATA_MACD_SCREEN_TIMEOUT_MS` sentence
- [x] `ARCHITECTURE.md`: drop the endpoint + caching/revision paragraphs from the
      "MACD Four-Bar Divergence" section; keep the chart-overlay description
- [x] Check the proscript helpers the screen used (`canonicalTwoHourCandleGroups`,
      `isMacdFourBarDivergenceCandleFresh`) for other importers before touching them
- [x] `npm test` in `services/market-data`
- [x] `npx tsc -p services/market-data/tsconfig.json --noEmit`
- [x] Repo-wide grep for `macd-divergence` / `MacdDivergenceScreen` leftovers

## Review

`POST /screens/macd-divergence` is gone from `services/market-data`. Net **-1,536 lines** of
source/test and **-119 lines** of docs; every removal was a pure deletion with no behavior
change to a surviving route.

### Removed

- `src/macd-divergence-screen.ts` (556 lines) and `tests/macd-divergence-screen.test.mts`
  (684 lines).
- `src/server.ts` (-77): the `./macd-divergence-screen.ts` import block,
  `MACD_DIVERGENCE_SCREEN_MAX_BODY_BYTES`, `MACD_DIVERGENCE_SCREEN_MAX_IN_FLIGHT`,
  `macdDivergenceScreensInFlight`, the 56-line `handleMacdDivergenceScreen`, the
  `macdDivergenceScreens` `ServerOptions` field and its `createServer` default, and the route.
- `tests/server.test.mts` (-144): the two imports plus the whole
  "MACD divergence screen route maps scan results and failures" test and its fixture.
- `README.md`: the endpoint bullet, the "Full-universe MACD four-bar screen" section, and the
  `MARKET_DATA_MACD_SCREEN_TIMEOUT_MS` clause (the env var had no reader in code — it was
  documentation of an app-side constant that went with the scanner filter).
- `ARCHITECTURE.md`: the endpoint description and the cache-key/revision paragraph.

### Deliberately kept

`packages/proscript/src/macd-four-bar-divergence.ts` and the `macd-four-bar-divergence` chart
indicator, as required — the price-pane marker overlay still uses the detector.

### Left dead on purpose — worth a follow-up

Removing the screen orphaned code the task did not list. All of it is unreferenced by `src/`
now; each still has passing tests, so nothing is broken, just unused:

- `src/db.ts`: `selectLatestMacdScreenCandlesForSymbols`, `selectMarketCandleRevision`,
  `MacdScreenCandle`, `SymbolMacdScreenSeries` — the screen was the only caller.
  Note `selectMarketCandleRevision` reads the migration-018 revision table whose triggers
  `healthCheck()` still requires, so that schema is *not* dead even though the reader is.
- `packages/proscript/src/macd-four-bar-divergence.ts`: the entire scanner-facing half —
  `latestMacdFourBarDivergenceValue`, `MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS`,
  `MACD_FOUR_BAR_DIVERGENCE_MINIMUM_BARS`, `MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION`,
  `isMacdFourBarDivergenceCandleFresh`, `canonicalTwoHourCandleGroups`. The chart uses only
  the detector. These are public exports of the package, so removing them is a separate call.

`ARCHITECTURE.md` now records both facts rather than leaving the docs claiming a live caller.

### Verification

- `npm test` in `services/market-data`: **213 pass, 0 fail, 1 skip**. The skip is
  "real flock serializes runners..." — environmental (`real flock is unavailable on this host`),
  pre-existing and unrelated.
- `npx tsc -p services/market-data/tsconfig.json --noEmit`: exit 0.
- Repo-wide grep for `/screens/macd-divergence`, `MacdDivergenceScreen*`,
  `MACD_DIVERGENCE_SCREEN*`, `macd-divergence-screen`: no hits outside this file and one
  intentional historical sentence in `ARCHITECTURE.md`.
- `.github/workflows/` (`ci.yml`, `deploy-vm.yml`, `market-data-daily-tail.yml`), both
  `Dockerfile`s, both `docker-compose.yml`s and `services/market-data/scripts/`: no MACD or
  endpoint references.
- Removed the stale gitignored build output `dist/.../macd-divergence-screen.js`, which `tsc`
  would otherwise have left behind with no source.
